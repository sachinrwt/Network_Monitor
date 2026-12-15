import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronDown,
  ChevronRight,
  Download,
  Lock,
  Play,
  Plus,
  Search,
  Square,
  Trash2,
  Upload,
} from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { PageHeader } from "@/components/layout/AppShell";
import { StatusBadge } from "@/components/status/StatusBadges";
import { useGlobalFilters } from "@/hooks/useGlobalFilters";
import { apiClient } from "@/lib/api-client";
import { useAuth } from "@/lib/auth";
import { formatBytes, formatTimestamp } from "@/lib/formatters";
import type { CaptureSessionRow, PacketSummary } from "@/types/packet";

const PAGE_SIZE = 50;

export function PacketAnalyzerPage() {
  const { siteId, useUtc, managedDeviceId } = useGlobalFilters();
  const { can } = useAuth();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const prevControllerRef = useRef(managedDeviceId);

  const canManageCapture = can("manage_capture_policy");
  const canViewHeaders = can("view_packet_headers");
  const canViewPayload = can("view_packet_payload");
  const canExportPcap = can("export_pcap");

  const [selectedSessionId, setSelectedSessionId] = useState<string>(
    searchParams.get("sessionId") || ""
  );
  const [selectedPacket, setSelectedPacket] = useState<PacketSummary | null>(null);
  const [expandedLayers, setExpandedLayers] = useState<Record<number, boolean>>({});
  const [actionError, setActionError] = useState<string | null>(null);

  // Live capture creation state
  const [newSourceId, setNewSourceId] = useState("udm_ssh_tcpdump");
  const [newIface, setNewIface] = useState("br0");
  const [filterProtocol, setFilterProtocol] = useState("");
  const [filterSrcIp, setFilterSrcIp] = useState("");
  const [filterDstIp, setFilterDstIp] = useState("");
  const [filterDstPort, setFilterDstPort] = useState("");
  const [filterBpf, setFilterBpf] = useState("");
  const [snaplen, setSnaplen] = useState(128);
  const [durationSec, setDurationSec] = useState(60);
  const [maxPackets, setMaxPackets] = useState(5000);

  // Packet list filter/sort/pagination state
  const [searchInput, setSearchInput] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [pktProto, setPktProto] = useState("");
  const [pktSrcIp, setPktSrcIp] = useState("");
  const [pktDstIp, setPktDstIp] = useState("");
  const [pktPort, setPktPort] = useState("");
  const [sortBy, setSortBy] = useState("frame_no");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const [page, setPage] = useState(0);

  const capsQuery = useQuery({
    queryKey: ["packet-capabilities", managedDeviceId],
    queryFn: () => apiClient.getPacketCapabilities(),
    enabled: Boolean(managedDeviceId),
  });

  const sessionsQuery = useQuery({
    queryKey: ["packet-sessions", managedDeviceId, siteId],
    queryFn: () => apiClient.getPacketSessions(),
    enabled: Boolean(managedDeviceId),
    refetchInterval: (query) => {
      const rows = query.state.data?.data ?? [];
      return rows.some((r) => r.status === "running" || r.status === "stopping") ? 2_000 : 15_000;
    },
  });

  const sessions = sessionsQuery.data?.data ?? [];

  useEffect(() => {
    if (prevControllerRef.current !== managedDeviceId) {
      prevControllerRef.current = managedDeviceId;
      setSelectedSessionId("");
      setSelectedPacket(null);
      setExpandedLayers({});
    }
  }, [managedDeviceId]);

  useEffect(() => {
    const paramId = searchParams.get("sessionId");
    if (paramId && paramId !== selectedSessionId && sessions.some((s) => s.session_id === paramId)) {
      setSelectedSessionId(paramId);
    } else if (!selectedSessionId && sessions.length > 0) {
      setSelectedSessionId(sessions[0].session_id);
    }
  }, [sessions, selectedSessionId, searchParams]);

  const activeSession: CaptureSessionRow | undefined = sessions.find(
    (s) => s.session_id === selectedSessionId
  );

  const packetsQuery = useQuery({
    queryKey: [
      "session-packets",
      managedDeviceId,
      selectedSessionId,
      appliedSearch,
      pktProto,
      pktSrcIp,
      pktDstIp,
      pktPort,
      sortBy,
      sortDir,
      page,
    ],
    queryFn: () =>
      apiClient.getSessionPackets(selectedSessionId, {
        search: appliedSearch || undefined,
        protocol: pktProto || undefined,
        srcIp: pktSrcIp || undefined,
        dstIp: pktDstIp || undefined,
        port: pktPort || undefined,
        sortBy,
        sortDir,
        limit: PAGE_SIZE,
        offset: page * PAGE_SIZE,
      }),
    enabled: Boolean(managedDeviceId) && Boolean(selectedSessionId) && canViewHeaders,
  });

  const detailQuery = useQuery({
    queryKey: ["packet-detail", managedDeviceId, selectedSessionId, selectedPacket?.id, canViewPayload],
    queryFn: () =>
      apiClient.getSessionPacketDetail(selectedSessionId, selectedPacket!.id, canViewPayload),
    enabled: Boolean(managedDeviceId) && Boolean(selectedSessionId && selectedPacket && canViewHeaders),
  });

  const createAndStartMut = useMutation({
    mutationFn: async (autoStart: boolean) => {
      setActionError(null);
      const created = await apiClient.createPacketSession({
        siteId,
        source_id: newSourceId,
        interface_name: newIface,
        filter: {
          protocol: filterProtocol || undefined,
          srcIp: filterSrcIp || undefined,
          dstIp: filterDstIp || undefined,
          dstPort: filterDstPort ? Number(filterDstPort) : undefined,
          bpf: filterBpf || undefined,
        },
        snaplen,
        duration_limit_sec: durationSec,
        max_packets: maxPackets,
      });
      if (autoStart) {
        await apiClient.startPacketSession(created.data.session_id);
      }
      return created.data;
    },
    onSuccess: (s) => {
      setSelectedSessionId(s.session_id);
      setSearchParams({ sessionId: s.session_id });
      queryClient.invalidateQueries({ queryKey: ["packet-sessions"] });
    },
    onError: (err) => {
      setActionError(err instanceof Error ? err.message : "Failed to create capture session");
      queryClient.invalidateQueries({ queryKey: ["packet-sessions"] });
    },
  });

  const importMut = useMutation({
    mutationFn: (file: File) => apiClient.importPacketFile(file, siteId),
    onSuccess: (res) => {
      setActionError(null);
      setSelectedSessionId(res.data.session_id);
      setSearchParams({ sessionId: res.data.session_id });
      setPage(0);
      queryClient.invalidateQueries({ queryKey: ["packet-sessions"] });
      queryClient.invalidateQueries({ queryKey: ["session-packets"] });
    },
    onError: (err) => {
      setActionError(err instanceof Error ? err.message : "Failed to import capture file");
    },
  });

  const startMut = useMutation({
    mutationFn: (id: string) => apiClient.startPacketSession(id),
    onSuccess: () => {
      setActionError(null);
      queryClient.invalidateQueries({ queryKey: ["packet-sessions"] });
    },
    onError: (err) => setActionError(err instanceof Error ? err.message : "Failed to start capture"),
  });

  const stopMut = useMutation({
    mutationFn: (id: string) => apiClient.stopPacketSession(id),
    onSuccess: () => {
      setActionError(null);
      queryClient.invalidateQueries({ queryKey: ["packet-sessions"] });
      queryClient.invalidateQueries({ queryKey: ["session-packets"] });
    },
    onError: (err) => setActionError(err instanceof Error ? err.message : "Failed to stop capture"),
  });

  const deleteMut = useMutation({
    mutationFn: (id: string) => apiClient.deletePacketSession(id),
    onSuccess: () => {
      setActionError(null);
      setSelectedSessionId("");
      setSelectedPacket(null);
      queryClient.invalidateQueries({ queryKey: ["packet-sessions"] });
    },
    onError: (err) => setActionError(err instanceof Error ? err.message : "Failed to delete capture"),
  });

  const caps = capsQuery.data?.data;
  const packets = packetsQuery.data?.data ?? [];
  const totalPackets = packetsQuery.data?.total ?? packets.length;
  const selectedSource = caps?.sources.find((s) => s.source_id === newSourceId);

  return (
    <div className="space-y-4">
      <PageHeader
        title="Packet Analyzer"
        description="Controlled capture session management, verified source capabilities, and decoded PCAP/PCAPNG packet inspection."
      />

      {actionError ? (
        <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200">
          {actionError}
        </div>
      ) : null}

      {/* Capture Source Capability Matrix */}
      <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-[#172B4D] dark:text-slate-100">
              Verified Capture Sources & Capabilities
            </h2>
            <p className="text-xs text-[#667085] dark:text-slate-400">
              Decoder: {caps?.decoder ?? "node-native-pcap-pcapng"} · Retention:{" "}
              {caps?.retention_policy.retention_days ?? 14}d · Quota:{" "}
              {formatBytes(caps?.retention_policy.max_total_bytes ?? 524288000)}
            </p>
          </div>
          {caps?.probed_at_utc ? (
            <span className="text-[11px] text-[#667085]">
              Probed: {formatTimestamp(caps.probed_at_utc, useUtc)}
            </span>
          ) : null}
        </div>
        <div className="grid gap-3 md:grid-cols-3">
          {(caps?.sources ?? []).map((src) => (
            <div
              key={src.source_id}
              className="rounded-md border border-slate-200 p-3 text-xs dark:border-slate-800"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[#172B4D] dark:text-slate-100">{src.name}</span>
                <StatusBadge
                  status={src.status === "available" ? "healthy" : "not_configured"}
                  label={src.status === "available" ? "Available" : "Unavailable"}
                />
              </div>
              <p className="mt-1 text-[11px] text-[#667085] dark:text-slate-400">
                {src.reason || "Ready for capture"}
              </p>
              <p className="mt-1 font-mono text-[10px] text-[#667085]">
                Interfaces: {src.interfaces.join(", ")} · Formats: {src.formats.join(", ")}
              </p>
            </div>
          ))}
        </div>
      </section>

      {/* Capture Session Creation & PCAP/PCAPNG Import */}
      <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-[#172B4D] dark:text-slate-100">
              Capture Control & Session Management
            </h2>
            <p className="text-xs text-[#667085] dark:text-slate-400">
              Live SSH captures and PCAP uploads require <span className="font-mono">manage_capture_policy</span> (Administrator role).
            </p>
          </div>
          <label
            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium ${
              canManageCapture
                ? "border-[#155EEF] text-[#155EEF] hover:bg-blue-50 dark:hover:bg-blue-950/30"
                : "cursor-not-allowed border-slate-200 text-slate-400"
            }`}
          >
            <Upload className="h-3.5 w-3.5" />
            {importMut.isPending ? "Importing..." : "Import PCAP / PCAPNG"}
            <input
              type="file"
              accept=".pcap,.pcapng"
              disabled={!canManageCapture || importMut.isPending}
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) importMut.mutate(file);
                e.target.value = "";
              }}
            />
          </label>
        </div>

        <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-6">
          <label className="text-xs">
            <span className="mb-1 block text-[11px] text-[#667085]">Capture Source</span>
            <select
              value={newSourceId}
              onChange={(e) => {
                setNewSourceId(e.target.value);
                const s = caps?.sources.find((x) => x.source_id === e.target.value);
                if (s?.interfaces?.[0]) setNewIface(s.interfaces[0]);
              }}
              className="w-full rounded border border-[#D0D5DD] bg-white px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="udm_ssh_tcpdump">UDM Pro Max SSH tcpdump</option>
              <option value="remote_sensor_ssh">SPAN/TAP Sensor SSH</option>
            </select>
          </label>
          <label className="text-xs">
            <span className="mb-1 block text-[11px] text-[#667085]">Interface</span>
            <select
              value={newIface}
              onChange={(e) => setNewIface(e.target.value)}
              className="w-full rounded border border-[#D0D5DD] bg-white px-2 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
            >
              {(selectedSource?.interfaces ?? ["br0", "eth8", "eth9"]).map((iface) => (
                <option key={iface} value={iface}>
                  {iface}
                </option>
              ))}
            </select>
          </label>
          <label className="text-xs">
            <span className="mb-1 block text-[11px] text-[#667085]">Protocol</span>
            <select
              value={filterProtocol}
              onChange={(e) => setFilterProtocol(e.target.value)}
              className="w-full rounded border border-[#D0D5DD] bg-white px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="">Any</option>
              <option value="tcp">TCP</option>
              <option value="udp">UDP</option>
              <option value="icmp">ICMP</option>
              <option value="arp">ARP</option>
              <option value="dns">DNS</option>
              <option value="https">HTTPS (443)</option>
            </select>
          </label>
          <label className="text-xs">
            <span className="mb-1 block text-[11px] text-[#667085]">Source IP / CIDR</span>
            <input
              type="text"
              value={filterSrcIp}
              onChange={(e) => setFilterSrcIp(e.target.value)}
              placeholder="e.g. 172.17.25.0/24"
              className="w-full rounded border border-[#D0D5DD] px-2 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
            />
          </label>
          <label className="text-xs">
            <span className="mb-1 block text-[11px] text-[#667085]">Dst IP / Port</span>
            <div className="flex gap-1">
              <input
                type="text"
                value={filterDstIp}
                onChange={(e) => setFilterDstIp(e.target.value)}
                placeholder="IP"
                className="w-2/3 rounded border border-[#D0D5DD] px-2 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
              />
              <input
                type="number"
                value={filterDstPort}
                onChange={(e) => setFilterDstPort(e.target.value)}
                placeholder="Port"
                className="w-1/3 rounded border border-[#D0D5DD] px-1.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
          </label>
          <label className="text-xs">
            <span className="mb-1 block text-[11px] text-[#667085]">Limits (sec / pkts / snap)</span>
            <div className="flex gap-1">
              <input
                type="number"
                value={durationSec}
                onChange={(e) => setDurationSec(Number(e.target.value))}
                className="w-1/3 rounded border border-[#D0D5DD] px-1.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                title="Duration seconds"
              />
              <input
                type="number"
                value={maxPackets}
                onChange={(e) => setMaxPackets(Number(e.target.value))}
                className="w-1/3 rounded border border-[#D0D5DD] px-1.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                title="Max packets"
              />
              <input
                type="number"
                value={snaplen}
                onChange={(e) => setSnaplen(Number(e.target.value))}
                className="w-1/3 rounded border border-[#D0D5DD] px-1.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                title="Snaplen bytes"
              />
            </div>
          </label>
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={filterBpf}
            onChange={(e) => setFilterBpf(e.target.value)}
            placeholder="Optional validated BPF expression (e.g. host 172.17.30.1 and port 443)"
            className="min-w-[260px] flex-1 rounded border border-[#D0D5DD] px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
          />
          <button
            type="button"
            disabled={!canManageCapture || createAndStartMut.isPending}
            onClick={() => createAndStartMut.mutate(false)}
            className="inline-flex items-center gap-1 rounded-md border border-[#D0D5DD] px-3 py-1.5 text-xs font-medium hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700"
          >
            <Plus className="h-3.5 w-3.5" /> Create Session
          </button>
          <button
            type="button"
            disabled={!canManageCapture || !selectedSource?.supports_live_capture || createAndStartMut.isPending}
            onClick={() => createAndStartMut.mutate(true)}
            className="inline-flex items-center gap-1 rounded-md bg-[#155EEF] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#124EC9] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" /> Start Live Capture
          </button>
        </div>

        {/* Sessions Table */}
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#D0D5DD] text-[#667085] dark:border-slate-800">
              <tr>
                <th className="py-1.5 pr-3">Session</th>
                <th className="py-1.5 pr-3">Source / Interface</th>
                <th className="py-1.5 pr-3">Status</th>
                <th className="py-1.5 pr-3">Started</th>
                <th className="py-1.5 pr-3 text-right">Packets</th>
                <th className="py-1.5 pr-3 text-right">Bytes</th>
                <th className="py-1.5 pr-3 text-right">Drops</th>
                <th className="py-1.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {sessions.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-3 text-[#667085]">
                    No capture sessions created yet. Import a PCAP/PCAPNG file or configure a capture source.
                  </td>
                </tr>
              ) : (
                sessions.map((s) => (
                  <tr
                    key={s.session_id}
                    onClick={() => {
                      setSelectedSessionId(s.session_id);
                      setSearchParams({ sessionId: s.session_id });
                      setSelectedPacket(null);
                      setPage(0);
                    }}
                    className={`cursor-pointer ${
                      s.session_id === selectedSessionId
                        ? "bg-blue-50/70 dark:bg-blue-950/30"
                        : "hover:bg-slate-50 dark:hover:bg-slate-800/40"
                    }`}
                  >
                    <td className="py-2 pr-3 font-mono font-medium">
                      {s.session_id}
                      {s.capture_filter ? (
                        <div className="text-[10px] text-[#667085]">{s.capture_filter}</div>
                      ) : null}
                    </td>
                    <td className="py-2 pr-3">
                      <span>{s.source_id}</span>{" "}
                      <span className="font-mono text-[11px] text-[#667085]">
                        ({s.interface_name ?? "—"})
                      </span>
                    </td>
                    <td className="py-2 pr-3">
                      <StatusBadge
                        status={
                          s.status === "completed"
                            ? "healthy"
                            : s.status === "running"
                              ? "up"
                              : s.status === "failed"
                                ? "offline"
                                : "stale"
                        }
                        label={s.status}
                      />
                      {s.error_message ? (
                        <div className="mt-0.5 max-w-xs truncate text-[10px] text-red-600" title={s.error_message}>
                          {s.error_message}
                        </div>
                      ) : null}
                    </td>
                    <td className="py-2 pr-3 tabular-nums text-[#667085]">
                      {s.started_at_utc ? formatTimestamp(s.started_at_utc, useUtc) : "Not started"}
                    </td>
                    <td className="py-2 pr-3 text-right tabular-nums">
                      {s.packets_captured !== null ? s.packets_captured.toLocaleString() : "Not collected"}
                    </td>
                    <td className="py-2 pr-3 text-right tabular-nums">
                      {s.bytes_captured !== null ? formatBytes(s.bytes_captured) : "Not collected"}
                    </td>
                    <td className="py-2 pr-3 text-right tabular-nums">
                      {s.dropped_packets !== null ? s.dropped_packets.toLocaleString() : "Not collected"}
                    </td>
                    <td
                      className="py-2 text-right"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="inline-flex items-center gap-1">
                        {s.status === "created" && s.source_id !== "pcap_import" ? (
                          <button
                            type="button"
                            disabled={!canManageCapture}
                            onClick={() => startMut.mutate(s.session_id)}
                            className="rounded border border-slate-200 p-1 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700"
                            title="Start capture"
                          >
                            <Play className="h-3 w-3" />
                          </button>
                        ) : null}
                        {s.status === "running" ? (
                          <button
                            type="button"
                            disabled={!canManageCapture}
                            onClick={() => stopMut.mutate(s.session_id)}
                            className="rounded border border-red-200 p-1 text-red-600 hover:bg-red-50 disabled:opacity-40"
                            title="Stop capture"
                          >
                            <Square className="h-3 w-3" />
                          </button>
                        ) : null}
                        {s.file_id ? (
                          <button
                            type="button"
                            disabled={!canExportPcap}
                            onClick={() =>
                              apiClient
                                .downloadSessionCapture(
                                  s.session_id,
                                  `${s.session_id}.${s.format || "pcap"}`
                                )
                                .catch((e) => setActionError(e.message))
                            }
                            className="rounded border border-slate-200 p-1 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700"
                            title={
                              canExportPcap
                                ? "Download PCAP/PCAPNG"
                                : "Requires export_pcap permission (Investigator)"
                            }
                          >
                            <Download className="h-3 w-3" />
                          </button>
                        ) : null}
                        <button
                          type="button"
                          disabled={!canManageCapture || s.status === "running"}
                          onClick={() => deleteMut.mutate(s.session_id)}
                          className="rounded border border-slate-200 p-1 text-red-600 hover:bg-red-50 disabled:opacity-40 dark:border-slate-700"
                          title="Delete capture session"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Packet Inspection Area (gated on view_packet_headers) */}
      {!canViewHeaders ? (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
          Packet list and protocol decoding require <span className="font-mono">view_packet_headers</span> (Investigator or Security Analyst role).
        </div>
      ) : (
        <>
          {/* Display & Query Filter Bar */}
          <div className="rounded-lg border border-[#D0D5DD] bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setAppliedSearch(searchInput);
                setPage(0);
              }}
              className="flex flex-wrap items-center gap-2"
            >
              <div className="relative min-w-[200px] flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-[#667085]" />
                <input
                  type="text"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder="Filter decoded packets (IP, protocol, DNS query, SNI, HTTP)..."
                  className="w-full rounded-md border border-[#D0D5DD] bg-white py-1.5 pl-8 pr-3 font-mono text-xs focus:border-[#155EEF] focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <input
                type="text"
                value={pktProto}
                onChange={(e) => {
                  setPktProto(e.target.value);
                  setPage(0);
                }}
                placeholder="Protocol"
                className="w-24 rounded-md border border-[#D0D5DD] px-2 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
              />
              <input
                type="text"
                value={pktSrcIp}
                onChange={(e) => {
                  setPktSrcIp(e.target.value);
                  setPage(0);
                }}
                placeholder="Src IP"
                className="w-28 rounded-md border border-[#D0D5DD] px-2 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
              />
              <input
                type="text"
                value={pktDstIp}
                onChange={(e) => {
                  setPktDstIp(e.target.value);
                  setPage(0);
                }}
                placeholder="Dst IP"
                className="w-28 rounded-md border border-[#D0D5DD] px-2 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
              />
              <input
                type="text"
                value={pktPort}
                onChange={(e) => {
                  setPktPort(e.target.value);
                  setPage(0);
                }}
                placeholder="Port"
                className="w-20 rounded-md border border-[#D0D5DD] px-2 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
              />
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value)}
                aria-label="Sort packets"
                className="rounded-md border border-[#D0D5DD] px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
              >
                <option value="frame_no">Sort: Frame</option>
                <option value="timestamp_utc">Sort: Time</option>
                <option value="protocol">Sort: Protocol</option>
                <option value="length_bytes">Sort: Length</option>
              </select>
              <button
                type="button"
                onClick={() => setSortDir((d) => (d === "asc" ? "desc" : "asc"))}
                className="rounded-md border border-[#D0D5DD] px-2 py-1.5 text-xs dark:border-slate-700"
              >
                {sortDir.toUpperCase()}
              </button>
              <button
                type="submit"
                className="rounded-md bg-[#155EEF] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#124EC9]"
              >
                Apply Filter
              </button>
            </form>
          </div>

          {/* Packet List */}
          <div className="rounded-lg border border-[#D0D5DD] bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#D0D5DD] px-3 py-2 text-xs dark:border-slate-800">
              <span className="font-semibold">
                Packet List ({packets.length} shown of {totalPackets})
                {activeSession ? ` · Session: ${activeSession.session_id}` : ""}
              </span>
              <div className="flex items-center gap-2 text-[#667085]">
                <button
                  type="button"
                  disabled={page === 0}
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                  className="rounded border border-slate-200 px-2 py-0.5 disabled:opacity-40 dark:border-slate-700"
                >
                  Prev
                </button>
                <span>Page {page + 1}</span>
                <button
                  type="button"
                  disabled={(page + 1) * PAGE_SIZE >= totalPackets}
                  onClick={() => setPage((p) => p + 1)}
                  className="rounded border border-slate-200 px-2 py-0.5 disabled:opacity-40 dark:border-slate-700"
                >
                  Next
                </button>
              </div>
            </div>
            <div className="max-h-72 overflow-auto">
              <table className="w-full text-left font-mono text-xs">
                <thead className="sticky top-0 bg-slate-50 text-[#667085] dark:bg-slate-950">
                  <tr className="border-b border-[#D0D5DD] dark:border-slate-800">
                    <th className="px-3 py-2">No.</th>
                    <th className="px-3 py-2">Time</th>
                    <th className="px-3 py-2">Source</th>
                    <th className="px-3 py-2">Src Port</th>
                    <th className="px-3 py-2">Destination</th>
                    <th className="px-3 py-2">Dst Port</th>
                    <th className="px-3 py-2">Protocol</th>
                    <th className="px-3 py-2">Len</th>
                    <th className="px-3 py-2">Info</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {packets.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="px-3 py-4 font-sans text-[#667085]">
                        {activeSession
                          ? "No decoded packets matched the selected filters."
                          : "Select or import a capture session to inspect packets."}
                      </td>
                    </tr>
                  ) : (
                    packets.map((pkt) => (
                      <tr
                        key={pkt.id}
                        onClick={() => setSelectedPacket(pkt)}
                        className={`cursor-pointer ${
                          selectedPacket?.id === pkt.id
                            ? "bg-blue-50 dark:bg-blue-950/40"
                            : "hover:bg-slate-50 dark:hover:bg-slate-800/50"
                        }`}
                      >
                        <td className="px-3 py-1.5 tabular-nums">{pkt.frame_no}</td>
                        <td className="px-3 py-1.5 tabular-nums">
                          {formatTimestamp(pkt.timestamp, useUtc)}
                        </td>
                        <td className="px-3 py-1.5">{pkt.src ?? "Not collected"}</td>
                        <td className="px-3 py-1.5 tabular-nums">{pkt.src_port ?? "—"}</td>
                        <td className="px-3 py-1.5">{pkt.dst ?? "Not collected"}</td>
                        <td className="px-3 py-1.5 tabular-nums">{pkt.dst_port ?? "—"}</td>
                        <td className="px-3 py-1.5 font-semibold">{pkt.protocol}</td>
                        <td className="px-3 py-1.5 tabular-nums">{pkt.length}</td>
                        <td className="px-3 py-1.5">
                          {pkt.info}{" "}
                          {pkt.vlan_id !== null && pkt.vlan_id !== undefined ? (
                            <StatusBadge status="up" label={`VLAN ${pkt.vlan_id}`} />
                          ) : null}{" "}
                          {pkt.truncated ? <StatusBadge status="stale" label="Truncated" /> : null}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Protocol Details Tree + Packet Bytes */}
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="rounded-lg border border-[#D0D5DD] bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
              <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[#667085]">
                Protocol Details Tree
              </h2>
              {!selectedPacket ? (
                <p className="text-xs text-[#667085]">
                  Select a packet row above to inspect decoded protocol layers.
                </p>
              ) : detailQuery.data ? (
                <ul className="space-y-2 text-xs">
                  {detailQuery.data.data.tree.map((node, i) => {
                    const isOpen = expandedLayers[i] !== false;
                    return (
                      <li key={i} className="rounded border border-slate-100 p-2 dark:border-slate-800">
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedLayers((prev) => ({ ...prev, [i]: !isOpen }))
                          }
                          className="flex w-full items-center justify-between text-left font-medium"
                        >
                          <span className="inline-flex items-center gap-1">
                            {isOpen ? (
                              <ChevronDown className="h-3.5 w-3.5 text-[#667085]" />
                            ) : (
                              <ChevronRight className="h-3.5 w-3.5 text-[#667085]" />
                            )}
                            {node.label}
                          </span>
                          {node.encrypted ? (
                            <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-800">
                              Encrypted
                            </span>
                          ) : null}
                        </button>
                        {isOpen && node.value ? (
                          <p className="mt-0.5 pl-5 font-mono text-[11px] text-[#667085]">
                            {node.value}
                          </p>
                        ) : null}
                        {isOpen && node.children ? (
                          <ul className="mt-1.5 space-y-0.5 pl-5 text-[11px] text-[#667085]">
                            {node.children.map((ch, idx) => (
                              <li key={idx}>
                                {ch.label}:{" "}
                                <span className="font-mono text-[#172B4D] dark:text-slate-200">
                                  {ch.value}
                                </span>
                              </li>
                            ))}
                          </ul>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </div>

            <div className="rounded-lg border border-[#D0D5DD] bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
              <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[#667085]">
                Packet Bytes (Hex / ASCII)
              </h2>
              {!selectedPacket ? (
                <p className="text-xs text-[#667085]">
                  Select a packet row above to inspect bytes.
                </p>
              ) : detailQuery.data?.data.bytes_hex ? (
                <pre className="overflow-x-auto rounded bg-slate-950 p-3 font-mono text-xs text-slate-100">
                  {detailQuery.data.data.bytes_hex}
                </pre>
              ) : (
                <div className="flex items-start gap-2 rounded border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                  <Lock className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>
                    {detailQuery.data?.data.payload_redacted_reason ??
                      "Payload bytes are restricted."}
                  </span>
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
