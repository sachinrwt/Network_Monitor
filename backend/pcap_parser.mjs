import fs from "node:fs";

const PCAP_MAGIC_US_LE = 0xa1b2c3d4;
const PCAP_MAGIC_US_BE = 0xd4c3b2a1;
const PCAP_MAGIC_NS_LE = 0xa1b23c4d;
const PCAP_MAGIC_NS_BE = 0x4d3cb2a1;
const PCAPNG_SHB_TYPE = 0x0a0d0d0a;
const PCAPNG_BOM = 0x1a2b3c4d;

const LINKTYPE_ETHERNET = 1;
const LINKTYPE_RAW_IP = 101;
const LINKTYPE_LINUX_SLL = 113;

const PROTO_NAMES = {
  1: "ICMP",
  2: "IGMP",
  6: "TCP",
  17: "UDP",
  47: "GRE",
  50: "ESP",
  58: "ICMPv6",
  89: "OSPF",
};

const DNS_TYPES = {
  1: "A",
  2: "NS",
  5: "CNAME",
  6: "SOA",
  12: "PTR",
  15: "MX",
  16: "TXT",
  28: "AAAA",
  33: "SRV",
  64: "SVCB",
  65: "HTTPS",
};

function readU16(buf, offset, le) {
  return le ? buf.readUInt16LE(offset) : buf.readUInt16BE(offset);
}

function readU32(buf, offset, le) {
  return le ? buf.readUInt32LE(offset) : buf.readUInt32BE(offset);
}

function formatMac(buf, offset) {
  if (offset + 6 > buf.length) return "unknown";
  const parts = [];
  for (let i = 0; i < 6; i += 1) {
    parts.push(buf[offset + i].toString(16).padStart(2, "0"));
  }
  return parts.join(":");
}

function formatIpv4(buf, offset) {
  if (offset + 4 > buf.length) return "unknown";
  return `${buf[offset]}.${buf[offset + 1]}.${buf[offset + 2]}.${buf[offset + 3]}`;
}

function formatIpv6(buf, offset) {
  if (offset + 16 > buf.length) return "unknown";
  const groups = [];
  for (let i = 0; i < 16; i += 2) {
    groups.push(buf.readUInt16BE(offset + i).toString(16));
  }
  return groups.join(":");
}

function parseDnsName(payload, startOffset) {
  const labels = [];
  let offset = startOffset;
  let jumped = false;
  let endOffset = startOffset;
  const visited = new Set();

  for (let guard = 0; guard < 64 && offset < payload.length; guard += 1) {
    const len = payload[offset];
    if (len === 0) {
      if (!jumped) endOffset = offset + 1;
      break;
    }
    if ((len & 0xc0) === 0xc0) {
      if (offset + 1 >= payload.length) break;
      const ptr = ((len & 0x3f) << 8) | payload[offset + 1];
      if (!jumped) endOffset = offset + 2;
      if (visited.has(ptr) || ptr >= payload.length) break;
      visited.add(ptr);
      offset = ptr;
      jumped = true;
      continue;
    }
    const labelLen = len & 0x3f;
    if (offset + 1 + labelLen > payload.length) break;
    labels.push(payload.subarray(offset + 1, offset + 1 + labelLen).toString("utf8"));
    offset += 1 + labelLen;
    if (!jumped) endOffset = offset;
  }

  return {
    name: labels.join(".") || ".",
    nextOffset: endOffset,
  };
}

function tryParseDns(appBuf, baseOffset) {
  if (appBuf.length < 12) return null;
  const txId = appBuf.readUInt16BE(0);
  const flags = appBuf.readUInt16BE(2);
  const qdCount = appBuf.readUInt16BE(4);
  const anCount = appBuf.readUInt16BE(6);
  if (qdCount === 0 || qdCount > 16) return null;

  const isResponse = (flags & 0x8000) !== 0;
  const rcode = flags & 0x0f;
  const q = parseDnsName(appBuf, 12);
  if (!q.name || q.name.length > 255) return null;

  let qtypeName = "UNKNOWN";
  let cursor = q.nextOffset + 4;
  if (q.nextOffset + 4 <= appBuf.length) {
    const qtype = appBuf.readUInt16BE(q.nextOffset);
    qtypeName = DNS_TYPES[qtype] ?? `TYPE${qtype}`;
  }

  // Extract DNS Answer A/AAAA IPs & minimum TTL when present cleanly
  const answers = [];
  let minTtl = null;
  if (isResponse && anCount > 0 && cursor < appBuf.length) {
    for (let i = 0; i < Math.min(anCount, 16) && cursor < appBuf.length; i += 1) {
      const parsedName = parseDnsName(appBuf, cursor);
      const rrStart = parsedName.nextOffset;
      if (rrStart + 10 > appBuf.length) break;
      const rtype = appBuf.readUInt16BE(rrStart);
      const ttl = appBuf.readUInt32BE(rrStart + 4);
      const rdLength = appBuf.readUInt16BE(rrStart + 8);
      const rdataOffset = rrStart + 10;
      if (rdataOffset + rdLength > appBuf.length) break;
      if (rtype === 1 && rdLength === 4) {
        answers.push(formatIpv4(appBuf, rdataOffset));
        minTtl = minTtl === null ? ttl : Math.min(minTtl, ttl);
      } else if (rtype === 28 && rdLength === 16) {
        answers.push(formatIpv6(appBuf, rdataOffset));
        minTtl = minTtl === null ? ttl : Math.min(minTtl, ttl);
      }
      cursor = rdataOffset + rdLength;
    }
  }

  const children = [
    { label: "Transaction ID", value: `0x${txId.toString(16).padStart(4, "0")}` },
    { label: "Message Type", value: isResponse ? "Response" : "Query" },
    { label: "Query Name", value: q.name },
    { label: "Query Type", value: qtypeName },
    { label: "Questions / Answers", value: `${qdCount} / ${anCount}` },
  ];
  if (isResponse) {
    children.push({ label: "Response Code", value: rcode === 0 ? "NOERROR (0)" : `RCODE ${rcode}` });
    if (answers.length > 0) {
      children.push({ label: "Answer IPs", value: answers.join(", ") });
    }
    if (minTtl !== null) {
      children.push({ label: "Min TTL", value: `${minTtl}s` });
    }
  }

  const summary = isResponse
    ? `Standard query response ${qtypeName} ${q.name} (${anCount} answers)`
    : `Standard query ${qtypeName} ${q.name}`;

  return {
    protocol: "DNS",
    info: summary,
    layer: {
      label: `Domain Name System (${isResponse ? "response" : "query"})`,
      byte_range: [baseOffset, baseOffset + appBuf.length],
      children,
    },
  };
}

function tryParseHttp(appBuf, baseOffset) {
  if (appBuf.length < 12) return null;
  const sample = appBuf.subarray(0, Math.min(appBuf.length, 512)).toString("latin1");
  const lines = sample.split("\r\n");
  const first = lines[0] ?? "";
  const isReq = /^(GET|POST|PUT|DELETE|HEAD|OPTIONS|PATCH)\s+\S+\s+HTTP\/1\.[01]$/.test(first);
  const isResp = /^HTTP\/1\.[01]\s+\d{3}/.test(first);
  if (!isReq && !isResp) return null;

  const hostHeader = lines.find((l) => l.toLowerCase().startsWith("host:"));
  const children = [{ label: "Start Line", value: first }];
  if (hostHeader) {
    children.push({ label: "Host", value: hostHeader.slice(5).trim() });
  }

  return {
    protocol: "HTTP",
    info: hostHeader ? `${first} (${hostHeader.slice(5).trim()})` : first,
    layer: {
      label: "Hypertext Transfer Protocol (plaintext metadata)",
      byte_range: [baseOffset, baseOffset + appBuf.length],
      children,
    },
  };
}

function tryParseTls(appBuf, baseOffset) {
  if (appBuf.length < 6) return null;
  const contentType = appBuf[0];
  const major = appBuf[1];
  const minor = appBuf[2];
  if (![20, 21, 22, 23].includes(contentType) || major !== 3 || minor > 4) {
    return null;
  }

  const verMap = { 0: "SSLv3", 1: "TLSv1.0", 2: "TLSv1.1", 3: "TLSv1.2", 4: "TLSv1.3" };
  const verLabel = verMap[minor] ?? `TLS 3.${minor}`;
  const children = [
    { label: "Record Content Type", value: String(contentType) },
    { label: "Record Version", value: verLabel },
  ];

  let sni = null;
  // Inspect ClientHello SNI extension when present in plaintext handshake
  if (contentType === 22 && appBuf.length > 43 && appBuf[5] === 1) {
    const recVer = appBuf.readUInt16BE(9);
    children.push({ label: "ClientHello Version", value: `0x${recVer.toString(16)}` });
    try {
      let pos = 43;
      if (pos < appBuf.length) {
        const sidLen = appBuf[pos];
        pos += 1 + sidLen;
      }
      if (pos + 2 <= appBuf.length) {
        const csLen = appBuf.readUInt16BE(pos);
        pos += 2 + csLen;
      }
      if (pos + 1 <= appBuf.length) {
        const compLen = appBuf[pos];
        pos += 1 + compLen;
      }
      if (pos + 2 <= appBuf.length) {
        const extTotal = appBuf.readUInt16BE(pos);
        pos += 2;
        const extEnd = Math.min(appBuf.length, pos + extTotal);
        while (pos + 4 <= extEnd) {
          const extType = appBuf.readUInt16BE(pos);
          const extLen = appBuf.readUInt16BE(pos + 2);
          pos += 4;
          if (extType === 0 && pos + 5 <= extEnd) {
            const nameLen = appBuf.readUInt16BE(pos + 3);
            if (pos + 5 + nameLen <= extEnd) {
              sni = appBuf.subarray(pos + 5, pos + 5 + nameLen).toString("utf8");
              children.push({ label: "Server Name Indication (SNI)", value: sni });
            }
            break;
          }
          pos += extLen;
        }
      }
    } catch {
      // Ignore malformed TLS extensions safely
    }
  }

  if (contentType === 23) {
    children.push({
      label: "Application Data",
      value: "Encrypted payload",
      encrypted: true,
    });
  }

  const info =
    contentType === 22
      ? sni
        ? `Client Hello (SNI=${sni})`
        : "TLS Handshake"
      : contentType === 23
        ? "Application Data (Encrypted)"
        : contentType === 21
          ? "TLS Alert"
          : "Change Cipher Spec";

  return {
    protocol: verLabel === "TLSv1.0" ? "TLS" : verLabel,
    encrypted: contentType === 23,
    info,
    layer: {
      label: `Transport Layer Security (${verLabel})`,
      byte_range: [baseOffset, baseOffset + appBuf.length],
      encrypted: contentType === 23,
      children,
    },
  };
}

function formatTcpFlags(flags) {
  const names = [];
  if (flags & 0x02) names.push("SYN");
  if (flags & 0x10) names.push("ACK");
  if (flags & 0x01) names.push("FIN");
  if (flags & 0x04) names.push("RST");
  if (flags & 0x08) names.push("PSH");
  if (flags & 0x20) names.push("URG");
  return names.length > 0 ? names.join(", ") : "NONE";
}

export function decodePacketFrame(frameBuf, { linkType = LINKTYPE_ETHERNET, origLen = frameBuf.length } = {}) {
  const layers = [];
  let offset = 0;
  let etherType = null;
  let vlanId = null;
  let srcIp = null;
  let dstIp = null;
  let srcPort = null;
  let dstPort = null;
  let protocol = "UNKNOWN";
  let info = `Frame (${origLen} bytes)`;
  let encrypted = false;

  layers.push({
    label: `Frame (${origLen} bytes on wire, ${frameBuf.length} bytes captured)`,
    byte_range: [0, frameBuf.length],
    children: [
      { label: "Captured Length", value: `${frameBuf.length} bytes` },
      { label: "Original Length", value: `${origLen} bytes` },
      { label: "Link Type", value: String(linkType) },
    ],
  });

  if (linkType === LINKTYPE_ETHERNET) {
    if (frameBuf.length < 14) {
      return {
        srcIp,
        dstIp,
        srcPort,
        dstPort,
        protocol: "MALFORMED",
        vlanId,
        info: "Truncated Ethernet header",
        layers,
        encrypted: false,
      };
    }
    const dstMac = formatMac(frameBuf, 0);
    const srcMac = formatMac(frameBuf, 6);
    etherType = frameBuf.readUInt16BE(12);
    offset = 14;
    layers.push({
      label: `Ethernet II, Src: ${srcMac}, Dst: ${dstMac}`,
      byte_range: [0, 14],
      children: [
        { label: "Source MAC", value: srcMac },
        { label: "Destination MAC", value: dstMac },
        { label: "EtherType", value: `0x${etherType.toString(16).padStart(4, "0")}` },
      ],
    });
    srcIp = srcMac;
    dstIp = dstMac;

    while ((etherType === 0x8100 || etherType === 0x88a8) && offset + 4 <= frameBuf.length) {
      const tci = frameBuf.readUInt16BE(offset);
      vlanId = tci & 0x0fff;
      const pcp = (tci >> 13) & 0x07;
      etherType = frameBuf.readUInt16BE(offset + 2);
      layers.push({
        label: `802.1Q Virtual LAN, ID: ${vlanId}`,
        byte_range: [offset, offset + 4],
        children: [
          { label: "VLAN ID", value: String(vlanId) },
          { label: "Priority (PCP)", value: String(pcp) },
          { label: "Encapsulated Type", value: `0x${etherType.toString(16).padStart(4, "0")}` },
        ],
      });
      offset += 4;
    }
  } else if (linkType === LINKTYPE_LINUX_SLL) {
    if (frameBuf.length < 16) {
      return {
        srcIp,
        dstIp,
        srcPort,
        dstPort,
        protocol: "MALFORMED",
        vlanId,
        info: "Truncated Linux SLL header",
        layers,
        encrypted: false,
      };
    }
    etherType = frameBuf.readUInt16BE(14);
    offset = 16;
  } else if (linkType === LINKTYPE_RAW_IP && frameBuf.length >= 1) {
    const version = frameBuf[0] >> 4;
    etherType = version === 6 ? 0x86dd : 0x0800;
    offset = 0;
  }

  if (etherType === 0x0806 && offset + 28 <= frameBuf.length) {
    const op = frameBuf.readUInt16BE(offset + 6);
    const senderIp = formatIpv4(frameBuf, offset + 14);
    const targetIp = formatIpv4(frameBuf, offset + 24);
    srcIp = senderIp;
    dstIp = targetIp;
    protocol = "ARP";
    info = op === 1 ? `Who has ${targetIp}? Tell ${senderIp}` : `${senderIp} is at ${formatMac(frameBuf, offset + 8)}`;
    layers.push({
      label: `Address Resolution Protocol (${op === 1 ? "request" : "reply"})`,
      byte_range: [offset, offset + 28],
      children: [
        { label: "Opcode", value: op === 1 ? "Request (1)" : `Reply (${op})` },
        { label: "Sender IP", value: senderIp },
        { label: "Target IP", value: targetIp },
      ],
    });
    return { srcIp, dstIp, srcPort, dstPort, protocol, vlanId, info, layers, encrypted };
  }

  let ipProto = null;
  if (etherType === 0x0800) {
    if (offset + 20 > frameBuf.length) {
      return {
        srcIp,
        dstIp,
        srcPort,
        dstPort,
        protocol: "IPv4",
        vlanId,
        info: "Truncated IPv4 header",
        layers,
        encrypted,
      };
    }
    const ihl = (frameBuf[offset] & 0x0f) * 4;
    const totalLen = frameBuf.readUInt16BE(offset + 2);
    const ttl = frameBuf[offset + 8];
    ipProto = frameBuf[offset + 9];
    srcIp = formatIpv4(frameBuf, offset + 12);
    dstIp = formatIpv4(frameBuf, offset + 16);
    const hdrLen = Math.max(20, ihl);
    layers.push({
      label: `Internet Protocol Version 4, Src: ${srcIp}, Dst: ${dstIp}`,
      byte_range: [offset, Math.min(frameBuf.length, offset + hdrLen)],
      children: [
        { label: "Version", value: "4" },
        { label: "Header Length", value: `${hdrLen} bytes` },
        { label: "Total Length", value: String(totalLen) },
        { label: "Time to Live", value: String(ttl) },
        { label: "Protocol", value: `${PROTO_NAMES[ipProto] ?? "Proto"} (${ipProto})` },
      ],
    });
    offset += hdrLen;
    protocol = PROTO_NAMES[ipProto] ?? `IP-${ipProto}`;
    info = `${protocol} ${srcIp} -> ${dstIp}`;
  } else if (etherType === 0x86dd) {
    if (offset + 40 > frameBuf.length) {
      return {
        srcIp,
        dstIp,
        srcPort,
        dstPort,
        protocol: "IPv6",
        vlanId,
        info: "Truncated IPv6 header",
        layers,
        encrypted,
      };
    }
    ipProto = frameBuf[offset + 6];
    const hopLimit = frameBuf[offset + 7];
    srcIp = formatIpv6(frameBuf, offset + 8);
    dstIp = formatIpv6(frameBuf, offset + 24);
    layers.push({
      label: `Internet Protocol Version 6, Src: ${srcIp}, Dst: ${dstIp}`,
      byte_range: [offset, offset + 40],
      children: [
        { label: "Version", value: "6" },
        { label: "Next Header", value: `${PROTO_NAMES[ipProto] ?? "Proto"} (${ipProto})` },
        { label: "Hop Limit", value: String(hopLimit) },
      ],
    });
    offset += 40;
    protocol = PROTO_NAMES[ipProto] ?? `IPv6-${ipProto}`;
    info = `${protocol} ${srcIp} -> ${dstIp}`;
  } else {
    protocol = etherType !== null ? `ETH-0x${etherType.toString(16)}` : "RAW";
    info = `${protocol} frame (${origLen} bytes)`;
    return { srcIp, dstIp, srcPort, dstPort, protocol, vlanId, info, layers, encrypted };
  }

  let appOffset = offset;
  if (ipProto === 6 && offset + 20 <= frameBuf.length) {
    srcPort = frameBuf.readUInt16BE(offset);
    dstPort = frameBuf.readUInt16BE(offset + 2);
    const seq = frameBuf.readUInt32BE(offset + 4);
    const ack = frameBuf.readUInt32BE(offset + 8);
    const dataOffset = ((frameBuf[offset + 12] >> 4) & 0x0f) * 4;
    const flags = frameBuf[offset + 13];
    const win = frameBuf.readUInt16BE(offset + 14);
    const tcpHdrLen = Math.max(20, dataOffset);
    const flagStr = formatTcpFlags(flags);
    layers.push({
      label: `Transmission Control Protocol, Src Port: ${srcPort}, Dst Port: ${dstPort}`,
      byte_range: [offset, Math.min(frameBuf.length, offset + tcpHdrLen)],
      children: [
        { label: "Source Port", value: String(srcPort) },
        { label: "Destination Port", value: String(dstPort) },
        { label: "Flags", value: `[${flagStr}]` },
        { label: "Sequence Number", value: String(seq) },
        { label: "Acknowledgment Number", value: String(ack) },
        { label: "Window", value: String(win) },
      ],
    });
    appOffset = offset + tcpHdrLen;
    protocol = "TCP";
    info = `${srcPort} -> ${dstPort} [${flagStr}] Seq=${seq} Win=${win}`;
  } else if (ipProto === 17 && offset + 8 <= frameBuf.length) {
    srcPort = frameBuf.readUInt16BE(offset);
    dstPort = frameBuf.readUInt16BE(offset + 2);
    const udpLen = frameBuf.readUInt16BE(offset + 4);
    layers.push({
      label: `User Datagram Protocol, Src Port: ${srcPort}, Dst Port: ${dstPort}`,
      byte_range: [offset, offset + 8],
      children: [
        { label: "Source Port", value: String(srcPort) },
        { label: "Destination Port", value: String(dstPort) },
        { label: "Length", value: String(udpLen) },
      ],
    });
    appOffset = offset + 8;
    protocol = "UDP";
    info = `${srcPort} -> ${dstPort} Len=${Math.max(0, udpLen - 8)}`;
  } else if ((ipProto === 1 || ipProto === 58) && offset + 4 <= frameBuf.length) {
    const icmpType = frameBuf[offset];
    const icmpCode = frameBuf[offset + 1];
    protocol = ipProto === 58 ? "ICMPv6" : "ICMP";
    info = `${protocol} type=${icmpType} code=${icmpCode}`;
    layers.push({
      label: `${protocol}, Type: ${icmpType}, Code: ${icmpCode}`,
      byte_range: [offset, Math.min(frameBuf.length, offset + 8)],
      children: [
        { label: "Type", value: String(icmpType) },
        { label: "Code", value: String(icmpCode) },
      ],
    });
    return { srcIp, dstIp, srcPort, dstPort, protocol, vlanId, info, layers, encrypted };
  }

  if (appOffset < frameBuf.length) {
    const appBuf = frameBuf.subarray(appOffset);
    if (srcPort === 53 || dstPort === 53 || srcPort === 5353 || dstPort === 5353) {
      const dns = tryParseDns(appBuf, appOffset);
      if (dns) {
        protocol = srcPort === 5353 || dstPort === 5353 ? "mDNS" : dns.protocol;
        info = dns.info;
        layers.push(dns.layer);
        return { srcIp, dstIp, srcPort, dstPort, protocol, vlanId, info, layers, encrypted };
      }
    }

    if (ipProto === 6) {
      const http = tryParseHttp(appBuf, appOffset);
      if (http) {
        protocol = http.protocol;
        info = http.info;
        layers.push(http.layer);
        return { srcIp, dstIp, srcPort, dstPort, protocol, vlanId, info, layers, encrypted };
      }

      const tls = tryParseTls(appBuf, appOffset);
      if (tls) {
        protocol = tls.protocol;
        info = tls.info;
        encrypted = Boolean(tls.encrypted);
        layers.push(tls.layer);
        return { srcIp, dstIp, srcPort, dstPort, protocol, vlanId, info, layers, encrypted };
      }
    }
  }

  return { srcIp, dstIp, srcPort, dstPort, protocol, vlanId, info, layers, encrypted };
}

function tsPartsToIso(sec, subSec, isNano = false) {
  const ms = sec * 1000 + Math.floor(subSec / (isNano ? 1_000_000 : 1_000));
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

export function parsePcapBuffer(buffer, { maxPackets = 25000 } = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 24) {
    throw new Error("Capture file is smaller than minimum PCAP/PCAPNG header (24 bytes)");
  }

  const magicLE = buffer.readUInt32LE(0);
  if (magicLE === PCAPNG_SHB_TYPE) {
    return parsePcapNgBuffer(buffer, { maxPackets });
  }

  let le = true;
  let isNano = false;
  if (magicLE === PCAP_MAGIC_US_LE) {
    le = true;
    isNano = false;
  } else if (magicLE === PCAP_MAGIC_US_BE) {
    le = false;
    isNano = false;
  } else if (magicLE === PCAP_MAGIC_NS_LE) {
    le = true;
    isNano = true;
  } else if (magicLE === PCAP_MAGIC_NS_BE) {
    le = false;
    isNano = true;
  } else {
    throw new Error(`Unsupported capture magic number: 0x${magicLE.toString(16)}`);
  }

  const snaplen = readU32(buffer, 16, le);
  const linkType = readU32(buffer, 20, le);
  const packets = [];
  let offset = 24;
  let frameNo = 0;

  while (offset + 16 <= buffer.length && frameNo < maxPackets) {
    const tsSec = readU32(buffer, offset, le);
    const tsSub = readU32(buffer, offset + 4, le);
    const inclLen = readU32(buffer, offset + 8, le);
    const origLen = readU32(buffer, offset + 12, le);
    const dataOffset = offset + 16;

    if (inclLen > 262144 || dataOffset + inclLen > buffer.length) {
      break;
    }

    frameNo += 1;
    const frameBuf = buffer.subarray(dataOffset, dataOffset + inclLen);
    const decoded = decodePacketFrame(frameBuf, { linkType, origLen });

    packets.push({
      frame_no: frameNo,
      timestamp_utc: tsPartsToIso(tsSec, tsSub, isNano),
      src_ip: decoded.srcIp,
      dst_ip: decoded.dstIp,
      src_port: decoded.srcPort,
      dst_port: decoded.dstPort,
      protocol: decoded.protocol,
      length_bytes: origLen,
      orig_length_bytes: origLen,
      truncated: inclLen < origLen || (snaplen > 0 && inclLen >= snaplen && origLen > snaplen),
      vlan_id: decoded.vlanId,
      info: decoded.info,
      layers: decoded.layers,
      byte_offset: dataOffset,
      captured_len: inclLen,
      encrypted: decoded.encrypted,
    });

    offset = dataOffset + inclLen;
  }

  return {
    format: "pcap",
    link_type: linkType,
    snaplen,
    packets,
    truncated_index: offset < buffer.length,
  };
}

function parsePcapNgBuffer(buffer, { maxPackets = 25000 } = {}) {
  let le = true;
  let offset = 0;
  let frameNo = 0;
  const interfaces = [];
  const packets = [];

  while (offset + 12 <= buffer.length && frameNo < maxPackets) {
    const blockType = buffer.readUInt32LE(offset);
    if (blockType === PCAPNG_SHB_TYPE && offset + 12 <= buffer.length) {
      const bomLE = buffer.readUInt32LE(offset + 8);
      le = bomLE === PCAPNG_BOM;
    }

    const blockLen = readU32(buffer, offset + 4, le);
    if (blockLen < 12 || offset + blockLen > buffer.length) {
      break;
    }

    if (blockType === 0x00000001 && blockLen >= 20) {
      // Interface Description Block
      const linkType = readU16(buffer, offset + 8, le);
      const snaplen = readU32(buffer, offset + 12, le);
      let tsUnitDivisor = 1_000_000;
      let optOffset = offset + 16;
      const optLimit = offset + blockLen - 4;
      while (optOffset + 4 <= optLimit) {
        const optCode = readU16(buffer, optOffset, le);
        const optLen = readU16(buffer, optOffset + 2, le);
        if (optCode === 0) break;
        if (optCode === 9 && optLen >= 1 && optOffset + 5 <= optLimit) {
          const val = buffer[optOffset + 4];
          if ((val & 0x80) === 0) {
            tsUnitDivisor = 10 ** Math.min(9, val);
          }
        }
        const padded = (optLen + 3) & ~3;
        optOffset += 4 + padded;
      }
      interfaces.push({ linkType, snaplen, tsUnitDivisor });
    } else if (blockType === 0x00000006 && blockLen >= 32) {
      // Enhanced Packet Block
      const ifaceId = readU32(buffer, offset + 8, le);
      const tsHigh = readU32(buffer, offset + 12, le);
      const tsLow = readU32(buffer, offset + 16, le);
      const capLen = readU32(buffer, offset + 20, le);
      const origLen = readU32(buffer, offset + 24, le);
      const dataOffset = offset + 28;
      if (dataOffset + capLen <= offset + blockLen - 4) {
        frameNo += 1;
        const iface = interfaces[ifaceId] ?? { linkType: LINKTYPE_ETHERNET, snaplen: 0, tsUnitDivisor: 1_000_000 };
        const tsRaw = Number((BigInt(tsHigh) << 32n) | BigInt(tsLow));
        const ms = Math.floor((tsRaw / iface.tsUnitDivisor) * 1000);
        const timestampUtc = Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : new Date().toISOString();
        const frameBuf = buffer.subarray(dataOffset, dataOffset + capLen);
        const decoded = decodePacketFrame(frameBuf, { linkType: iface.linkType, origLen });

        packets.push({
          frame_no: frameNo,
          timestamp_utc: timestampUtc,
          src_ip: decoded.srcIp,
          dst_ip: decoded.dstIp,
          src_port: decoded.srcPort,
          dst_port: decoded.dstPort,
          protocol: decoded.protocol,
          length_bytes: origLen,
          orig_length_bytes: origLen,
          truncated: capLen < origLen,
          vlan_id: decoded.vlanId,
          info: decoded.info,
          layers: decoded.layers,
          byte_offset: dataOffset,
          captured_len: capLen,
          encrypted: decoded.encrypted,
        });
      }
    } else if (blockType === 0x00000003 && blockLen >= 16) {
      // Simple Packet Block
      const origLen = readU32(buffer, offset + 8, le);
      const capLen = Math.min(origLen, blockLen - 16);
      const dataOffset = offset + 12;
      frameNo += 1;
      const iface = interfaces[0] ?? { linkType: LINKTYPE_ETHERNET };
      const frameBuf = buffer.subarray(dataOffset, dataOffset + capLen);
      const decoded = decodePacketFrame(frameBuf, { linkType: iface.linkType, origLen });
      packets.push({
        frame_no: frameNo,
        timestamp_utc: new Date().toISOString(),
        src_ip: decoded.srcIp,
        dst_ip: decoded.dstIp,
        src_port: decoded.srcPort,
        dst_port: decoded.dstPort,
        protocol: decoded.protocol,
        length_bytes: origLen,
        orig_length_bytes: origLen,
        truncated: capLen < origLen,
        vlan_id: decoded.vlanId,
        info: decoded.info,
        layers: decoded.layers,
        byte_offset: dataOffset,
        captured_len: capLen,
        encrypted: decoded.encrypted,
      });
    }

    offset += blockLen;
  }

  return {
    format: "pcapng",
    link_type: interfaces[0]?.linkType ?? LINKTYPE_ETHERNET,
    snaplen: interfaces[0]?.snaplen ?? null,
    packets,
    truncated_index: offset < buffer.length,
  };
}

export function parsePcapFile(filePath, options = {}) {
  const buf = fs.readFileSync(filePath);
  return parsePcapBuffer(buf, options);
}

export function formatHexAscii(buffer) {
  const lines = [];
  for (let i = 0; i < buffer.length; i += 16) {
    const slice = buffer.subarray(i, i + 16);
    const hex = Array.from(slice, (b) => b.toString(16).padStart(2, "0")).join(" ");
    const ascii = Array.from(slice, (b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : ".")).join("");
    lines.push(`${i.toString(16).padStart(4, "0")}  ${hex.padEnd(47, " ")}  ${ascii}`);
  }
  return lines.join("\n");
}

export function readPacketHexFromFile(filePath, byteOffset, capturedLen) {
  if (!fs.existsSync(filePath) || byteOffset < 0 || capturedLen <= 0) {
    return null;
  }
  const fd = fs.openSync(filePath, "r");
  try {
    const len = Math.min(capturedLen, 65536);
    const buf = Buffer.allocUnsafe(len);
    const bytesRead = fs.readSync(fd, buf, 0, len, byteOffset);
    return formatHexAscii(buf.subarray(0, bytesRead));
  } finally {
    fs.closeSync(fd);
  }
}
