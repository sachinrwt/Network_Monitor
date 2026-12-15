# Data Retention Policy — UniFi Network Monitor

Every persisted table and capture directory maintains an explicit retention ceiling enforced automatically by backend background workers and surfaced in Diagnostics / Administration pages.

| Dataset / Store | Retention Window | Row / Size Ceiling | Cleanup Mechanism | Notes |
|---|---|---|---|---|
| `wan_metrics` | 30 days (`WAN_RETENTION_DAYS`) | — | `HistoryStore.pruneExpired` | Polled every 15s from Integration API |
| `device_metrics` | 30 days | — | `HistoryStore.pruneExpired` | Polled every 30s |
| `client_count_metrics` | 30 days | — | `HistoryStore.pruneExpired` | Site connected-client snapshots |
| `device_status_history` | 90 days | — | `HistoryStore.pruneExpired` | Online/offline state transitions |
| `collection_runs` | 30 days | — | `HistoryStore.pruneExpired` | Collector job execution history |
| `traffic_snapshots` & `top_talkers` | 30 days | — | `HistoryStore.pruneTrafficData` | Phase 4 traffic deltas |
| `inventory_change_log` | 90 days | — | `HistoryStore.pruneInventoryChanges` | AP/VLAN roaming and device config changes |
| `traffic_flows` | 7 days (`FLOW_RETENTION_DAYS`) | 250,000 rows (`FLOW_MAX_ROWS`) | `HistoryStore.pruneTrafficFlows` | Upserts monotonic counters on open flows; oldest rows pruned when either cap triggers |
| `traffic_flow_stats_snapshots` | 30 days | — | `HistoryStore.pruneFlowSnapshots` | v2 `traffic-flow-latest-statistics` snapshots |
| `traffic_flow_rollups_hourly` | 90 days (`ROLLUP_RETENTION_DAYS`) | — | `HistoryStore.pruneHourlyRollups` | Phase 10.1/10.2 hourly app/client/VLAN rollups retained beyond raw flow window |
| `client_traffic_hourly` | 90 days (`ROLLUP_RETENTION_DAYS`) | — | `HistoryStore.pruneHourlyRollups` | Phase 10.1/10.2 hourly per-client aggregates & top app |
| `system_log_events` | 30 days | — | `HistoryStore.pruneSystemLog` | Controller syslog/audit events |
| `packet_capture_sessions` & `.pcap`/`.pcapng` files | 14 days (`CAPTURE_RETENTION_DAYS`) | 500 MB total / 50 MB per file | `PacketCaptureManager.enforceRetentionAndQuota` | Active downloads locked against premature deletion |
| `domain_observations` | 30 days (`DOMAIN_OBSERVATION_RETENTION_DAYS`) | — | `pruneDomainVisibility` | Rebuilds `domain_aggregates` from retained observations on prune so totals stay consistent |
| `client_ip_history` | 90 days (`IP_HISTORY_RETENTION_DAYS`) | — | `pruneDomainVisibility` | Time-bounded IP-to-client mappings |
| `unknown_flow_classifications` | Matches `traffic_flows` (`FLOW_RETENTION_DAYS`) | Matches `traffic_flows` | `pruneDomainVisibility` | Precomputed Unknown/Unclassified flow breakdown |
| `dns_ingestion_runs` | 30 days | — | `pruneDomainVisibility` | Scoped per `controller_id`; modular DNS adapter poll runs |
| `rule_audit_log` | Permanent (append-only) | — | Triggers block `UPDATE`/`DELETE` | Governance trail for domain rule promotion per `controller_id` |
| `managed_devices` & `managed_device_secrets` | Retained on soft-delete (`deleted_at`) | — | Soft deactivation (`enabled=0`, `deleted_at`) | Deactivated controllers stop polling while preserving historical telemetry under `controller_id` |
| `managed_device_audit_log` | Permanent (append-only) | — | Triggers block `UPDATE`/`DELETE` | Immutable audit log of controller creation, edits, credential rotation, sync triggers, and deactivation |
| `user_preferences` | Persistent | 1 row per user/role | Upsert (`ON CONFLICT DO UPDATE`) | Stores persisted `selected_controller_id` per role/actor |
| All Phase 1–11 time-series & inventory tables | Unchanged per-table windows above | Scoped per `controller_id` | Existing `HistoryStore` retention methods | Pruning operates within `controller_id` partitions cleanly across multiple controllers |
