import { retryWithBackoff } from "./collector.mjs";
import {
  normalizeLocalClients,
  normalizeLocalDevices,
  normalizeLocalNetworks,
} from "./inventory.mjs";

export class InventorySyncManager {
  constructor({
    controllerId = "ctrl-primary",
    getLocalClient,
    store,
    intervalSec = 300,
    maxRetries = 2,
    baseDelayMs = 400,
    now = () => new Date(),
  }) {
    this.controllerId = controllerId;
    this.getLocalClient = getLocalClient;
    this.store = store;
    this.intervalSec = intervalSec;
    this.maxRetries = maxRetries;
    this.baseDelayMs = baseDelayMs;
    this.now = now;

    this.running = false;
    this.timer = null;
    this.active = false;
    this.lastCapabilities = null;
    this.lastSyncAt = null;
    this.lastError = null;
    this.configured = false;
  }

  start() {
    if (this.running) return;
    this.running = true;
    void this.syncOnce();
    this.timer = setInterval(() => {
      void this.syncOnce();
    }, this.intervalSec * 1000);
  }

  stop() {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async syncOnce() {
    if (this.active) {
      return { skippedOverlap: true };
    }
    this.active = true;

    let clientInfo;
    try {
      clientInfo = this.getLocalClient();
      this.configured = true;
    } catch (err) {
      this.configured = false;
      this.lastError = err.message;
      this.active = false;
      return { configured: false, error: err.message };
    }

    const { client, siteId } = clientInfo;
    const startedAt = this.now().toISOString();
    const runId = this.store.startInventorySyncRun(startedAt, this.controllerId);
    const errors = [];
    let devicesUpserted = 0;
    let portsUpserted = 0;
    let networksUpserted = 0;
    let clientsUpserted = 0;

    try {
      const observedAt = this.now().toISOString();

      // 1. Devices -> ports -> uplink map -> LLDP
      let rawDevices = [];
      let sysinfo = [];
      try {
        const devRes = await retryWithBackoff(() => client.getDevices(), {
          maxRetries: this.maxRetries,
          baseDelayMs: this.baseDelayMs,
        });
        rawDevices = devRes.value;
        try {
          sysinfo = await client.getSysInfo();
        } catch {
          sysinfo = [];
        }
        const norm = normalizeLocalDevices(rawDevices, siteId, observedAt, sysinfo);
        devicesUpserted = this.store.upsertInventoryDevices(norm.devices, observedAt, this.controllerId);
        this.store.upsertDeviceUplinks(norm.uplinks, this.controllerId);
        portsUpserted = this.store.upsertSwitchPorts(norm.ports, this.controllerId);
        this.store.upsertLldpNeighbors(norm.lldpNeighbors, this.controllerId);
      } catch (err) {
        errors.push(`devices: ${err.message}`);
      }

      // 2. Networks & VLANs (isolated so failure keeps last-good network_inventory)
      try {
        const netRes = await retryWithBackoff(() => client.getNetworks(), {
          maxRetries: this.maxRetries,
          baseDelayMs: this.baseDelayMs,
        });
        const normNets = normalizeLocalNetworks(netRes.value, siteId, observedAt);
        networksUpserted = this.store.upsertInventoryNetworks(normNets, observedAt, this.controllerId);
      } catch (err) {
        errors.push(`networks: ${err.message}`);
      }

      // 3. Active & known clients (isolated so failure keeps last-good client_association)
      try {
        const staRes = await retryWithBackoff(() => client.getActiveClients(), {
          maxRetries: this.maxRetries,
          baseDelayMs: this.baseDelayMs,
        });
        let allUsers = [];
        try {
          allUsers = await client.getAllKnownClients();
        } catch {
          allUsers = [];
        }
        const normClients = normalizeLocalClients(staRes.value, allUsers, siteId, observedAt);
        clientsUpserted = this.store.upsertClientAssociations(normClients, observedAt, this.controllerId);
      } catch (err) {
        errors.push(`clients: ${err.message}`);
      }

      const succeededAny = devicesUpserted > 0 || networksUpserted > 0 || clientsUpserted > 0;
      const status =
        errors.length === 0 ? "ok" : succeededAny ? "partial" : "failed";

      this.store.finishInventorySyncRun(runId, {
        finishedAt: this.now().toISOString(),
        status,
        devicesUpserted,
        clientsUpserted,
        networksUpserted,
        portsUpserted,
        errors: errors.length > 0 ? errors : null,
      });

      this.lastSyncAt = observedAt;
      this.lastError = errors.length > 0 ? errors.join("; ") : null;

      return {
        runId,
        status,
        devicesUpserted,
        clientsUpserted,
        networksUpserted,
        portsUpserted,
        errors,
      };
    } catch (err) {
      this.store.finishInventorySyncRun(runId, {
        finishedAt: this.now().toISOString(),
        status: "failed",
        errors: [err.message || "Inventory sync failed"],
      });
      this.lastError = err.message;
      return { runId, status: "failed", error: err.message };
    } finally {
      this.active = false;
    }
  }
}
