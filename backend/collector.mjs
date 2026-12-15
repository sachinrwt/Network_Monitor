import {
  buildOverviewFromIntegration,
  buildValidationReport,
  normalizeClients,
  normalizeDevices,
  normalizeSites,
  normalizeVlans,
  validateDeviceStatistics,
} from "./unifi_integration.mjs";

function isNonRetryableError(err) {
  return err?.statusCode === 401 || err?.statusCode === 403 || err?.statusCode === 400;
}

export async function retryWithBackoff(
  fn,
  { maxRetries = 2, baseDelayMs = 400, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}
) {
  let attempt = 0;
  let retries = 0;
  while (true) {
    try {
      const value = await fn();
      return { value, retries };
    } catch (err) {
      if (attempt >= maxRetries || isNonRetryableError(err)) {
        err.retriesAttempted = retries;
        throw err;
      }
      retries += 1;
      attempt += 1;
      await sleep(baseDelayMs * 2 ** (attempt - 1));
    }
  }
}

export class ScheduledCollector {
  constructor({
    controllerId = "ctrl-primary",
    getClient,
    store,
    intervals = {},
    maxRetries = 2,
    baseDelayMs = 400,
    now = () => new Date(),
    onSnapshotUpdated = null,
    onStatus = null,
  }) {
    this.controllerId = controllerId;
    this.getClient = getClient;
    this.store = store;
    this.onSnapshotUpdated = onSnapshotUpdated;
    this.onStatus = onStatus;
    this.latestSites = null;
    this.latestSnapshots = new Map();
    this.intervals = {
      wanSec: intervals.wanSec ?? 15,
      metricsSec: intervals.metricsSec ?? 30,
      inventorySec: intervals.inventorySec ?? 300,
    };
    this.maxRetries = maxRetries;
    this.baseDelayMs = baseDelayMs;
    this.now = now;

    this.running = false;
    this.timers = [];
    this.activeJobs = new Set();
    this.lastDpiCatalogSyncMs = 0;
    this.stats = {
      started_at: null,
      last_attempt_at: null,
      last_successful_collection_at: null,
      last_error_at: null,
      last_error: null,
      last_duration_ms: null,
      consecutive_failures: 0,
      total_runs: 0,
      total_retries: 0,
      total_inserted: 0,
      total_skipped: 0,
      skipped_overlapping_runs: 0,
      last_resource_status: null,
    };
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.stats.started_at = this.now().toISOString();

    // Run full snapshot immediately, then schedule individual cadences.
    void this.runJob("full_snapshot", () => this.collectFullSnapshot());

    this.timers.push(
      setInterval(() => {
        void this.runJob("wan_metrics", () => this.collectWanOnly());
      }, this.intervals.wanSec * 1000)
    );

    this.timers.push(
      setInterval(() => {
        void this.runJob("devices_and_clients", () => this.collectDevicesAndClients());
      }, this.intervals.metricsSec * 1000)
    );

    this.timers.push(
      setInterval(() => {
        void this.runJob("network_inventory", () => this.collectInventoryOnly());
      }, this.intervals.inventorySec * 1000)
    );
  }

  stop() {
    this.running = false;
    for (const timer of this.timers) {
      clearInterval(timer);
    }
    this.timers = [];
  }

  async runJob(jobName, fn) {
    if (this.activeJobs.has(jobName)) {
      this.stats.skipped_overlapping_runs += 1;
      return { skippedOverlap: true };
    }
    this.activeJobs.add(jobName);
    try {
      return await fn(jobName);
    } finally {
      this.activeJobs.delete(jobName);
    }
  }

  async _resolveClientAndSites() {
    const { client } = this.getClient();
    const { value: sitesMeta, retries } = await retryWithBackoff(
      () => client.getSitesWithMeta(),
      { maxRetries: this.maxRetries, baseDelayMs: this.baseDelayMs }
    );
    return { client, sitesMeta, retries };
  }

  async collectFullSnapshot(jobName = "full_snapshot") {
    return this._executeRun(jobName, async (ctx) => {
      const { client, sitesMeta, retries } = await this._resolveClientAndSites();
      ctx.retries += retries;
      const sites = normalizeSites(sitesMeta.uniqueItems);
      const observedAt = this.now().toISOString();
      this.latestSites = {
        sites,
        rawSites: sitesMeta.uniqueItems,
        observedAt,
      };
      this.store.upsertSites(
        sitesMeta.uniqueItems.map((s, idx) => ({
          id: sites[idx].id,
          name: sites[idx].name,
          internalReference: s.internalReference,
        })),
        observedAt,
        this.controllerId
      );

      for (const site of sites) {
        const [devRes, cliRes, netRes] = await Promise.all([
          retryWithBackoff(() => client.getDevicesWithStatsMeta(site.id), {
            maxRetries: this.maxRetries,
            baseDelayMs: this.baseDelayMs,
          }),
          retryWithBackoff(() => client.getClientsWithMeta(site.id), {
            maxRetries: this.maxRetries,
            baseDelayMs: this.baseDelayMs,
          }),
          retryWithBackoff(() => client.getNetworksOptional(site.id), {
            maxRetries: this.maxRetries,
            baseDelayMs: this.baseDelayMs,
          }),
        ]);

        ctx.retries += devRes.retries + cliRes.retries + netRes.retries;
        const devicesMeta = devRes.value;
        const clientsMeta = cliRes.value;
        const networksMeta = netRes.value;

        const normDevices = normalizeDevices(
          devicesMeta.uniqueItems,
          site.id,
          clientsMeta.uniqueItems
        );
        const normClients = normalizeClients(
          clientsMeta.uniqueItems,
          site.id,
          devicesMeta.uniqueItems
        );
        const normNetworks = normalizeVlans(networksMeta.uniqueItems, site.id);

        this.store.upsertDevices(normDevices, site.id, observedAt, this.controllerId);
        this.store.upsertClients(normClients, site.id, observedAt, this.controllerId);
        if (networksMeta.supported) {
          this.store.upsertNetworks(normNetworks, site.id, observedAt, this.controllerId);
        }

        const overview = buildOverviewFromIntegration({
          clients: normClients,
          devices: normDevices,
          observedAt,
          networksSupported: networksMeta.supported,
        });
        this.latestSnapshots.set(site.id, {
          siteId: site.id,
          observedAt,
          devices: normDevices,
          clients: normClients,
          networks: normNetworks,
          networksSupported: networksMeta.supported,
          overview,
        });
        this.onSnapshotUpdated?.(site.id);

        const devValidations = validateDeviceStatistics(normDevices);
        const anyPartial = devValidations.some((d) =>
          d.issues.some((i) => i.startsWith("statistics/latest error"))
        );
        if (anyPartial) ctx.partial = true;

        const deviceMetricRows = normDevices
          .filter((d) => d.state === "online" && (d.cpu_pct !== null || d.mem_pct !== null))
          .map((d) => ({
            time: observedAt,
            site_id: site.id,
            device_id: d.id,
            cpu_percent:
              d.cpu_pct !== null && d.cpu_pct >= 0 && d.cpu_pct <= 100 ? d.cpu_pct : null,
            memory_percent:
              d.mem_pct !== null && d.mem_pct >= 0 && d.mem_pct <= 100 ? d.mem_pct : null,
            uptime_seconds: d.uptime_seconds,
            source: "unifi_integration_v1",
          }));

        const wanRows = normDevices
          .filter(
            (d) =>
              d.role === "gateway" &&
              (d._raw_uplink_rx_bits_ps !== null || d._raw_uplink_tx_bits_ps !== null)
          )
          .map((d) => ({
            time: observedAt,
            site_id: site.id,
            gateway_device_id: d.id,
            rx_bits_per_second: d._raw_uplink_rx_bits_ps,
            tx_bits_per_second: d._raw_uplink_tx_bits_ps,
            rx_bytes_per_second: d._uplink_rx_bps,
            tx_bytes_per_second: d._uplink_tx_bps,
            source: "unifi_integration_v1",
          }));

        const clientSnapRows = [
          {
            time: observedAt,
            site_id: site.id,
            device_id: null,
            connected_client_count: normClients.length,
            api_total_count: clientsMeta.apiTotalCount,
            normalized_count: normClients.length,
          },
          ...normDevices
            .filter((d) => d.state === "online" && d.num_clients !== null)
            .map((d) => ({
              time: observedAt,
              site_id: site.id,
              device_id: d.id,
              connected_client_count: d.num_clients,
              api_total_count: null,
              normalized_count: d.num_clients,
            })),
        ];

        const dStats = this.store.insertDeviceMetrics(deviceMetricRows, ctx.runId, this.controllerId);
        const wStats = this.store.insertWanMetrics(wanRows, ctx.runId, this.controllerId);
        const existingSnap = this.latestSnapshots.get(site.id);
        if (existingSnap && wanRows.length > 0) {
          const totalRxBps = wanRows.reduce((s, w) => s + Number(w.rx_bytes_per_second ?? 0), 0);
          const totalTxBps = wanRows.reduce((s, w) => s + Number(w.tx_bytes_per_second ?? 0), 0);
          this.latestSnapshots.set(site.id, {
            ...existingSnap,
            observedAt,
            overview: {
              ...existingSnap.overview,
              wan_rx_bps: totalRxBps,
              wan_tx_bps: totalTxBps,
              observed_at: observedAt,
            },
          });
          this.onSnapshotUpdated?.(site.id);
        }
        const cStats = this.store.insertClientSnapshots(clientSnapRows, ctx.runId, this.controllerId);
        const tStats = this.store.recordDeviceStatusTransitions(
          normDevices,
          site.id,
          observedAt,
          ctx.runId,
          this.controllerId
        );

        // Phase 4: store per-device uplink traffic rates, WAN interfaces, and client byte snapshots (when exposed)
        const trafficRunId = this.store.startTrafficCollectionRun({
          siteId: site.id,
          controllerId: this.controllerId,
          startTime: observedAt,
        });
        let trafficCollected = 0;
        let trafficResets = 0;
        const trafficErrors = [];

        const uplinkRows = normDevices
          .filter(
            (d) =>
              d.state === "online" &&
              (d._raw_uplink_rx_bits_ps !== null || d._raw_uplink_tx_bits_ps !== null)
          )
          .map((d) => ({
            time: observedAt,
            site_id: site.id,
            device_id: d.id,
            rx_bits_per_second: d._raw_uplink_rx_bits_ps,
            tx_bits_per_second: d._raw_uplink_tx_bits_ps,
            rx_bytes_per_second: d._uplink_rx_bps,
            tx_bytes_per_second: d._uplink_tx_bps,
          }));

        if (uplinkRows.length > 0) {
          const uStats = this.store.insertDeviceUplinkMetrics(uplinkRows, ctx.runId, this.controllerId);
          trafficCollected += uStats.inserted;
          ctx.inserted += uStats.inserted;
          ctx.skipped += uStats.skipped;
        }

        if (typeof client.getWansOptional === "function") {
          const wansRes = await client.getWansOptional(site.id);
          if (wansRes.supported && wansRes.uniqueItems.length > 0) {
            this.store.upsertWanInterfaces(wansRes.uniqueItems, site.id, observedAt, this.controllerId);
          }
        }

        for (const c of normClients) {
          if (c._raw_rx_bytes !== null || c._raw_tx_bytes !== null) {
            const snap = this.store.insertTrafficSnapshotWithDelta({
              timestamp: observedAt,
              siteId: site.id,
              clientId: c.id,
              rxBytes: c._raw_rx_bytes,
              txBytes: c._raw_tx_bytes,
              collectionRunId: ctx.runId,
              controllerId: this.controllerId,
            });
            trafficCollected += snap.inserted;
            if (snap.counterReset) trafficResets += 1;
          }
        }

        if (normClients.length > 0 && normClients.every((c) => c.total_bytes === null)) {
          trafficErrors.push(
            "Per-client rxBytes/txBytes and DPI counters are not exposed by Official Integration API v1"
          );
        }

        this.store.finishTrafficCollectionRun(trafficRunId, {
          endTime: this.now().toISOString(),
          status: trafficCollected > 0 ? (trafficErrors.length > 0 ? "partial" : "success") : "partial",
          recordsCollected: trafficCollected,
          counterResetsDetected: trafficResets,
          errors: trafficErrors.length > 0 ? trafficErrors : null,
        });

        // Sync DPI reference catalog once per hour
        if (
          typeof client.getDpiCategoriesOptional === "function" &&
          Date.now() - this.lastDpiCatalogSyncMs > 3_600_000
        ) {
          const [catRes, appRes] = await Promise.all([
            client.getDpiCategoriesOptional(),
            client.getDpiApplicationsOptional(),
          ]);
          if (catRes.supported || appRes.supported) {
            this.store.upsertDpiCatalog({
              categories: catRes.data,
              applications: appRes.data,
              syncedAt: observedAt,
            });
            this.lastDpiCatalogSyncMs = Date.now();
          }
        }

        const validationReport = buildValidationReport({
          siteId: site.id,
          sitesMeta,
          devicesMeta,
          clientsMeta,
          networksMeta,
          normalizedDevices: normDevices,
          normalizedClients: normClients,
          collectionState: {
            last_successful_collection_at: observedAt,
            last_attempt_at: observedAt,
            last_error_at: this.stats.last_error_at,
            last_error: null,
            consecutive_failures: 0,
          },
        });
        this.store.insertValidationHistory(site.id, validationReport, ctx.runId, this.controllerId);

        ctx.received +=
          devicesMeta.items.length + clientsMeta.items.length + networksMeta.items.length;
        ctx.normalized += normDevices.length + normClients.length + normNetworks.length;
        ctx.inserted += dStats.inserted + wStats.inserted + cStats.inserted + tStats.inserted;
        ctx.skipped += dStats.skipped + wStats.skipped + cStats.skipped + tStats.skipped;
        ctx.resourceStatus = {
          sites: "ok",
          devices: anyPartial ? "partial" : "ok",
          clients: clientsMeta.truncated ? "partial" : "ok",
          networks: networksMeta.supported ? "ok" : "not_collected",
        };
      }
      return observedAt;
    });
  }

  async collectWanOnly(jobName = "wan_metrics") {
    return this._executeRun(jobName, async (ctx) => {
      const { client, sitesMeta, retries } = await this._resolveClientAndSites();
      ctx.retries += retries;
      const sites = normalizeSites(sitesMeta.uniqueItems);
      const observedAt = this.now().toISOString();

      for (const site of sites) {
        const devMetaRes = await retryWithBackoff(() => client.getDevicesWithMeta(site.id), {
          maxRetries: this.maxRetries,
          baseDelayMs: this.baseDelayMs,
        });
        ctx.retries += devMetaRes.retries;

        const gateways = devMetaRes.value.uniqueItems.filter((d) => {
          const features = Array.isArray(d.features) ? d.features : [];
          return (
            features.includes("gateway") || String(d.model ?? "").toUpperCase().includes("UDM")
          );
        });

        const enrichedGateways = await Promise.all(
          gateways.map(async (gw) => {
            const st = await client.getDeviceStatsOptional(site.id, gw.id);
            if (!st.ok) ctx.partial = true;
            return { ...gw, statistics: st.stats, _statsError: st.error };
          })
        );

        const normGateways = normalizeDevices(enrichedGateways, site.id);
        this.store.upsertDevices(normGateways, site.id, observedAt, this.controllerId);

        const wanRows = normGateways
          .filter(
            (d) => d._raw_uplink_rx_bits_ps !== null || d._raw_uplink_tx_bits_ps !== null
          )
          .map((d) => ({
            time: observedAt,
            site_id: site.id,
            gateway_device_id: d.id,
            rx_bits_per_second: d._raw_uplink_rx_bits_ps,
            tx_bits_per_second: d._raw_uplink_tx_bits_ps,
            rx_bytes_per_second: d._uplink_rx_bps,
            tx_bytes_per_second: d._uplink_tx_bps,
            source: "unifi_integration_v1",
          }));

        const wStats = this.store.insertWanMetrics(wanRows, ctx.runId, this.controllerId);
        const existingSnap = this.latestSnapshots.get(site.id);
        if (existingSnap && wanRows.length > 0) {
          const totalRxBps = wanRows.reduce((s, w) => s + Number(w.rx_bytes_per_second ?? 0), 0);
          const totalTxBps = wanRows.reduce((s, w) => s + Number(w.tx_bytes_per_second ?? 0), 0);
          this.latestSnapshots.set(site.id, {
            ...existingSnap,
            observedAt,
            overview: {
              ...existingSnap.overview,
              wan_rx_bps: totalRxBps,
              wan_tx_bps: totalTxBps,
              observed_at: observedAt,
            },
          });
          this.onSnapshotUpdated?.(site.id);
        }
        ctx.received += gateways.length;
        ctx.normalized += normGateways.length;
        ctx.inserted += wStats.inserted;
        ctx.skipped += wStats.skipped;
        ctx.resourceStatus = { wan: ctx.partial ? "partial" : "ok" };
      }
      return observedAt;
    });
  }

  async collectDevicesAndClients(jobName = "devices_and_clients") {
    return this.collectFullSnapshot(jobName);
  }

  async collectInventoryOnly(jobName = "network_inventory") {
    return this._executeRun(jobName, async (ctx) => {
      const { client, sitesMeta, retries } = await this._resolveClientAndSites();
      ctx.retries += retries;
      const sites = normalizeSites(sitesMeta.uniqueItems);
      const observedAt = this.now().toISOString();

      for (const site of sites) {
        const netRes = await retryWithBackoff(() => client.getNetworksOptional(site.id), {
          maxRetries: this.maxRetries,
          baseDelayMs: this.baseDelayMs,
        });
        ctx.retries += netRes.retries;
        if (netRes.value.supported) {
          const normNetworks = normalizeVlans(netRes.value.uniqueItems, site.id);
          this.store.upsertNetworks(normNetworks, site.id, observedAt, this.controllerId);
          ctx.received += netRes.value.items.length;
          ctx.normalized += normNetworks.length;
        }
        ctx.resourceStatus = { networks: netRes.value.supported ? "ok" : "not_collected" };
      }
      return observedAt;
    });
  }

  async _executeRun(jobName, work) {
    const startMs = Date.now();
    const startedAt = this.now().toISOString();
    const runId = this.store.startCollectionRun({ jobName, controllerId: this.controllerId, startedAt });
    this.stats.last_attempt_at = startedAt;
    this.stats.total_runs += 1;

    const ctx = {
      runId,
      received: 0,
      normalized: 0,
      inserted: 0,
      skipped: 0,
      retries: 0,
      partial: false,
      resourceStatus: null,
    };

    try {
      const observedAt = await work(ctx);
      const durationMs = Math.max(0, Date.now() - startMs);
      const status = ctx.partial ? "partial" : "success";

      this.store.finishCollectionRun(runId, {
        finishedAt: this.now().toISOString(),
        durationMs,
        status,
        recordsReceived: ctx.received,
        recordsNormalized: ctx.normalized,
        recordsInserted: ctx.inserted,
        recordsSkipped: ctx.skipped,
        retryCount: ctx.retries,
        resourceStatus: ctx.resourceStatus,
      });

      this.stats.last_successful_collection_at = observedAt;
      this.stats.last_error = null;
      this.stats.last_duration_ms = durationMs;
      this.stats.consecutive_failures = 0;
      this.stats.total_retries += ctx.retries;
      this.stats.total_inserted += ctx.inserted;
      this.stats.total_skipped += ctx.skipped;
      this.stats.last_resource_status = ctx.resourceStatus;
      this.onStatus?.({ ok: true, latencyMs: durationMs, observedAt });
      return { runId, status, ...ctx };
    } catch (err) {
      const durationMs = Math.max(0, Date.now() - startMs);
      const retries = ctx.retries + (err.retriesAttempted ?? 0);
      const errMsg = err?.message || "Collection failed";

      this.store.finishCollectionRun(runId, {
        finishedAt: this.now().toISOString(),
        durationMs,
        status: "failed",
        recordsReceived: ctx.received,
        recordsNormalized: ctx.normalized,
        recordsInserted: ctx.inserted,
        recordsSkipped: ctx.skipped,
        retryCount: retries,
        errorSummary: errMsg,
        resourceStatus: ctx.resourceStatus ?? { error: "failed" },
      });

      this.stats.last_error_at = this.now().toISOString();
      this.stats.last_error = errMsg;
      this.stats.last_duration_ms = durationMs;
      this.stats.consecutive_failures += 1;
      this.stats.total_retries += retries;
      this.onStatus?.({ ok: false, latencyMs: durationMs, error: err });
      return { runId, status: "failed", error: errMsg };
    }
  }

  getHealth() {
    const lastSuccessMs = this.stats.last_successful_collection_at
      ? Date.parse(this.stats.last_successful_collection_at)
      : null;
    const staleThresholdMs = Math.max(this.intervals.metricsSec, 60) * 3 * 1000;
    const stale =
      lastSuccessMs === null ? true : Date.now() - lastSuccessMs > staleThresholdMs;

    return {
      running: this.running,
      intervals: this.intervals,
      active_jobs: [...this.activeJobs],
      stale,
      ...this.stats,
    };
  }
}
