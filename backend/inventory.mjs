import { toNumberOrNull } from "./unifi_integration.mjs";

function epochToIsoOrNull(raw) {
  const n = toNumberOrNull(raw);
  if (n === null || n <= 0) return null;
  // UniFi mixes epoch seconds and epoch ms across endpoints.
  const ms = n > 1e12 ? n : n * 1000;
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function mapLocalDeviceRole(raw) {
  const type = String(raw?.type ?? "").toLowerCase();
  const model = String(raw?.model ?? "").toUpperCase();
  if (["ugw", "udm", "uxg"].includes(type) || model.includes("UDM") || model.includes("UXG")) {
    return "gateway";
  }
  if (type === "usw" || model.includes("USW")) return "switch";
  if (type === "uap" || model.startsWith("U6") || model.startsWith("U7") || model.startsWith("UAP")) {
    return "ap";
  }
  return "unknown";
}

function parseSubnetGateway(ipSubnet) {
  if (!ipSubnet || typeof ipSubnet !== "string") {
    return { subnetCidr: null, gatewayIp: null };
  }
  const [ipPart, maskPart] = ipSubnet.split("/");
  if (!ipPart) return { subnetCidr: ipSubnet, gatewayIp: null };
  // Compute network address for IPv4 /24 etc. only as CIDR display if mask present, keeping gatewayIp exact.
  return {
    subnetCidr: maskPart ? ipSubnet : null,
    gatewayIp: ipPart,
  };
}

export function normalizeLocalDevices(rawDevices, siteId, observedAt, sysinfo = []) {
  const modelNames = new Map();
  if (Array.isArray(sysinfo)) {
    for (const info of sysinfo) {
      if (info?.ubnt_device_type && info?.name) {
        modelNames.set(String(info.ubnt_device_type), String(info.name));
      }
    }
  }

  const macToId = new Map();
  for (const d of rawDevices) {
    const mac = String(d?.mac ?? "").trim().toLowerCase();
    const id = String(d?.device_id ?? d?._id ?? mac);
    if (mac && id) macToId.set(mac, id);
  }

  const devices = [];
  const uplinks = [];
  const ports = [];
  const lldpNeighbors = [];

  for (const d of rawDevices) {
    const mac = String(d?.mac ?? "").trim().toLowerCase();
    if (!mac) continue;
    const deviceId = String(d?.device_id ?? d?._id ?? mac);
    const isOnline =
      d?.state === null || d?.state === undefined
        ? null
        : Number(d.state) === 1
          ? 1
          : Number(d.state) === 0
            ? 0
            : null;
    const model = d?.model ? String(d.model) : null;

    devices.push({
      device_id: deviceId,
      mac,
      site_id: siteId,
      model,
      model_name: d?.model_name
        ? String(d.model_name)
        : (model && modelNames.get(model)) || null,
      serial: d?.serial ? String(d.serial) : null,
      firmware: d?.version ? String(d.version) : null,
      role: mapLocalDeviceRole(d),
      name: d?.name ? String(d.name).trim() : d?.hostname ? String(d.hostname) : null,
      ip_address: d?.ip ? String(d.ip) : null,
      is_online: isOnline,
      adopt_time_utc: epochToIsoOrNull(d?.adopted_at ?? d?.provisioned_at),
      first_seen_utc: observedAt,
      last_seen_utc: epochToIsoOrNull(d?.last_seen) ?? observedAt,
      updated_at_utc: observedAt,
    });

    if (d?.uplink && typeof d.uplink === "object") {
      const upMac = d.uplink.uplink_mac ? String(d.uplink.uplink_mac).toLowerCase() : null;
      const upstreamDevice = upMac ? macToId.get(upMac) ?? upMac : null;
      uplinks.push({
        device_id: deviceId,
        upstream_device: upstreamDevice,
        upstream_port: toNumberOrNull(d.uplink.uplink_remote_port),
        uplink_type: d.uplink.type ? String(d.uplink.type).toLowerCase() : null,
        uplink_speed_mbps: toNumberOrNull(d.uplink.speed),
        depth: toNumberOrNull(d.uplink.uplink_depth),
        updated_at_utc: observedAt,
      });
    }

    if (Array.isArray(d?.port_table)) {
      for (const p of d.port_table) {
        const portIdx = toNumberOrNull(p?.port_idx);
        if (portIdx === null) continue;
        const poePower = toNumberOrNull(p?.poe_power);
        ports.push({
          device_id: deviceId,
          port_idx: portIdx,
          port_name: p?.name ? String(p.name) : `Port ${portIdx}`,
          is_up: p?.up === true ? 1 : p?.up === false ? 0 : null,
          speed_mbps: toNumberOrNull(p?.speed),
          poe_enabled:
            p?.port_poe === true
              ? p?.poe_enable === false
                ? 0
                : 1
              : p?.port_poe === false
                ? 0
                : null,
          poe_state: p?.poe_mode
            ? String(p.poe_mode)
            : p?.port_poe === true && p?.poe_good === false
              ? "fault"
              : null,
          poe_power_w: poePower,
          vlan_id: toNumberOrNull(p?.native_networkconf_id ? null : p?.vlan),
          updated_at_utc: observedAt,
        });
      }
    }

    if (Array.isArray(d?.lldp_table)) {
      for (const l of d.lldp_table) {
        const nMac = String(l?.chassis_id ?? "").trim().toLowerCase();
        if (!nMac) continue;
        lldpNeighbors.push({
          device_id: deviceId,
          local_port: toNumberOrNull(l?.local_port_idx) ?? -1,
          neighbor_mac: nMac,
          neighbor_name: l?.system_name ? String(l.system_name) : null,
          neighbor_model: l?.port_desc ? String(l.port_desc) : null,
          neighbor_ip: l?.mgmt_addr ? String(l.mgmt_addr) : null,
          updated_at_utc: observedAt,
        });
      }
    }
  }

  return { devices, uplinks, ports, lldpNeighbors };
}

export function normalizeLocalNetworks(rawNetworks, siteId, observedAt) {
  return rawNetworks.map((n) => {
    const { subnetCidr, gatewayIp } = parseSubnetGateway(n?.ip_subnet);
    const vlanExplicit = n?.vlan_enabled === false ? null : toNumberOrNull(n?.vlan);
    return {
      network_id: String(n?._id ?? n?.id ?? n?.name),
      site_id: siteId,
      name: n?.name ? String(n.name) : null,
      purpose: n?.purpose ? String(n.purpose) : null,
      vlan_id: vlanExplicit,
      subnet_cidr: subnetCidr,
      gateway_ip: gatewayIp,
      dhcp_enabled: n?.dhcpd_enabled === true ? 1 : n?.dhcpd_enabled === false ? 0 : null,
      dhcp_start: n?.dhcpd_start ? String(n.dhcpd_start) : null,
      dhcp_stop: n?.dhcpd_stop ? String(n.dhcpd_stop) : null,
      updated_at_utc: observedAt,
    };
  });
}

export function normalizeLocalClients(rawActiveClients, rawAllUsers, siteId, observedAt) {
  const knownByMac = new Map();
  if (Array.isArray(rawAllUsers)) {
    for (const u of rawAllUsers) {
      const mac = String(u?.mac ?? "").trim().toLowerCase();
      if (mac) knownByMac.set(mac, u);
    }
  }

  const seenMacs = new Set();
  const clients = [];

  for (const c of rawActiveClients) {
    const mac = String(c?.mac ?? "").trim().toLowerCase();
    if (!mac || seenMacs.has(mac)) continue;
    seenMacs.add(mac);

    const known = knownByMac.get(mac);
    const txKbps = toNumberOrNull(c?.tx_rate);
    const rxKbps = toNumberOrNull(c?.rx_rate);

    clients.push({
      client_id: `${mac}::${siteId}`,
      mac,
      site_id: siteId,
      hostname: c?.hostname
        ? String(c.hostname)
        : c?.name
          ? String(c.name)
          : known?.name
            ? String(known.name)
            : null,
      ap_mac: c?.ap_mac ? String(c.ap_mac).toLowerCase() : null,
      switch_mac: c?.sw_mac ? String(c.sw_mac).toLowerCase() : null,
      switch_port: toNumberOrNull(c?.sw_port),
      vlan_id: toNumberOrNull(c?.vlan),
      network_id: c?.network_id ? String(c.network_id) : null,
      is_wired: c?.is_wired === true ? 1 : c?.is_wired === false ? 0 : null,
      signal_dbm: toNumberOrNull(c?.signal),
      tx_rate_mbps: txKbps !== null ? Math.round(txKbps / 1000) : null,
      rx_rate_mbps: rxKbps !== null ? Math.round(rxKbps / 1000) : null,
      assoc_time_utc: epochToIsoOrNull(c?.assoc_time),
      first_seen_utc: epochToIsoOrNull(c?.first_seen ?? known?.first_seen) ?? observedAt,
      last_seen_utc: epochToIsoOrNull(c?.last_seen ?? known?.last_seen) ?? observedAt,
      updated_at_utc: observedAt,
    });
  }

  return clients;
}

/**
 * Derive network topology using LLDP neighbors as primary source and device_uplink_map as fallback.
 * Defensively detects and breaks cycles so tree rendering never infinitely recurses.
 */
export function buildTopologyGraph({
  devices = [],
  uplinks = [],
  lldpNeighbors = [],
  clientCountsByMac = {},
}) {
  const byId = new Map();
  const byMac = new Map();

  for (const d of devices) {
    byId.set(d.device_id, d);
    if (d.mac) byMac.set(d.mac.toLowerCase(), d);
  }

  const edges = [];
  const parentByChild = new Map();
  const rank = { gateway: 3, switch: 2, ap: 1, unknown: 0 };

  function wouldCreateCycle(childId, candidateParentId) {
    let curr = candidateParentId;
    const seen = new Set([childId]);
    while (curr) {
      if (seen.has(curr)) return true;
      seen.add(curr);
      curr = parentByChild.get(curr)?.parentId;
    }
    return false;
  }

  // 1. Primary: LLDP neighbors where neighbor_mac resolves to a strictly higher-tier managed device
  const sortedLldp = [...lldpNeighbors].sort((a, b) => {
    const nbA = byMac.get(String(a.neighbor_mac || "").toLowerCase());
    const nbB = byMac.get(String(b.neighbor_mac || "").toLowerCase());
    return (rank[nbB?.role] ?? 0) - (rank[nbA?.role] ?? 0);
  });

  for (const l of sortedLldp) {
    const neighbor = byMac.get(String(l.neighbor_mac || "").toLowerCase());
    if (!neighbor || neighbor.device_id === l.device_id) continue;

    const selfDev = byId.get(l.device_id);
    if (!selfDev) continue;
    if ((rank[neighbor.role] ?? 0) > (rank[selfDev.role] ?? 0)) {
      if (!parentByChild.has(selfDev.device_id) && !wouldCreateCycle(selfDev.device_id, neighbor.device_id)) {
        parentByChild.set(selfDev.device_id, {
          parentId: neighbor.device_id,
          source: "lldp",
          port: l.local_port >= 0 ? l.local_port : null,
          uplinkType: "wire",
          speedMbps: null,
        });
      }
    }
  }

  // 2. Fallback: device_uplink_map for any device without an LLDP parent (avoiding AP-to-AP wired loops)
  for (const u of uplinks) {
    if (!u.upstream_device || u.upstream_device === u.device_id) continue;
    const selfDev = byId.get(u.device_id);
    const parentDev = byId.get(u.upstream_device) ?? byMac.get(u.upstream_device.toLowerCase());
    if (!selfDev || !parentDev || parentDev.device_id === u.device_id) continue;

    const isWirelessUplink = u.uplink_type === "wireless" || u.uplink_type === "mesh";
    const higherTier = (rank[parentDev.role] ?? 0) > (rank[selfDev.role] ?? 0);
    if (!isWirelessUplink && !higherTier && selfDev.role === "ap" && parentDev.role === "ap") {
      continue;
    }

    if (!parentByChild.has(u.device_id)) {
      parentByChild.set(u.device_id, {
        parentId: parentDev.device_id,
        source: "uplink",
        port: u.upstream_port ?? null,
        uplinkType: u.uplink_type ?? "wire",
        speedMbps: u.uplink_speed_mbps ?? null,
      });
    }
  }

  const childrenMap = new Map();
  for (const [childId, edge] of parentByChild.entries()) {
    edges.push({
      from: edge.parentId,
      to: childId,
      source: edge.source,
      port: edge.port,
      uplink_type: edge.uplinkType,
      speed_mbps: edge.speedMbps,
    });
    const list = childrenMap.get(edge.parentId) ?? [];
    list.push({ childId, edge });
    childrenMap.set(edge.parentId, list);
  }

  const cyclesDetected = [];
  const attachedNodes = new Set();

  function buildSubtree(deviceId, edgeInfo, ancestors) {
    const dev = byId.get(deviceId);
    if (!dev) return null;
    if (ancestors.has(deviceId)) {
      cyclesDetected.push([...ancestors, deviceId]);
      return null;
    }

    attachedNodes.add(deviceId);
    const nextAncestors = new Set(ancestors);
    nextAncestors.add(deviceId);

    const children = [];
    for (const item of childrenMap.get(deviceId) ?? []) {
      const childTree = buildSubtree(item.childId, item.edge, nextAncestors);
      if (childTree) children.push(childTree);
    }

    return {
      device_id: dev.device_id,
      name: dev.name ?? dev.mac,
      model: dev.model,
      role: dev.role,
      mac: dev.mac,
      ip_address: dev.ip_address,
      is_online: dev.is_online,
      client_count: clientCountsByMac[dev.mac] ?? 0,
      edge: edgeInfo ?? null,
      children,
    };
  }

  // Roots: devices with no parent (prioritize gateways first)
  const rootDevices = devices
    .filter((d) => !parentByChild.has(d.device_id))
    .sort((a, b) => (a.role === "gateway" ? -1 : b.role === "gateway" ? 1 : 0));

  const roots = [];
  for (const r of rootDevices) {
    const tree = buildSubtree(r.device_id, null, new Set());
    if (tree) roots.push(tree);
  }

  // Any node involved in a disconnected cycle wasn't reached from a root
  const orphans = devices
    .filter((d) => !attachedNodes.has(d.device_id))
    .map((d) => ({
      device_id: d.device_id,
      name: d.name ?? d.mac,
      model: d.model,
      role: d.role,
      mac: d.mac,
      ip_address: d.ip_address,
      is_online: d.is_online,
      client_count: clientCountsByMac[d.mac] ?? 0,
      edge: null,
      children: [],
    }));

  const nodes = devices.map((d) => ({
    device_id: d.device_id,
    name: d.name ?? d.mac,
    model: d.model,
    role: d.role,
    mac: d.mac,
    ip_address: d.ip_address,
    is_online: d.is_online,
    client_count: clientCountsByMac[d.mac] ?? 0,
  }));

  return {
    nodes,
    edges,
    roots,
    orphans,
    cycles_detected: cyclesDetected,
  };
}
