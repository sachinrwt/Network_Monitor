import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { loadRootEnv } from "./env.mjs";
import { parsePcapFile, readPacketHexFromFile } from "./pcap_parser.mjs";

const SAFE_IFACE_RE = /^[a-zA-Z0-9._:-]{1,32}$/;
const SAFE_FILENAME_RE = /^[a-zA-Z0-9_-]+\.(pcap|pcapng)$/;
const FORBIDDEN_FILTER_CHARS = /[;&|`$><\\\r\n"'{}[\]~*?]/;

const BPF_ALLOWED_KEYWORDS = new Set([
  "host",
  "net",
  "port",
  "portrange",
  "src",
  "dst",
  "tcp",
  "udp",
  "icmp",
  "icmp6",
  "arp",
  "vlan",
  "ip",
  "ip6",
  "ether",
  "and",
  "or",
  "not",
  "broadcast",
  "multicast",
]);

function isValidPort(val) {
  const n = Number(val);
  return Number.isInteger(n) && n >= 1 && n <= 65535;
}

function isValidIpOrCidr(token) {
  if (net.isIP(token) !== 0) return true;
  const slashIdx = token.indexOf("/");
  if (slashIdx <= 0) return false;
  const ip = token.slice(0, slashIdx);
  const prefix = Number(token.slice(slashIdx + 1));
  const fam = net.isIP(ip);
  if (fam === 4) return Number.isInteger(prefix) && prefix >= 0 && prefix <= 32;
  if (fam === 6) return Number.isInteger(prefix) && prefix >= 0 && prefix <= 128;
  return false;
}

function isValidBpfToken(token) {
  if (BPF_ALLOWED_KEYWORDS.has(token.toLowerCase())) return true;
  if (isValidIpOrCidr(token)) return true;
  if (isValidPort(token)) return true;
  if (/^\d{1,5}-\d{1,5}$/.test(token)) {
    const [a, b] = token.split("-").map(Number);
    return a >= 1 && a <= 65535 && b >= a && b <= 65535;
  }
  if (/^([0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}$/.test(token)) return true;
  return false;
}

export function validateInterfaceName(iface) {
  if (!iface || typeof iface !== "string" || !SAFE_IFACE_RE.test(iface.trim())) {
    const err = new Error("Invalid network interface name");
    err.statusCode = 400;
    throw err;
  }
  return iface.trim();
}

export function validateCaptureFilter(input = {}) {
  if (typeof input === "string") {
    return validateRawBpf(input);
  }

  const parts = [];
  if (input.protocol) {
    const proto = String(input.protocol).trim().toLowerCase();
    const map = {
      tcp: "tcp",
      udp: "udp",
      icmp: "icmp",
      icmp6: "icmp6",
      arp: "arp",
      vlan: "vlan",
      ip: "ip",
      ip6: "ip6",
      dns: "port 53",
      http: "tcp port 80",
      https: "tcp port 443",
    };
    if (!map[proto]) {
      const err = new Error(`Unsupported capture protocol filter: '${input.protocol}'`);
      err.statusCode = 400;
      throw err;
    }
    parts.push(map[proto]);
  }
  if (input.srcIp) {
    const ip = String(input.srcIp).trim();
    if (!isValidIpOrCidr(ip)) {
      const err = new Error(`Invalid source IP/CIDR filter: '${ip}'`);
      err.statusCode = 400;
      throw err;
    }
    parts.push(`src ${ip.includes("/") ? "net" : "host"} ${ip}`);
  }
  if (input.dstIp) {
    const ip = String(input.dstIp).trim();
    if (!isValidIpOrCidr(ip)) {
      const err = new Error(`Invalid destination IP/CIDR filter: '${ip}'`);
      err.statusCode = 400;
      throw err;
    }
    parts.push(`dst ${ip.includes("/") ? "net" : "host"} ${ip}`);
  }
  if (input.subnet) {
    const sub = String(input.subnet).trim();
    if (!isValidIpOrCidr(sub)) {
      const err = new Error(`Invalid subnet/CIDR filter: '${sub}'`);
      err.statusCode = 400;
      throw err;
    }
    parts.push(`net ${sub}`);
  }
  if (input.srcPort !== undefined && input.srcPort !== null && input.srcPort !== "") {
    if (!isValidPort(input.srcPort)) {
      const err = new Error(`Invalid source port: '${input.srcPort}'`);
      err.statusCode = 400;
      throw err;
    }
    parts.push(`src port ${Number(input.srcPort)}`);
  }
  if (input.dstPort !== undefined && input.dstPort !== null && input.dstPort !== "") {
    if (!isValidPort(input.dstPort)) {
      const err = new Error(`Invalid destination port: '${input.dstPort}'`);
      err.statusCode = 400;
      throw err;
    }
    parts.push(`dst port ${Number(input.dstPort)}`);
  }
  if (input.bpf) {
    const raw = validateRawBpf(String(input.bpf));
    if (raw) parts.push(`(${raw})`);
  }

  return parts.join(" and ");
}

function validateRawBpf(expr) {
  const trimmed = String(expr || "").trim();
  if (!trimmed) return "";
  if (trimmed.length > 256) {
    const err = new Error("Capture filter exceeds 256 characters");
    err.statusCode = 400;
    throw err;
  }
  if (FORBIDDEN_FILTER_CHARS.test(trimmed)) {
    const err = new Error("Capture filter contains forbidden characters");
    err.statusCode = 400;
    throw err;
  }

  const normalized = trimmed.replace(/\(/g, " ( ").replace(/\)/g, " ) ");
  const tokens = normalized.split(/\s+/).filter(Boolean);
  let depth = 0;
  for (const tok of tokens) {
    if (tok === "(") {
      depth += 1;
      continue;
    }
    if (tok === ")") {
      depth -= 1;
      if (depth < 0) {
        const err = new Error("Unbalanced parentheses in capture filter");
        err.statusCode = 400;
        throw err;
      }
      continue;
    }
    if (!isValidBpfToken(tok)) {
      const err = new Error(`Disallowed BPF filter token: '${tok}'`);
      err.statusCode = 400;
      throw err;
    }
  }
  if (depth !== 0) {
    const err = new Error("Unbalanced parentheses in capture filter");
    err.statusCode = 400;
    throw err;
  }
  return trimmed;
}

export function defaultTcpProbe(host, port, timeoutMs = 2000) {
  return new Promise((resolve) => {
    if (!host) return resolve({ reachable: false, reason: "Host not configured" });
    const sock = net.createConnection({ host, port, timeout: timeoutMs });
    sock.on("connect", () => {
      sock.destroy();
      resolve({ reachable: true, reason: null });
    });
    sock.on("timeout", () => {
      sock.destroy();
      resolve({ reachable: false, reason: `TCP port ${port} probe timed out (${timeoutMs}ms)` });
    });
    sock.on("error", (err) => {
      resolve({ reachable: false, reason: `TCP port ${port} ${err.code || err.message}` });
    });
  });
}

function extractHostFromUrl(urlLike) {
  if (!urlLike) return null;
  try {
    return new URL(urlLike).hostname;
  } catch {
    return String(urlLike).replace(/^https?:\/\//, "").split(/[:/]/)[0] || null;
  }
}

function resolveSshAuth({ user, keyPath, password }) {
  if (!user) {
    return { configured: false, mode: null, keyPath: null, password: null, invalidKeyPath: false };
  }
  if (keyPath && fs.existsSync(keyPath)) {
    return { configured: true, mode: "key", keyPath, password: null, invalidKeyPath: false };
  }
  if (password) {
    return { configured: true, mode: "password", keyPath: null, password, invalidKeyPath: Boolean(keyPath) };
  }
  return { configured: false, mode: null, keyPath: null, password: null, invalidKeyPath: Boolean(keyPath) };
}

function createAskPassScript() {
  const token = crypto.randomUUID();
  if (process.platform === "win32") {
    const filePath = path.join(os.tmpdir(), `unifi-askpass-${token}.cmd`);
    const content = `@echo off\r\n"${process.execPath}" -e "process.stdout.write(process.env.UNIFI_SSH_ASKPASS_SECRET||'')" \r\n`;
    fs.writeFileSync(filePath, content, { encoding: "utf8" });
    return filePath;
  }
  const filePath = path.join(os.tmpdir(), `unifi-askpass-${token}.sh`);
  const content = `#!/bin/sh\nexec "${process.execPath}" -e "process.stdout.write(process.env.UNIFI_SSH_ASKPASS_SECRET||'')"\n`;
  fs.writeFileSync(filePath, content, { encoding: "utf8", mode: 0o700 });
  return filePath;
}

export class PacketCaptureManager {
  constructor({
    store,
    captureDir = path.resolve(process.cwd(), "data", "captures"),
    envPath = path.resolve(process.cwd(), ".env"),
    tcpProbe = defaultTcpProbe,
    spawnProcess = spawn,
    retentionDays = 14,
    maxTotalBytes = 500 * 1024 * 1024,
    maxFileBytes = 50 * 1024 * 1024,
    now = () => new Date(),
  }) {
    this.store = store;
    this.captureDir = path.resolve(captureDir);
    this.envPath = envPath;
    this.tcpProbe = tcpProbe;
    this.spawnProcess = spawnProcess;
    this.retentionDays = retentionDays;
    this.maxTotalBytes = maxTotalBytes;
    this.maxFileBytes = maxFileBytes;
    this.now = now;
    this.activeProcesses = new Map();

    fs.mkdirSync(this.captureDir, { recursive: true });
    this.recoverInterruptedSessions();
  }

  recoverInterruptedSessions() {
    const recovered = this.store.markInterruptedCaptureSessions(this.now().toISOString());
    for (const s of recovered) {
      this.store.logPacketAudit({
        controllerId: s.controller_id || "ctrl-primary",
        sessionId: s.session_id,
        action: "failed",
        actor: "system",
        detail: "Marked running capture session incomplete after backend restart",
        createdAt: this.now().toISOString(),
      });
    }
    return recovered.length;
  }

  getCaptureConfig(controller = null) {
    const env = loadRootEnv(this.envPath);
    const isPrimary = !controller || controller.id === "ctrl-primary";
    const ctrlHost = controller?.base_url ? extractHostFromUrl(controller.base_url) : "";
    const udmHost = (
      ctrlHost ||
      (isPrimary ? env.CAPTURE_SSH_HOST || extractHostFromUrl(env.UNIFI_LOCAL_BASE_URL || env.UNIFI_HOST) : "")
    ).trim();
    const udmPort = Number(env.CAPTURE_SSH_PORT || 22);
    const udmUser = isPrimary ? (env.CAPTURE_SSH_USER || "").trim() : "";
    const udmKeyPath = isPrimary ? (env.CAPTURE_SSH_KEY_PATH || "").trim() : "";
    const udmPass = isPrimary ? (env.CAPTURE_SSH_PASS || env.UNIFI_LOCAL_SSH_PASS || "").trim() : "";
    const udmIfaces = (env.CAPTURE_SSH_IFACES || "br0,eth8,eth9,eth4")
      .split(",")
      .map((s) => s.trim())
      .filter((s) => SAFE_IFACE_RE.test(s));

    const sensorHost = isPrimary ? (env.CAPTURE_SENSOR_HOST || "").trim() : "";
    const sensorPort = Number(env.CAPTURE_SENSOR_PORT || 22);
    const sensorUser = isPrimary ? (env.CAPTURE_SENSOR_USER || "").trim() : "";
    const sensorKeyPath = isPrimary ? (env.CAPTURE_SENSOR_KEY_PATH || "").trim() : "";
    const sensorPass = isPrimary ? (env.CAPTURE_SENSOR_PASS || "").trim() : "";
    const sensorIfaces = (env.CAPTURE_SENSOR_IFACES || "eth0,eth1")
      .split(",")
      .map((s) => s.trim())
      .filter((s) => SAFE_IFACE_RE.test(s));

    return {
      controllerId: controller?.id || "ctrl-primary",
      isPrimary,
      udm: {
        sourceId: "udm_ssh_tcpdump",
        host: udmHost,
        port: udmPort,
        user: udmUser,
        keyPath: udmKeyPath,
        auth: resolveSshAuth({ user: udmUser, keyPath: udmKeyPath, password: udmPass }),
        interfaces: udmIfaces,
      },
      sensor: {
        sourceId: "remote_sensor_ssh",
        host: sensorHost,
        port: sensorPort,
        user: sensorUser,
        keyPath: sensorKeyPath,
        auth: resolveSshAuth({ user: sensorUser, keyPath: sensorKeyPath, password: sensorPass }),
        interfaces: sensorIfaces,
      },
    };
  }

  async probeCapabilities({ controllerId = "ctrl-primary", controller = null } = {}) {
    const resolvedController =
      controller ||
      (this.store?.registry?.getDevice ? this.store.registry.getDevice(controllerId) : null);
    const cfg = this.getCaptureConfig(resolvedController || { id: controllerId });
    const probedAt = this.now().toISOString();

    const [udmTcp, sensorTcp] = await Promise.all([
      cfg.udm.host ? this.tcpProbe(cfg.udm.host, cfg.udm.port, 1800) : Promise.resolve({ reachable: false, reason: "No UDM host configured" }),
      cfg.sensor.host ? this.tcpProbe(cfg.sensor.host, cfg.sensor.port, 1800) : Promise.resolve({ reachable: false, reason: "CAPTURE_SENSOR_HOST not configured" }),
    ]);

    const udmAuth = cfg.udm.auth;
    const udmHasCreds = udmAuth.configured;
    let udmStatus = "available";
    let udmReason = null;
    if (!udmTcp.reachable) {
      udmStatus = "unavailable";
      const credNote = !udmHasCreds
        ? udmAuth.invalidKeyPath
          ? " Note: CAPTURE_SSH_KEY_PATH does not point to an existing key file; for password auth set CAPTURE_SSH_PASS in .env."
          : " Also configure CAPTURE_SSH_USER and CAPTURE_SSH_KEY_PATH or CAPTURE_SSH_PASS in .env."
        : "";
      udmReason = `Gateway SSH is disabled or unreachable on ${cfg.udm.host || "UDM"}:${cfg.udm.port} (${udmTcp.reason}). Official UniFi Integration API and Network v2 API do not expose raw packet capture.${credNote}`;
    } else if (!udmHasCreds) {
      udmStatus = "unavailable";
      udmReason = udmAuth.invalidKeyPath
        ? "SSH port is reachable, but CAPTURE_SSH_KEY_PATH does not point to an existing key file (for password auth, set CAPTURE_SSH_PASS in .env instead)."
        : "SSH port is reachable, but CAPTURE_SSH_USER and CAPTURE_SSH_KEY_PATH (or CAPTURE_SSH_PASS) are not configured in .env.";
    }

    const sensorAuth = cfg.sensor.auth;
    const sensorHasCreds = sensorAuth.configured;
    let sensorStatus = "available";
    let sensorReason = null;
    if (!cfg.sensor.host) {
      sensorStatus = "unavailable";
      sensorReason = "Dedicated SPAN/TAP capture sensor not configured (set CAPTURE_SENSOR_HOST, CAPTURE_SENSOR_USER, CAPTURE_SENSOR_KEY_PATH or CAPTURE_SENSOR_PASS).";
    } else if (!sensorTcp.reachable) {
      sensorStatus = "unavailable";
      sensorReason = `Capture sensor SSH unreachable on ${cfg.sensor.host}:${cfg.sensor.port} (${sensorTcp.reason}).`;
    } else if (!sensorHasCreds) {
      sensorStatus = "unavailable";
      sensorReason = sensorAuth.invalidKeyPath
        ? "Capture sensor SSH reachable, but CAPTURE_SENSOR_KEY_PATH does not point to an existing key file (set CAPTURE_SENSOR_PASS for password auth)."
        : "Capture sensor SSH reachable, but CAPTURE_SENSOR_USER / CAPTURE_SENSOR_KEY_PATH (or CAPTURE_SENSOR_PASS) not configured.";
    }

    const sources = [
      {
        source_id: "udm_ssh_tcpdump",
        name: "UDM Pro Max SSH tcpdump",
        source_type: "ssh_tcpdump",
        host: cfg.udm.host || null,
        status: udmStatus,
        reason: udmReason,
        interfaces: cfg.udm.interfaces,
        supports_live_capture: udmStatus === "available",
        supports_pcap_upload: false,
        formats: ["pcap"],
        filters_supported: ["src_ip", "dst_ip", "src_port", "dst_port", "protocol", "subnet", "bpf"],
        capabilities: {
          ssh_port_open: udmTcp.reachable,
          key_configured: udmAuth.mode === "key",
          password_configured: udmAuth.mode === "password",
          auth_configured: udmHasCreds,
          auth_mode: udmAuth.mode || "none",
          full_packet_capable: true,
        },
        last_probed_utc: probedAt,
      },
      {
        source_id: "remote_sensor_ssh",
        name: "Dedicated SPAN/TAP Sensor (SSH tcpdump)",
        source_type: "ssh_tcpdump",
        host: cfg.sensor.host || null,
        status: sensorStatus,
        reason: sensorReason,
        interfaces: cfg.sensor.interfaces,
        supports_live_capture: sensorStatus === "available",
        supports_pcap_upload: false,
        formats: ["pcap"],
        filters_supported: ["src_ip", "dst_ip", "src_port", "dst_port", "protocol", "subnet", "bpf"],
        capabilities: {
          ssh_port_open: sensorTcp.reachable,
          key_configured: sensorAuth.mode === "key",
          password_configured: sensorAuth.mode === "password",
          auth_configured: sensorHasCreds,
          auth_mode: sensorAuth.mode || "none",
          full_packet_capable: true,
        },
        last_probed_utc: probedAt,
      },
      {
        source_id: "pcap_import",
        name: "Controlled PCAP/PCAPNG File Analyzer",
        source_type: "file_ingest",
        host: "backend-local",
        status: "available",
        reason: "Accepts authorized .pcap/.pcapng files (Wireshark, tcpdump, UDM diagnostic bundle) into isolated backend storage for protocol decoding.",
        interfaces: ["pcap-upload"],
        supports_live_capture: false,
        supports_pcap_upload: true,
        formats: ["pcap", "pcapng"],
        filters_supported: ["src_ip", "dst_ip", "src_port", "dst_port", "protocol", "subnet"],
        capabilities: {
          parser: "node-native-pcap-pcapng",
          max_file_bytes: this.maxFileBytes,
          max_total_bytes: this.maxTotalBytes,
          retention_days: this.retentionDays,
        },
        last_probed_utc: probedAt,
      },
    ];

    for (const s of sources) {
      this.store.upsertCaptureSource({ ...s, controller_id: cfg.controllerId });
    }

    return {
      controller_id: cfg.controllerId,
      probed_at_utc: probedAt,
      decoder: "node-native-pcap-pcapng",
      tshark_installed: false,
      retention_policy: {
        retention_days: this.retentionDays,
        max_total_bytes: this.maxTotalBytes,
        max_file_bytes: this.maxFileBytes,
      },
      sources,
    };
  }

  resolveSafeFilePath(relativeName) {
    if (!relativeName || !SAFE_FILENAME_RE.test(relativeName)) {
      const err = new Error("Invalid capture file reference");
      err.statusCode = 400;
      throw err;
    }
    const resolved = path.resolve(this.captureDir, relativeName);
    if (!resolved.startsWith(this.captureDir + path.sep) && resolved !== this.captureDir) {
      const err = new Error("Forbidden path traversal attempt");
      err.statusCode = 403;
      throw err;
    }
    return resolved;
  }

  createSession({
    controllerId = "ctrl-primary",
    siteId = "default",
    sourceId = "udm_ssh_tcpdump",
    interfaceName = "br0",
    filterInput = {},
    snaplen = 128,
    durationLimitSec = 60,
    maxPackets = 5000,
    maxBytes = 25 * 1024 * 1024,
    actor = "administrator",
  }) {
    const validSourceIds = new Set(["udm_ssh_tcpdump", "remote_sensor_ssh", "pcap_import"]);
    if (!validSourceIds.has(sourceId)) {
      const err = new Error(`Unknown capture source '${sourceId}'`);
      err.statusCode = 400;
      throw err;
    }
    const safeIface = sourceId === "pcap_import" ? "pcap-upload" : validateInterfaceName(interfaceName);
    const safeFilter = validateCaptureFilter(filterInput);
    const safeSnaplen = Math.min(Math.max(64, Number(snaplen || 128)), 65535);
    const safeDuration = Math.min(Math.max(5, Number(durationLimitSec || 60)), 1800);
    const safeMaxPackets = Math.min(Math.max(10, Number(maxPackets || 5000)), 100000);
    const safeMaxBytes = Math.min(Math.max(65536, Number(maxBytes || 25 * 1024 * 1024)), this.maxFileBytes);

    const sessionId = `cap-${crypto.randomUUID().slice(0, 12)}`;
    const nowIso = this.now().toISOString();

    const session = {
      controller_id: controllerId,
      session_id: sessionId,
      site_id: siteId,
      source_id: sourceId,
      interface_name: safeIface,
      capture_filter: safeFilter || null,
      snaplen: safeSnaplen,
      duration_limit_sec: safeDuration,
      max_packets: safeMaxPackets,
      max_bytes: safeMaxBytes,
      status: "created",
      started_at_utc: null,
      stopped_at_utc: null,
      packets_captured: null,
      bytes_captured: null,
      dropped_packets: null,
      file_id: null,
      error_message: null,
      created_by: actor,
      created_at_utc: nowIso,
      updated_at_utc: nowIso,
    };

    this.store.insertCaptureSession(session);
    this.store.logPacketAudit({
      controllerId,
      sessionId,
      action: "created",
      actor,
      detail: `Created ${sourceId} session on ${safeIface}${safeFilter ? ` [filter: ${safeFilter}]` : ""}`,
      createdAt: nowIso,
    });
    return this.store.queryCaptureSession(sessionId, controllerId);
  }

  async startSession(sessionId, { actor = "administrator", controllerId = null } = {}) {
    const session = this.store.queryCaptureSession(sessionId, controllerId);
    if (!session) {
      const err = new Error(`Capture session ${sessionId} not found`);
      err.statusCode = 404;
      throw err;
    }
    const effectiveControllerId = session.controller_id || controllerId || "ctrl-primary";
    if (session.status === "running") {
      const err = new Error(`Capture session ${sessionId} is already running`);
      err.statusCode = 409;
      throw err;
    }
    if (session.source_id === "pcap_import") {
      const err = new Error("File import sessions cannot be live-started; upload a PCAP/PCAPNG file instead.");
      err.statusCode = 400;
      throw err;
    }

    const activeOnSame = this.store.findRunningSession(
      session.source_id,
      session.interface_name,
      effectiveControllerId
    );
    if (activeOnSame && activeOnSame.session_id !== sessionId) {
      const err = new Error(
        `Conflicting capture session ${activeOnSame.session_id} is already running on ${session.source_id}/${session.interface_name}`
      );
      err.statusCode = 409;
      throw err;
    }

    const caps = await this.probeCapabilities({ controllerId: effectiveControllerId });
    const srcCap = caps.sources.find((s) => s.source_id === session.source_id);
    if (!srcCap || srcCap.status !== "available") {
      const reason = srcCap?.reason || `Capture source ${session.source_id} unavailable`;
      const nowIso = this.now().toISOString();
      this.store.updateCaptureSession(sessionId, {
        status: "failed",
        error_message: reason,
        updated_at_utc: nowIso,
      });
      this.store.logPacketAudit({
        controllerId: effectiveControllerId,
        sessionId,
        action: "failed",
        actor,
        detail: reason,
        createdAt: nowIso,
      });
      const err = new Error(reason);
      err.statusCode = 503;
      throw err;
    }

    const resolvedController = this.store?.registry?.getDevice
      ? this.store.registry.getDevice(effectiveControllerId)
      : null;
    const cfg = this.getCaptureConfig(resolvedController || { id: effectiveControllerId });
    const target = session.source_id === "remote_sensor_ssh" ? cfg.sensor : cfg.udm;

    const fileId = `file-${crypto.randomUUID().slice(0, 12)}`;
    const relativeName = `${sessionId}.pcap`;
    const fullPath = this.resolveSafeFilePath(relativeName);
    const startIso = this.now().toISOString();

    const remoteCmdParts = [
      "tcpdump",
      "-i",
      session.interface_name,
      "-s",
      String(session.snaplen || 128),
      "-c",
      String(session.max_packets || 5000),
      "-U",
      "-w",
      "-",
    ];
    if (session.capture_filter) {
      remoteCmdParts.push(session.capture_filter);
    }

    const sshArgs = [
      "-o",
      "ConnectTimeout=5",
      "-o",
      "StrictHostKeyChecking=accept-new",
    ];
    let spawnEnv = process.env;
    let askPassScriptPath = null;
    if (target.auth.mode === "key") {
      sshArgs.push("-o", "BatchMode=yes", "-i", target.auth.keyPath);
    } else {
      askPassScriptPath = createAskPassScript();
      sshArgs.push("-o", "PubkeyAuthentication=no", "-o", "NumberOfPasswordPrompts=1");
      spawnEnv = {
        ...process.env,
        DISPLAY: process.env.DISPLAY || "dummy:0",
        SSH_ASKPASS: askPassScriptPath,
        SSH_ASKPASS_REQUIRE: "force",
        UNIFI_SSH_ASKPASS_SECRET: target.auth.password,
      };
    }
    sshArgs.push("-p", String(target.port), `${target.user}@${target.host}`, ...remoteCmdParts);

    const outStream = fs.createWriteStream(fullPath);
    let totalBytes = 0;
    let stopRequested = false;
    let timedOut = false;
    let byteLimitHit = false;
    let stderrBuf = "";

    const child = this.spawnProcess("ssh", sshArgs, { shell: false, env: spawnEnv });

    const timeoutHandle = setTimeout(() => {
      timedOut = true;
      stopRequested = true;
      try {
        child.kill("SIGTERM");
      } catch {
        // ignore
      }
    }, (session.duration_limit_sec || 60) * 1000);

    this.activeProcesses.set(sessionId, {
      child,
      outStream,
      timeoutHandle,
      markStop: () => {
        stopRequested = true;
      },
    });

    this.store.insertCaptureFile({
      controller_id: effectiveControllerId,
      file_id: fileId,
      session_id: sessionId,
      relative_name: relativeName,
      format: "pcap",
      size_bytes: 0,
      sha256: null,
      created_at_utc: startIso,
    });

    this.store.updateCaptureSession(sessionId, {
      status: "running",
      started_at_utc: startIso,
      file_id: fileId,
      bytes_captured: 0,
      packets_captured: null,
      error_message: null,
      updated_at_utc: startIso,
    });

    this.store.logPacketAudit({
      controllerId: effectiveControllerId,
      sessionId,
      action: "started",
      actor,
      detail: `Started live capture on ${session.source_id}/${session.interface_name}`,
      createdAt: startIso,
    });

    child.stdout?.on("data", (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > (session.max_bytes || this.maxFileBytes)) {
        byteLimitHit = true;
        stopRequested = true;
        try {
          child.kill("SIGTERM");
        } catch {
          // ignore
        }
        return;
      }
      outStream.write(chunk);
    });

    child.stderr?.on("data", (chunk) => {
      if (stderrBuf.length < 2048) {
        stderrBuf += chunk.toString("utf8");
      }
    });

    const finalize = (code, procErr) => {
      clearTimeout(timeoutHandle);
      this.activeProcesses.delete(sessionId);
      if (askPassScriptPath) {
        try {
          fs.rmSync(askPassScriptPath, { force: true });
        } catch {
          // ignore
        }
        askPassScriptPath = null;
      }
      outStream.end(() => {
        const endIso = this.now().toISOString();
        const fileExists = fs.existsSync(fullPath);
        const fileSize = fileExists ? fs.statSync(fullPath).size : 0;
        let finalStatus = "completed";
        let errMsg = null;

        if (procErr || (code !== 0 && !stopRequested)) {
          finalStatus = fileSize > 24 ? "incomplete" : "failed";
          errMsg = procErr?.message || stderrBuf.trim() || `Capture exited with status ${code}`;
        } else if (stopRequested) {
          finalStatus = byteLimitHit ? "stopped" : timedOut ? "completed" : "stopped";
          if (byteLimitHit) errMsg = `Stopped at max_bytes limit (${session.max_bytes} bytes)`;
        }

        const sha256 =
          fileExists && fileSize > 0
            ? crypto.createHash("sha256").update(fs.readFileSync(fullPath)).digest("hex")
            : null;

        this.store.updateCaptureFileSize(fileId, fileSize, sha256);
        this.store.updateCaptureSession(sessionId, {
          status: finalStatus,
          stopped_at_utc: endIso,
          bytes_captured: fileSize,
          error_message: errMsg,
          updated_at_utc: endIso,
        });

        if (fileSize >= 24) {
          this.indexCaptureFile(sessionId, fullPath, effectiveControllerId);
        }
        this.enforceRetentionAndQuota();
      });
    };

    child.on("error", (err) => finalize(1, err));
    child.on("close", (code) => finalize(code, null));

    return this.store.queryCaptureSession(sessionId, effectiveControllerId);
  }

  async stopSession(sessionId, { actor = "administrator", controllerId = null } = {}) {
    const session = this.store.queryCaptureSession(sessionId, controllerId);
    if (!session) {
      const err = new Error(`Capture session ${sessionId} not found`);
      err.statusCode = 404;
      throw err;
    }
    const effectiveControllerId = session.controller_id || controllerId || "ctrl-primary";

    const active = this.activeProcesses.get(sessionId);
    const nowIso = this.now().toISOString();
    if (!active) {
      if (session.status === "running") {
        this.store.updateCaptureSession(sessionId, {
          status: "incomplete",
          stopped_at_utc: nowIso,
          error_message: "Active capture process handle was missing; marked incomplete",
          updated_at_utc: nowIso,
        });
      }
      return this.store.queryCaptureSession(sessionId, effectiveControllerId);
    }

    active.markStop();
    this.store.updateCaptureSession(sessionId, {
      status: "stopping",
      updated_at_utc: nowIso,
    });
    this.store.logPacketAudit({
      controllerId: effectiveControllerId,
      sessionId,
      action: "stopped",
      actor,
      detail: `Stop requested by ${actor}`,
      createdAt: nowIso,
    });

    try {
      active.child.kill("SIGTERM");
    } catch {
      // ignore if already exited
    }

    return this.store.queryCaptureSession(sessionId, effectiveControllerId);
  }

  importCaptureBuffer({
    controllerId = "ctrl-primary",
    buffer,
    originalFilename = "upload.pcap",
    siteId = "default",
    sourceId = "pcap_import",
    interfaceName = "pcap-upload",
    actor = "administrator",
  }) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 24) {
      const err = new Error("Uploaded capture is empty or smaller than 24-byte header");
      err.statusCode = 400;
      throw err;
    }
    if (buffer.length > this.maxFileBytes) {
      const err = new Error(`Capture file exceeds maximum limit (${this.maxFileBytes} bytes)`);
      err.statusCode = 413;
      throw err;
    }

    const ext = originalFilename.toLowerCase().endsWith(".pcapng") ? "pcapng" : "pcap";
    const sessionId = `cap-${crypto.randomUUID().slice(0, 12)}`;
    const fileId = `file-${crypto.randomUUID().slice(0, 12)}`;
    const relativeName = `${sessionId}.${ext}`;
    const fullPath = this.resolveSafeFilePath(relativeName);
    const nowIso = this.now().toISOString();

    fs.writeFileSync(fullPath, buffer);
    const sha256 = crypto.createHash("sha256").update(buffer).digest("hex");

    this.store.insertCaptureSession({
      controller_id: controllerId,
      session_id: sessionId,
      site_id: siteId,
      source_id: sourceId,
      interface_name: interfaceName,
      capture_filter: null,
      snaplen: null,
      duration_limit_sec: null,
      max_packets: null,
      max_bytes: this.maxFileBytes,
      status: "completed",
      started_at_utc: nowIso,
      stopped_at_utc: nowIso,
      packets_captured: null,
      bytes_captured: buffer.length,
      dropped_packets: null,
      file_id: fileId,
      error_message: null,
      created_by: actor,
      created_at_utc: nowIso,
      updated_at_utc: nowIso,
    });

    this.store.insertCaptureFile({
      controller_id: controllerId,
      file_id: fileId,
      session_id: sessionId,
      relative_name: relativeName,
      format: ext,
      size_bytes: buffer.length,
      sha256,
      created_at_utc: nowIso,
    });

    this.store.logPacketAudit({
      controllerId,
      sessionId,
      action: "imported",
      actor,
      detail: `Imported ${ext.toUpperCase()} (${buffer.length} bytes)`,
      createdAt: nowIso,
    });

    this.indexCaptureFile(sessionId, fullPath, controllerId);
    this.enforceRetentionAndQuota();
    return this.store.queryCaptureSession(sessionId, controllerId);
  }

  indexCaptureFile(sessionId, filePath, controllerId = "ctrl-primary") {
    const startIso = this.now().toISOString();
    const runId = this.store.startPacketProcessingRun(sessionId, startIso, controllerId);
    try {
      const parsed = parsePcapFile(filePath);
      const count = this.store.replaceSessionPackets(sessionId, parsed.packets, controllerId);
      const timestamps = parsed.packets.map((p) => p.timestamp_utc).sort();
      const firstTs = timestamps[0] ?? null;
      const lastTs = timestamps.at(-1) ?? null;
      const finIso = this.now().toISOString();

      this.store.finishPacketProcessingRun(runId, {
        finishedAt: finIso,
        status: "ok",
        packetsIndexed: count,
      });
      this.store.updateCaptureSession(sessionId, {
        packets_captured: count,
        started_at_utc: firstTs,
        stopped_at_utc: lastTs,
        updated_at_utc: finIso,
      });
      this.store.insertCaptureStat({
        controllerId,
        sessionId,
        recordedAt: finIso,
        packetsCaptured: count,
        bytesCaptured: fs.statSync(filePath).size,
        droppedPackets: null,
        parseStatus: "ok",
      });
      return { ok: true, packetsIndexed: count };
    } catch (err) {
      const finIso = this.now().toISOString();
      this.store.finishPacketProcessingRun(runId, {
        finishedAt: finIso,
        status: "failed",
        packetsIndexed: 0,
        errors: err.message,
      });
      this.store.insertCaptureStat({
        controllerId,
        sessionId,
        recordedAt: finIso,
        packetsCaptured: null,
        bytesCaptured: fs.existsSync(filePath) ? fs.statSync(filePath).size : null,
        droppedPackets: null,
        parseStatus: `failed: ${err.message}`,
      });
      return { ok: false, error: err.message };
    }
  }

  getPacketDetailWithPayload(sessionId, packetId, { includePayload = false, actor = "investigator", controllerId = null } = {}) {
    const pkt = this.store.queryPacketDetail(sessionId, packetId, controllerId);
    if (!pkt) return null;
    const effectiveControllerId = pkt.controller_id || controllerId || "ctrl-primary";

    let bytesHex = null;
    let redactedReason = null;

    if (!includePayload) {
      redactedReason = "Payload bytes hidden: requires view_packet_payload permission.";
    } else {
      const session = this.store.queryCaptureSession(sessionId, effectiveControllerId);
      const file = session?.file_id ? this.store.queryCaptureFile(session.file_id) : null;
      if (!file || file.deleted_at_utc) {
        redactedReason = "Capture file unavailable for payload inspection.";
      } else {
        const fullPath = this.resolveSafeFilePath(file.relative_name);
        bytesHex = readPacketHexFromFile(fullPath, pkt.byte_offset, pkt.captured_len);
        if (!bytesHex) {
          redactedReason = "Unable to read packet payload slice from capture file.";
        }
      }
    }

    this.store.logPacketAudit({
      controllerId: effectiveControllerId,
      sessionId,
      action: "viewed",
      actor,
      detail: `Inspected packet #${pkt.frame_no} (payload=${includePayload && Boolean(bytesHex)})`,
      createdAt: this.now().toISOString(),
    });

    return {
      id: pkt.packet_id,
      frame_no: pkt.frame_no,
      timestamp: pkt.timestamp_utc,
      protocol: pkt.protocol,
      length: pkt.length_bytes,
      tree: pkt.layers,
      bytes_hex: bytesHex,
      payload_redacted_reason: redactedReason,
    };
  }

  deleteSession(sessionId, { actor = "administrator", controllerId = null } = {}) {
    const session = this.store.queryCaptureSession(sessionId, controllerId);
    if (!session) {
      const err = new Error(`Capture session ${sessionId} not found`);
      err.statusCode = 404;
      throw err;
    }
    const effectiveControllerId = session.controller_id || controllerId || "ctrl-primary";
    if (session.status === "running") {
      const err = new Error("Cannot delete a running capture session; stop it first.");
      err.statusCode = 409;
      throw err;
    }
    const file = session.file_id ? this.store.queryCaptureFile(session.file_id) : null;
    if (file && file.active_downloads > 0) {
      const err = new Error("Cannot delete capture while download is in progress");
      err.statusCode = 409;
      throw err;
    }

    const nowIso = this.now().toISOString();
    if (file && !file.deleted_at_utc) {
      const fullPath = this.resolveSafeFilePath(file.relative_name);
      if (fs.existsSync(fullPath)) {
        fs.unlinkSync(fullPath);
      }
      this.store.markCaptureFileDeleted(file.file_id, nowIso);
    }

    this.store.deleteCaptureSession(sessionId, effectiveControllerId);
    this.store.logPacketAudit({
      controllerId: effectiveControllerId,
      sessionId,
      action: "deleted",
      actor,
      detail: `Deleted session ${sessionId}`,
      createdAt: nowIso,
    });
    return { deleted: true, session_id: sessionId };
  }

  enforceRetentionAndQuota() {
    const cutoff = new Date(this.now().getTime() - this.retentionDays * 86400 * 1000).toISOString();
    const expired = this.store.queryDeletableSessionsBefore(cutoff);
    let deletedCount = 0;

    for (const row of expired) {
      if (this.activeProcesses.has(row.session_id)) continue;
      if (row.active_downloads > 0) continue;
      try {
        this.deleteSession(row.session_id, { actor: "retention-policy" });
        deletedCount += 1;
      } catch {
        // skip busy/locked rows safely
      }
    }

    let totalBytes = this.store.queryTotalCaptureFileBytes();
    if (totalBytes > this.maxTotalBytes) {
      const oldest = this.store.queryOldestDeletableSessions(50);
      for (const row of oldest) {
        if (totalBytes <= this.maxTotalBytes) break;
        if (this.activeProcesses.has(row.session_id) || row.active_downloads > 0) continue;
        try {
          this.deleteSession(row.session_id, { actor: "quota-policy" });
          totalBytes -= Number(row.size_bytes || 0);
          deletedCount += 1;
        } catch {
          // ignore
        }
      }
    }
    return deletedCount;
  }
}
