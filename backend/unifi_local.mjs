import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import { URL } from "node:url";

function parseSetCookieHeader(setCookie) {
  if (!setCookie) return {};
  const list = Array.isArray(setCookie) ? setCookie : [setCookie];
  const jar = {};
  for (const raw of list) {
    const firstPart = String(raw).split(";")[0];
    const eq = firstPart.indexOf("=");
    if (eq > 0) {
      const name = firstPart.slice(0, eq).trim();
      const val = firstPart.slice(eq + 1).trim();
      jar[name] = val;
    }
  }
  return jar;
}

function buildHttpsAgent({ verifyTls = true, certFingerprint = null }) {
  if (certFingerprint) {
    const expected = certFingerprint.replace(/:/g, "").toUpperCase();
    return new https.Agent({
      rejectUnauthorized: false,
      checkServerIdentity: (_host, cert) => {
        const actual = String(cert?.fingerprint256 || "").replace(/:/g, "").toUpperCase();
        if (!actual || actual !== expected) {
          console.warn(
            `[unifi_local] Console TLS certificate fingerprint mismatch (expected ${expected.slice(0, 12)}..., got ${actual.slice(0, 12)}...). Re-pin UNIFI_CERT_FINGERPRINT if firmware updated.`
          );
          return new Error("TLS certificate fingerprint mismatch");
        }
        return undefined;
      },
    });
  }
  if (verifyTls === false) {
    return new https.Agent({ rejectUnauthorized: false });
  }
  if (typeof verifyTls === "string") {
    return new https.Agent({
      rejectUnauthorized: true,
      ca: fs.readFileSync(verifyTls, "utf8"),
    });
  }
  return new https.Agent({ rejectUnauthorized: true });
}

function rawHttpRequest(
  fullUrl,
  { method = "GET", headers = {}, body = null, agent = null, timeoutMs = 20000 } = {}
) {
  const parsed = new URL(fullUrl);
  const isHttps = parsed.protocol === "https:";
  const transport = isHttps ? https : http;

  return new Promise((resolve, reject) => {
    const req = transport.request(
      parsed,
      {
        method,
        headers,
        timeout: timeoutMs,
        ...(isHttps && agent ? { agent } : {}),
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json = null;
          try {
            json = text ? JSON.parse(text) : {};
          } catch {
            json = { raw: text };
          }
          resolve({
            statusCode: res.statusCode || 0,
            headers: res.headers,
            body: json,
          });
        });
      }
    );
    req.on("timeout", () => {
      req.destroy(new Error(`UniFi local controller request timed out after ${timeoutMs}ms`));
    });
    req.on("error", reject);
    if (body !== null && body !== undefined) {
      req.write(body);
    }
    req.end();
  });
}

export class UniFiLocalClient {
  constructor({
    baseUrl,
    username,
    password,
    site = "default",
    verifyTls = true,
    certFingerprint = null,
    timeoutMs = 20000,
  }) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.username = username;
    this.password = password;
    this.site = site || "default";
    this.timeoutMs = timeoutMs;
    this.agent = buildHttpsAgent({ verifyTls, certFingerprint });
    this.cookies = {};
    this.csrfToken = null;
    this._loginPromise = null;
  }

  _cookieHeader() {
    return Object.entries(this.cookies)
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");
  }

  _captureSessionHeaders(headers) {
    const parsedCookies = parseSetCookieHeader(headers["set-cookie"]);
    if (Object.keys(parsedCookies).length > 0) {
      this.cookies = { ...this.cookies, ...parsedCookies };
    }
    const csrf = headers["x-csrf-token"] || headers["X-CSRF-Token"];
    if (csrf) {
      this.csrfToken = Array.isArray(csrf) ? csrf[0] : String(csrf);
    }
  }

  async login() {
    if (this._loginPromise) {
      return this._loginPromise;
    }

    this._loginPromise = (async () => {
      const loginUrl = `${this.baseUrl}/api/auth/login`;
      // Try modern JSON payload first (Network 7.3+/11.x)
      let resp = await rawHttpRequest(loginUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          username: this.username,
          password: this.password,
          remember: true,
        }),
        agent: this.agent,
        timeoutMs: Math.min(this.timeoutMs, 15000),
      });

      // Fallback to form-encoded body if controller rejects JSON format
      if (resp.statusCode === 400 || resp.statusCode === 415) {
        const form = new URLSearchParams({
          username: this.username,
          password: this.password,
          remember: "true",
        }).toString();
        resp = await rawHttpRequest(loginUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            Accept: "application/json",
          },
          body: form,
          agent: this.agent,
          timeoutMs: Math.min(this.timeoutMs, 15000),
        });
      }

      if (resp.statusCode < 200 || resp.statusCode >= 300) {
        const err = new Error(`Local controller login failed with HTTP ${resp.statusCode}`);
        err.statusCode = resp.statusCode;
        throw err;
      }

      this._captureSessionHeaders(resp.headers);
    })();

    try {
      await this._loginPromise;
    } finally {
      this._loginPromise = null;
    }
  }

  _siteUrl(endpointPath) {
    const clean = endpointPath.replace(/^\/+/, "");
    return `${this.baseUrl}/proxy/network/api/s/${encodeURIComponent(this.site)}/${clean}`;
  }

  _v2SiteUrl(endpointPath) {
    const clean = endpointPath.replace(/^\/+/, "");
    return `${this.baseUrl}/proxy/network/v2/api/site/${encodeURIComponent(this.site)}/${clean}`;
  }

  async _sendUrl(targetUrl, method, bodyObj = null) {
    if (Object.keys(this.cookies).length === 0) {
      await this.login();
    }

    const doSend = async () => {
      const headers = {
        Accept: "application/json",
      };
      const cookieStr = this._cookieHeader();
      if (cookieStr) headers.Cookie = cookieStr;
      if (this.csrfToken) headers["X-CSRF-Token"] = this.csrfToken;
      let serialized = null;
      if (bodyObj !== null && bodyObj !== undefined) {
        headers["Content-Type"] = "application/json";
        serialized = JSON.stringify(bodyObj);
      }
      return rawHttpRequest(targetUrl, {
        method,
        headers,
        body: serialized,
        agent: this.agent,
        timeoutMs: this.timeoutMs,
      });
    };

    let resp = await doSend();
    if (resp.statusCode === 401 || resp.statusCode === 403) {
      // Session expired or CSRF rotated: re-authenticate once (mutex-guarded) and retry once.
      this.cookies = {};
      await this.login();
      resp = await doSend();
    }

    this._captureSessionHeaders(resp.headers);
    return resp;
  }

  requestRaw(method, endpointPath, bodyObj = null) {
    return this._sendUrl(this._siteUrl(endpointPath), method, bodyObj);
  }

  async requestV2(method, endpointPath, bodyObj = null) {
    const resp = await this._sendUrl(this._v2SiteUrl(endpointPath), method, bodyObj);
    if (resp.statusCode < 200 || resp.statusCode >= 300) {
      const err = new Error(`UniFi v2 API ${endpointPath} failed with HTTP ${resp.statusCode}`);
      err.statusCode = resp.statusCode;
      throw err;
    }
    return resp.body;
  }

  async requestData(method, endpointPath, bodyObj = null) {
    const resp = await this.requestRaw(method, endpointPath, bodyObj);
    if (resp.statusCode < 200 || resp.statusCode >= 300) {
      const err = new Error(`UniFi local API ${endpointPath} failed with HTTP ${resp.statusCode}`);
      err.statusCode = resp.statusCode;
      throw err;
    }
    const data = resp.body?.data;
    return Array.isArray(data) ? data : [];
  }

  getDevices() {
    return this.requestData("GET", "stat/device");
  }

  getSysInfo() {
    return this.requestData("GET", "stat/sysinfo");
  }

  getActiveClients() {
    return this.requestData("GET", "stat/sta");
  }

  getAllKnownClients() {
    return this.requestData("GET", "stat/alluser");
  }

  getNetworks() {
    return this.requestData("GET", "rest/networkconf");
  }

  getHealth() {
    return this.requestData("GET", "stat/health");
  }

  getTrafficFlowStats(period = "DAY", top = 30) {
    return this.requestV2(
      "GET",
      `traffic-flow-latest-statistics?period=${encodeURIComponent(period)}&top=${Number(top)}`
    );
  }

  async getTrafficFlows({ timestampFrom, timestampTo, pageSize = 200, pageNumber = 0 } = {}) {
    const payload = await this.requestV2("POST", "traffic-flows", {
      timestampFrom,
      timestampTo,
      pageSize,
      pageNumber,
    });
    return Array.isArray(payload?.data) ? payload.data : [];
  }

  async getSystemLog({ timestampFrom, timestampTo, pageSize = 100, pageNumber = 0 } = {}) {
    const payload = await this.requestV2("POST", "system-log/all", {
      timestampFrom,
      timestampTo,
      pageSize,
      pageNumber,
    });
    return Array.isArray(payload?.data) ? payload.data : [];
  }

  async getFirewallPolicies() {
    const payload = await this.requestV2("GET", "firewall-policies");
    return Array.isArray(payload) ? payload : Array.isArray(payload?.data) ? payload.data : [];
  }

  async getV2ActiveClients() {
    const payload = await this.requestV2("GET", "clients/active");
    return Array.isArray(payload) ? payload : Array.isArray(payload?.data) ? payload.data : [];
  }

  getStaticRoutes() {
    return this.requestData("GET", "rest/routing");
  }

  async getTopologyOptional() {
    const resp = await this.requestRaw("GET", "stat/topology");
    if (resp.statusCode >= 200 && resp.statusCode < 300) {
      return { available: true, status: resp.statusCode, data: resp.body?.data ?? [] };
    }
    return { available: false, status: resp.statusCode, data: [] };
  }

  async probeCapabilities() {
    const nowMs = Date.now();
    const probes = [
      { capability: "Device inventory (detailed)", method: "GET", path: "stat/device" },
      { capability: "Product / build catalog", method: "GET", path: "stat/sysinfo" },
      { capability: "Active clients (full)", method: "GET", path: "stat/sta" },
      { capability: "Known / offline clients", method: "GET", path: "stat/alluser" },
      { capability: "Network & VLAN config", method: "GET", path: "rest/networkconf" },
      { capability: "Controller topology", method: "GET", path: "stat/topology" },
      {
        capability: "Daily client history",
        method: "POST",
        path: "stat/report/daily.sta",
        body: { attrs: ["bytes", "time"], start: nowMs - 86400_000, end: nowMs },
      },
    ];

    const results = [];
    for (const p of probes) {
      try {
        const resp = await this.requestRaw(p.method, p.path, p.body ?? null);
        const ok = resp.statusCode >= 200 && resp.statusCode < 300;
        const rows = Array.isArray(resp.body?.data) ? resp.body.data : [];
        const first = rows[0] ?? null;
        results.push({
          capability: p.capability,
          endpoint: p.path,
          method: p.method,
          http_status: resp.statusCode,
          available: ok,
          record_count: ok ? rows.length : null,
          sample_keys: first && typeof first === "object" ? Object.keys(first).slice(0, 20) : [],
          has_port_table: p.path === "stat/device" && Array.isArray(first?.port_table),
          has_lldp_table: p.path === "stat/device" && Array.isArray(first?.lldp_table),
          has_uplink: p.path === "stat/device" && Boolean(first?.uplink),
          note: ok ? "Available on controller" : `Not available on this build (HTTP ${resp.statusCode})`,
        });
      } catch (err) {
        results.push({
          capability: p.capability,
          endpoint: p.path,
          method: p.method,
          http_status: err.statusCode ?? null,
          available: false,
          record_count: null,
          sample_keys: [],
          note: err.message || "Probe failed",
        });
      }
    }
    return results;
  }
}
