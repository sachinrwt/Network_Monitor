// Shared pure, dependency-free validation module for both backend (Node ESM) and frontend (Vite/TS).

function errResult(field, code, message) {
  return { ok: false, error: { field, code, message } };
}

export function ipv4ToInt(ip) {
  const parts = String(ip || "").split(".");
  if (parts.length !== 4) return null;
  let acc = 0;
  for (const part of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    acc = (acc * 256) + n;
  }
  return acc >>> 0;
}

export function ipInCidrV4(ip, cidr) {
  const ipRes = validateIpv4(ip, { field: "ip" });
  const cidrRes = validateCidr(cidr, { field: "cidr" });
  if (!ipRes.ok || !cidrRes.ok) return false;
  const ipInt = ipv4ToInt(ipRes.value);
  const [netStr, prefixStr] = cidrRes.value.split("/");
  const netInt = ipv4ToInt(netStr);
  const prefix = Number(prefixStr);
  if (ipInt === null || netInt === null) return false;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return (ipInt & mask) === (netInt & mask);
}

export function isPrivateIpv4(ip) {
  return (
    ipInCidrV4(ip, "10.0.0.0/8") ||
    ipInCidrV4(ip, "172.16.0.0/12") ||
    ipInCidrV4(ip, "192.168.0.0/16")
  );
}

export function validateIpv4(raw, { field = "ip", hostOnly = false, allowLinkLocal = false } = {}) {
  const s = String(raw ?? "").trim();
  if (!s) return errResult(field, "ip_required", "IPv4 address is required");
  if (/\s/.test(s)) return errResult(field, "ip_invalid", "IPv4 address cannot contain spaces");
  const octets = s.split(".");
  if (octets.length !== 4) {
    return errResult(field, "ip_invalid", "Enter four decimal octets like 10.0.0.1");
  }
  const nums = [];
  for (const part of octets) {
    if (!/^(0|[1-9]\d{0,2})$/.test(part)) {
      return errResult(field, "ip_invalid", "Use decimal octets 0-255 without leading zeros");
    }
    const n = Number(part);
    if (n < 0 || n > 255) {
      return errResult(field, "ip_invalid", "Each IPv4 octet must be between 0 and 255");
    }
    nums.push(n);
  }
  const normalized = nums.join(".");
  if (hostOnly) {
    const [a, b] = nums;
    if (normalized === "0.0.0.0" || a === 0) {
      return errResult(field, "ip_unspecified", "Unspecified IPv4 address is not allowed");
    }
    if (normalized === "255.255.255.255") {
      return errResult(field, "ip_broadcast", "Broadcast address 255.255.255.255 is not allowed");
    }
    if (a === 127) {
      return errResult(field, "ip_loopback", "Loopback IPv4 address is not allowed");
    }
    if (a >= 224) {
      return errResult(field, "ip_multicast_or_reserved", "Multicast or reserved IPv4 address is not allowed");
    }
    if (a === 169 && b === 254 && !allowLinkLocal) {
      return errResult(field, "ip_link_local", "Link-local address 169.254.0.0/16 is not allowed");
    }
  }
  return { ok: true, value: normalized };
}

export function validateCidr(raw, { field = "cidr" } = {}) {
  const s = String(raw ?? "").trim();
  if (!s) return errResult(field, "cidr_required", "CIDR notation is required");
  const parts = s.split("/");
  if (parts.length !== 2) {
    return errResult(field, "cidr_invalid", "CIDR must include address and /prefix (0-32)");
  }
  const ipRes = validateIpv4(parts[0], { field });
  if (!ipRes.ok) return ipRes;
  if (!/^(0|[1-9]\d?)$/.test(parts[1])) {
    return errResult(field, "cidr_prefix_invalid", "CIDR prefix must be an integer from 0 to 32");
  }
  const prefix = Number(parts[1]);
  if (prefix < 0 || prefix > 32) {
    return errResult(field, "cidr_prefix_invalid", "CIDR prefix must be between 0 and 32");
  }
  return { ok: true, value: `${ipRes.value}/${prefix}` };
}

export function validateIpv6(raw, { field = "ipv6", allowZoneId = false } = {}) {
  const s = String(raw ?? "").trim().toLowerCase();
  if (!s) return errResult(field, "ipv6_required", "IPv6 address is required");
  if (!allowZoneId && s.includes("%")) {
    return errResult(field, "ipv6_zone_forbidden", "IPv6 zone IDs are not allowed");
  }
  const addrPart = allowZoneId ? s.split("%")[0] : s;
  if (!addrPart.includes(":")) {
    return errResult(field, "ipv6_invalid", "Invalid IPv6 address");
  }
  const doubleColons = addrPart.split("::");
  if (doubleColons.length > 2) {
    return errResult(field, "ipv6_invalid", "IPv6 address cannot have more than one '::'");
  }
  const groups = addrPart.split(":");
  if (doubleColons.length === 1 && groups.length !== 8) {
    return errResult(field, "ipv6_invalid", "Uncompressed IPv6 address must have 8 hextets");
  }
  if (doubleColons.length === 2 && groups.length > 8) {
    return errResult(field, "ipv6_invalid", "Invalid compressed IPv6 address");
  }
  for (const g of groups) {
    if (g === "" && doubleColons.length === 2) continue;
    if (!/^[0-9a-f]{1,4}$/.test(g)) {
      return errResult(field, "ipv6_invalid", "Invalid IPv6 hextet");
    }
  }
  return { ok: true, value: s };
}

export function validateHostname(raw, { field = "hostname" } = {}) {
  const s = String(raw ?? "").trim().toLowerCase();
  if (!s) return errResult(field, "hostname_required", "Hostname is required");
  if (s.length > 253) {
    return errResult(field, "hostname_too_long", "Hostname exceeds 253 characters");
  }
  if (s.includes("_")) {
    return errResult(field, "hostname_invalid", "Hostname cannot contain underscores");
  }
  const labels = s.split(".");
  for (const label of labels) {
    if (!label || label.length > 63) {
      return errResult(field, "hostname_invalid", "Each hostname label must be 1 to 63 characters");
    }
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) {
      return errResult(field, "hostname_invalid", "Hostname labels must use letters, digits, or internal hyphens");
    }
  }
  return { ok: true, value: s };
}

export function validateMac(raw, { field = "mac", deviceOnly = false } = {}) {
  const s = String(raw ?? "").trim().toLowerCase();
  if (!s) return errResult(field, "mac_required", "MAC address is required");

  let hex = "";
  if (/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(s)) {
    hex = s.replace(/:/g, "");
  } else if (/^([0-9a-f]{2}-){5}[0-9a-f]{2}$/.test(s)) {
    hex = s.replace(/-/g, "");
  } else if (/^([0-9a-f]{4}\.){2}[0-9a-f]{4}$/.test(s)) {
    hex = s.replace(/\./g, "");
  } else if (/^[0-9a-f]{12}$/.test(s)) {
    hex = s;
  } else {
    return errResult(field, "mac_invalid", "Enter a MAC like aa:bb:cc:dd:ee:ff");
  }

  const normalized = hex.match(/.{2}/g).join(":");
  if (deviceOnly) {
    if (normalized === "00:00:00:00:00:00") {
      return errResult(field, "mac_zero", "All-zero MAC address is not valid for a device");
    }
    if (normalized === "ff:ff:ff:ff:ff:ff") {
      return errResult(field, "mac_broadcast", "Broadcast MAC address is not valid for a device");
    }
    const firstOctet = parseInt(hex.slice(0, 2), 16);
    if ((firstOctet & 1) === 1) {
      return errResult(field, "mac_multicast", "Multicast MAC address is not valid for a device");
    }
  }
  return { ok: true, value: normalized };
}

export function validateVlanId(raw, { field = "vlan_id" } = {}) {
  const s = String(raw ?? "").trim();
  if (!/^\d+$/.test(s)) {
    return errResult(field, "vlan_invalid", "VLAN ID must be an integer between 1 and 4094");
  }
  const n = Number(s);
  if (!Number.isInteger(n) || n < 1 || n > 4094) {
    return errResult(field, "vlan_out_of_range", "VLAN ID must be between 1 and 4094");
  }
  const warnings = n >= 1002 && n <= 1005 ? ["VLANs 1002-1005 are legacy reserved ranges"] : [];
  return { ok: true, value: n, warnings };
}

export function validatePort(raw, { field = "port" } = {}) {
  const s = String(raw ?? "").trim();
  if (!/^\d+$/.test(s)) {
    return errResult(field, "port_invalid", "Port must be an integer between 1 and 65535");
  }
  const n = Number(s);
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    return errResult(field, "port_out_of_range", "Port must be between 1 and 65535");
  }
  return { ok: true, value: n };
}

export function validateSwitchPort(raw, validPorts, { field = "port_idx" } = {}) {
  const portRes = validatePort(raw, { field });
  if (!portRes.ok) return portRes;
  if (Array.isArray(validPorts) && validPorts.length > 0 && !validPorts.includes(portRes.value)) {
    return errResult(field, "switch_port_missing", `Port ${portRes.value} does not exist on the selected switch`);
  }
  return portRes;
}

export function validateControllerUrl(raw, { field = "base_url", allowPublic = false } = {}) {
  const s = String(raw ?? "").trim();
  if (!s) return errResult(field, "url_required", "Controller URL is required");
  let parsed;
  try {
    parsed = new URL(s);
  } catch {
    return errResult(field, "url_invalid", "Enter a valid https:// controller URL");
  }
  if (parsed.protocol !== "https:") {
    return errResult(field, "url_scheme_invalid", "Only https:// controller URLs are permitted");
  }
  if (parsed.username || parsed.password) {
    return errResult(field, "url_credentials_forbidden", "Embedded credentials in URLs are not allowed");
  }
  if ((parsed.pathname && parsed.pathname !== "/") || parsed.search || parsed.hash) {
    return errResult(field, "url_path_forbidden", "Controller URL must not include a path or query string");
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  const ipv4Check = validateIpv4(host, { field });
  if (ipv4Check.ok) {
    const hostCheck = validateIpv4(host, { field, hostOnly: true });
    if (!hostCheck.ok) return hostCheck;
    if (!allowPublic && !isPrivateIpv4(ipv4Check.value)) {
      return errResult(field, "url_public_forbidden", "Controller address must be a private RFC 1918 IP unless public hosts are enabled");
    }
  } else {
    const hostCheck = validateHostname(host, { field });
    if (!hostCheck.ok) return hostCheck;
    if (hostCheck.value === "localhost" || hostCheck.value.endsWith(".localhost")) {
      return errResult(field, "url_loopback_forbidden", "Loopback controller hosts are not permitted");
    }
  }
  if (parsed.port) {
    const portRes = validatePort(parsed.port, { field });
    if (!portRes.ok) return portRes;
  }
  const origin = `https://${parsed.hostname}${parsed.port ? `:${parsed.port}` : ""}`;
  return { ok: true, value: origin };
}

export function validateLabel(raw, { field = "label", maxLen = 64 } = {}) {
  const s = String(raw ?? "").normalize("NFC");
  if (!s) return errResult(field, "label_required", "Name or label is required");
  if (s !== s.trim()) {
    return errResult(field, "label_whitespace", "Leading or trailing whitespace is not allowed");
  }
  if (s.length > maxLen) {
    return errResult(field, "label_too_long", `Must be at most ${maxLen} characters`);
  }
  for (let i = 0; i < s.length; i += 1) {
    const code = s.charCodeAt(i);
    if (code < 32 || code === 127) {
      return errResult(field, "label_control_chars", "Control characters are not allowed");
    }
  }
  return { ok: true, value: s };
}

export function validateUsername(raw, { field = "username" } = {}) {
  const s = String(raw ?? "").trim();
  if (!/^[a-zA-Z0-9._-]{3,64}$/.test(s)) {
    return errResult(
      field,
      "username_invalid",
      "Username must be 3-64 characters using letters, digits, '.', '-', or '_'"
    );
  }
  return { ok: true, value: s };
}

export function validateSubnetMembership(ipRaw, cidrRaw, { field = "ip" } = {}) {
  const ipRes = validateIpv4(ipRaw, { field, hostOnly: true });
  if (!ipRes.ok) return ipRes;
  const cidrRes = validateCidr(cidrRaw, { field: "subnet" });
  if (!cidrRes.ok) return cidrRes;
  if (!ipInCidrV4(ipRes.value, cidrRes.value)) {
    return errResult(field, "ip_outside_subnet", `${ipRes.value} is not inside ${cidrRes.value}`);
  }
  const [netStr, prefixStr] = cidrRes.value.split("/");
  const prefix = Number(prefixStr);
  if (prefix <= 30) {
    const ipInt = ipv4ToInt(ipRes.value);
    const netInt = ipv4ToInt(netStr);
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
    const netAddr = (netInt & mask) >>> 0;
    const bcastAddr = (netAddr | (~mask >>> 0)) >>> 0;
    if (ipInt === netAddr) {
      return errResult(field, "ip_network_address", `${ipRes.value} is the network address of ${cidrRes.value}`);
    }
    if (ipInt === bcastAddr) {
      return errResult(field, "ip_broadcast_address", `${ipRes.value} is the broadcast address of ${cidrRes.value}`);
    }
  }
  return { ok: true, value: ipRes.value };
}
