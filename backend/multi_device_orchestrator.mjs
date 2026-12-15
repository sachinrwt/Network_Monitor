import crypto from "node:crypto";
import { ScheduledCollector } from "./collector.mjs";
import { DnsResolverIngestor } from "./dns_ingestor.mjs";
import { parseVerifyTls } from "./env.mjs";
import { FlowSyncManager } from "./flow_sync.mjs";
import { InventorySyncManager } from "./inventory_sync.mjs";
import { UniFiIntegrationClient } from "./unifi_integration.mjs";
import { UniFiLocalClient } from "./unifi_local.mjs";

const MAX_CONCURRENT_CONTROLLER_SYNCS = 3;

function fingerprintDeviceConfig(dev) {
  const hash = crypto.createHash("sha256");
  hash.update(
    JSON.stringify({
      id: dev.id,
      base_url: dev.base_url,
      local_base_url: dev.local_base_url || dev.base_url,
      site_id: dev.site_id || dev.site_reference || "default",
      verify_tls: dev.verify_tls,
      cert_fingerprint: dev.cert_fingerprint || null,
      enabled: Boolean(dev.enabled),
      api_key: dev.api_key || "",
      local_user: dev.local_user || "",
      local_pass: dev.local_pass || "",
    })
  );
  return hash.digest("hex");
}

function defaultIntegrationFactory(dev) {
  if (!dev.api_key) {
    const err = new Error(`Managed controller '${dev.id}' has no Integration API key configured`);
    err.statusCode = 503;
    throw err;
  }
  return {
    client: new UniFiIntegrationClient({
      host: dev.base_url,
      apiKey: dev.api_key,
      verifyTls: parseVerifyTls(dev.verify_tls),
      timeoutMs: 12000,
    }),
    siteId: dev.site_id || dev.site_reference || "default",
  };
}

function defaultLocalFactory(dev, env = {}) {
  if (!dev.local_user || !dev.local_pass) {
    const err = new Error(
      `Local controller credentials (local_user / local_pass) are not configured for '${dev.id}'`
    );
    err.statusCode = 503;
    throw err;
  }
  const certFingerprint =
    dev.cert_fingerprint ||
    (dev.id === "ctrl-primary" ? (env.UNIFI_LOCAL_CERT_FINGERPRINT || "").trim() || null : null);
  return {
    client: new UniFiLocalClient({
      baseUrl: dev.local_base_url || dev.base_url,
      username: dev.local_user,
      password: dev.local_pass,
      site: dev.site_id || dev.site_reference || "default",
      verifyTls: parseVerifyTls(dev.verify_tls),
      certFingerprint,
    }),
    siteId: dev.site_id || dev.site_reference || "default",
    baseUrl: dev.local_base_url || dev.base_url,
  };
}

class Semaphore {
  constructor(limit) {
    this.limit = Math.max(1, Number(limit || 1));
    this.active = 0;
    this.queue = [];
  }

  async acquire() {
    if (this.active < this.limit) {
      this.active += 1;
      return () => this.release();
    }
    return new Promise((resolve) => {
      this.queue.push(() => {
        this.active += 1;
        resolve(() => this.release());
      });
    });
  }

  release() {
    this.active = Math.max(0, this.active - 1);
    const next = this.queue.shift();
    if (next) next();
  }
}

export class MultiDeviceOrchestrator {
  constructor({
    store,
    responseCache = null,
    env = {},
    integrationClientFactory = defaultIntegrationFactory,
    localClientFactory = (dev) => defaultLocalFactory(dev, env),
    maxConcurrentSyncs = MAX_CONCURRENT_CONTROLLER_SYNCS,
    wanIntervalSec = 15,
    metricsIntervalSec = 30,
    inventoryIntervalSec = 300,
    flowIntervalSec = 60,
    flowRetentionDays = 7,
    flowMaxRows = 250000,
    rollupRetentionDays = 90,
    maxRetries = 2,
    baseDelayMs = 400,
    now = () => new Date(),
  }) {
    this.store = store;
    this.responseCache = responseCache;
    this.env = env;
    this.integrationClientFactory = integrationClientFactory;
    this.localClientFactory = localClientFactory;
    this.semaphore = new Semaphore(maxConcurrentSyncs);
    this.wanIntervalSec = wanIntervalSec;
    this.metricsIntervalSec = metricsIntervalSec;
    this.inventoryIntervalSec = inventoryIntervalSec;
    this.flowIntervalSec = flowIntervalSec;
    this.flowRetentionDays = flowRetentionDays;
    this.flowMaxRows = flowMaxRows;
    this.rollupRetentionDays = rollupRetentionDays;
    this.maxRetries = maxRetries;
    this.baseDelayMs = baseDelayMs;
    this.now = now;

    this.running = false;
    this.runtimes = new Map();
    this.deviceLocks = new Map();
  }

  invalidateControllerCache(controllerId) {
    if (!this.responseCache) return;
    if (typeof this.responseCache.invalidateMatching === "function") {
      this.responseCache.invalidateMatching(`ctrl=${controllerId}`);
      return;
    }
    this.responseCache.invalidatePrefix("overview:");
    this.responseCache.invalidatePrefix("diagnostics:");
  }

  async withDeviceLock(controllerId, fn) {
    const prev = this.deviceLocks.get(controllerId) || Promise.resolve();
    let releaseLock;
    const next = new Promise((resolve) => {
      releaseLock = resolve;
    });
    const chained = prev.then(() => next);
    this.deviceLocks.set(controllerId, chained);
    await prev;
    try {
      return await fn();
    } finally {
      releaseLock();
      if (this.deviceLocks.get(controllerId) === chained) {
        this.deviceLocks.delete(controllerId);
      }
    }
  }

  buildRuntime(devWithSecrets) {
    const controllerId = devWithSecrets.id;
    const fp = fingerprintDeviceConfig(devWithSecrets);
    let integrationPair = null;
    let localPair = null;

    const getIntegration = () => {
      if (!integrationPair) {
        integrationPair = this.integrationClientFactory(devWithSecrets);
      }
      return integrationPair;
    };

    const getLocal = () => {
      if (!localPair) {
        localPair = this.localClientFactory(devWithSecrets);
      }
      return localPair;
    };

    const collector = new ScheduledCollector({
      controllerId,
      getClient: getIntegration,
      store: this.store,
      intervals: {
        wanSec: this.wanIntervalSec,
        metricsSec: this.metricsIntervalSec,
        inventorySec: this.inventoryIntervalSec,
      },
      maxRetries: this.maxRetries,
      baseDelayMs: this.baseDelayMs,
      now: this.now,
      onSnapshotUpdated: () => {
        this.invalidateControllerCache(controllerId);
      },
      onStatus: (cid, statusPayload) => {
        try {
          this.store.registry.recordCollectorStatus(cid, statusPayload);
        } catch {
          // status recording must never crash polling loop
        }
      },
    });

    const inventorySync = new InventorySyncManager({
      controllerId,
      getLocalClient: getLocal,
      store: this.store,
      intervalSec: this.inventoryIntervalSec,
      maxRetries: this.maxRetries,
      baseDelayMs: this.baseDelayMs,
      now: this.now,
    });

    const flowSync = new FlowSyncManager({
      controllerId,
      getLocalClient: getLocal,
      store: this.store,
      intervalSec: this.flowIntervalSec,
      retentionDays: this.flowRetentionDays,
      rollupRetentionDays: this.rollupRetentionDays,
      maxRows: this.flowMaxRows,
      maxRetries: this.maxRetries,
      baseDelayMs: this.baseDelayMs,
      now: this.now,
      onSynced: () => {
        this.invalidateControllerCache(controllerId);
      },
    });

    const dnsIngestor =
      controllerId === "ctrl-primary" && (this.env.DNS_RESOLVER_URL || this.env.ADGUARD_URL)
        ? new DnsResolverIngestor({
            store: this.store,
            controllerId,
            resolverUrl: this.env.DNS_RESOLVER_URL || this.env.ADGUARD_URL || "",
            resolverType: this.env.DNS_RESOLVER_TYPE || (this.env.ADGUARD_URL ? "adguard" : "generic"),
            token: this.env.DNS_RESOLVER_TOKEN || "",
            username: this.env.DNS_RESOLVER_USER || this.env.ADGUARD_USER || "",
            password: this.env.DNS_RESOLVER_PASS || this.env.ADGUARD_PASS || "",
            intervalSec: Number(this.env.DNS_POLL_INTERVAL_SEC || 60),
            siteId: devWithSecrets.site_id || devWithSecrets.site_reference || "default",
          })
        : null;

    return {
      controllerId,
      fingerprint: fp,
      device: {
        id: devWithSecrets.id,
        name: devWithSecrets.name,
        base_url: devWithSecrets.base_url,
        site_id: devWithSecrets.site_id || devWithSecrets.site_reference || "default",
        verify_tls: parseVerifyTls(devWithSecrets.verify_tls),
        enabled: Boolean(devWithSecrets.enabled),
      },
      collector,
      inventorySync,
      flowSync,
      dnsIngestor,
      getIntegration,
      getLocal,
    };
  }

  stopRuntime(rt) {
    try {
      rt.collector?.stop();
    } catch {
      // ignore
    }
    try {
      rt.inventorySync?.stop();
    } catch {
      // ignore
    }
    try {
      rt.flowSync?.stop();
    } catch {
      // ignore
    }
    try {
      rt.dnsIngestor?.stop();
    } catch {
      // ignore
    }
  }

  startRuntime(rt) {
    rt.collector.start();
    rt.inventorySync.start();
    rt.flowSync.start();
    rt.dnsIngestor?.start();
  }

  syncRegistry() {
    const listed = this.store.registry.listDevices({ includeDisabled: true });
    const enabledIds = new Set();

    for (const summary of listed) {
      if (!summary.enabled) {
        const existing = this.runtimes.get(summary.id);
        if (existing) {
          this.stopRuntime(existing);
          this.runtimes.delete(summary.id);
        }
        continue;
      }
      enabledIds.add(summary.id);
      const full = this.store.registry.getDevice(summary.id, { includeSecrets: true });
      if (!full) continue;
      const fp = fingerprintDeviceConfig(full);
      const existing = this.runtimes.get(summary.id);
      if (existing && existing.fingerprint === fp) {
        existing.device.name = full.name;
        continue;
      }
      if (existing) {
        this.stopRuntime(existing);
        this.runtimes.delete(summary.id);
      }
      const rt = this.buildRuntime(full);
      this.runtimes.set(summary.id, rt);
      if (this.running) {
        this.startRuntime(rt);
      }
    }

    for (const [id, rt] of this.runtimes.entries()) {
      if (!enabledIds.has(id)) {
        this.stopRuntime(rt);
        this.runtimes.delete(id);
      }
    }
    return { active_controllers: this.runtimes.size };
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.syncRegistry();
    let idx = 0;
    for (const rt of this.runtimes.values()) {
      const delayMs = idx * 150;
      idx += 1;
      if (delayMs === 0) {
        this.startRuntime(rt);
      } else {
        setTimeout(() => {
          if (this.running && this.runtimes.get(rt.controllerId) === rt) {
            this.startRuntime(rt);
          }
        }, delayMs).unref?.();
      }
    }
  }

  stop() {
    this.running = false;
    for (const rt of this.runtimes.values()) {
      this.stopRuntime(rt);
    }
    this.runtimes.clear();
  }

  getRuntime(controllerId) {
    let rt = this.runtimes.get(controllerId);
    if (!rt) {
      this.syncRegistry();
      rt = this.runtimes.get(controllerId);
    }
    if (!rt) {
      const dev = this.store.registry.getDevice(controllerId);
      if (!dev) {
        const err = new Error(`Managed device '${controllerId}' not found`);
        err.statusCode = 404;
        throw err;
      }
      if (!dev.enabled) {
        const err = new Error(`Managed device '${controllerId}' is disabled`);
        err.statusCode = 409;
        throw err;
      }
      const full = this.store.registry.getDevice(controllerId, { includeSecrets: true });
      rt = this.buildRuntime(full);
      this.runtimes.set(controllerId, rt);
    }
    return rt;
  }

  getIntegrationClient(controllerId) {
    const rt = this.getRuntime(controllerId);
    return rt.getIntegration();
  }

  getLocalClientInfo(controllerId) {
    const rt = this.getRuntime(controllerId);
    return rt.getLocal();
  }

  getCollector(controllerId) {
    return this.runtimes.get(controllerId)?.collector ?? null;
  }

  getInventorySync(controllerId) {
    return this.runtimes.get(controllerId)?.inventorySync ?? null;
  }

  getFlowSync(controllerId) {
    return this.runtimes.get(controllerId)?.flowSync ?? null;
  }

  getDnsIngestor(controllerId) {
    return this.runtimes.get(controllerId)?.dnsIngestor ?? null;
  }

  async triggerSync(controllerId, { actor = "administrator" } = {}) {
    const rt = this.getRuntime(controllerId);
    return this.withDeviceLock(controllerId, async () => {
      const releaseSlot = await this.semaphore.acquire();
      const t0 = Date.now();
      try {
        const [colRes, invRes, flowRes] = await Promise.allSettled([
          rt.collector.collectFullSnapshot(),
          rt.inventorySync.syncOnce(),
          rt.flowSync.syncOnce(),
        ]);

        const errors = [];
        const collectorVal = colRes.status === "fulfilled" ? colRes.value : null;
        if (colRes.status === "rejected") {
          errors.push(`collector: ${colRes.reason?.message || colRes.reason}`);
        } else if (collectorVal?.status === "failed") {
          errors.push(`collector: ${collectorVal.error || "failed"}`);
        }

        const invVal = invRes.status === "fulfilled" ? invRes.value : null;
        if (invRes.status === "rejected") {
          errors.push(`inventory: ${invRes.reason?.message || invRes.reason}`);
        } else if (invVal?.status === "failed") {
          errors.push(`inventory: ${invVal.errors?.[0] || "failed"}`);
        }

        const flowVal = flowRes.status === "fulfilled" ? flowRes.value : null;
        if (flowRes.status === "rejected") {
          errors.push(`flows: ${flowRes.reason?.message || flowRes.reason}`);
        } else if (flowVal?.status === "failed") {
          errors.push(`flows: ${flowVal.errors?.[0] || "failed"}`);
        }

        const durationMs = Date.now() - t0;
        const ok = errors.length === 0;
        this.store.registry.recordCollectorStatus(controllerId, {
          ok,
          latencyMs: durationMs,
          error: errors.length > 0 ? errors.join("; ") : null,
        });
        this.invalidateControllerCache(controllerId);

        this.store.registry._appendAudit({
          controllerId,
          actor,
          action: "synced",
          summary: ok
            ? `Manual sync succeeded in ${durationMs}ms`
            : `Manual sync finished with errors: ${errors.join("; ")}`,
          after: { ok, duration_ms: durationMs, errors },
        });

        return {
          controller_id: controllerId,
          ok,
          duration_ms: durationMs,
          collector: collectorVal,
          inventory: invVal,
          flows: flowVal,
          errors,
        };
      } finally {
        releaseSlot();
      }
    });
  }

  getDiagnosticsSummary() {
    const devices = this.store.registry.listDevices({ includeDisabled: true });
    return devices.map((dev) => {
      const rt = this.runtimes.get(dev.id);
      return {
        ...dev,
        runtime_active: Boolean(rt),
        collector: rt?.collector?.getHealth() ?? null,
        inventory: rt?.inventorySync?.getHealth() ?? null,
        flows: rt?.flowSync?.getHealth() ?? null,
      };
    });
  }
}
