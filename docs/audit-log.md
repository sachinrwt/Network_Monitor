# Tamper-Evident Audit Log

## Structure & Integrity

- Every security-relevant event (authentication, user/role/assignment changes, device onboarding/credential rotation, change previews/confirms/cancels/results, settings updates, and denials) is written to `audit_log`.
- **Append-only enforcement:** SQLite triggers (`audit_log_no_update`, `audit_log_no_delete`) reject `UPDATE` and `DELETE` statements at the database layer.
- **Hash chaining:** Each row stores `prev_hash` (the previous row's `row_hash`, or `GENESIS`) and its own SHA-256 `row_hash` over `(id, ts, user_id, username, role, action, target_type, target_id, device_id, result, reason_code, change_id, detail, source_ip, prev_hash)`.
- **Secret scrubbing:** Passwords, API keys, TOTP secrets, tokens, and session IDs are redacted before persistence via `scrubAuditDetail`.
- **Fail-closed:** Sensitive operations abort if the audit record cannot be written.
- **Verification & Export:** Admins can verify the entire hash chain (`POST /api/v1/audit/verify`) and export CSV (`GET /api/v1/audit/export`, itself audited). Network Engineers can view their own activity (`My activity`).
