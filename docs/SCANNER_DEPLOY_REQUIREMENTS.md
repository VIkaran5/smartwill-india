# SmartWill India — Malware Scanner Deployment Requirements

> **Status:** Local hardening complete on branch `fix/scanner-security-hardening`. Deployment is **NOT authorized** until release sign-off and staging checks pass.

## 1. Firebase Plan Requirement
- **Blaze (pay-as-you-go)** plan is required for:
  - Scheduled Cloud Function `retryPendingEvidenceScans` (`pubsub.schedule('every 15 minutes')`).
  - Cloud Storage trigger `scanUploadedEvidence` (`storage.object().onFinalize`).
  - Outbound networking from Cloud Functions to ClamAV TLS proxy or Managed AV HTTPS webhook.
  - Firebase Functions secrets (`defineSecret` / Secret Manager).

## 1.5 Mandatory Deployment Order (BEFORE Deploying `retryPendingEvidenceScans`)
> **Do NOT deploy or enable `retryPendingEvidenceScans` until scanner identity and the authoritative AV service are already configured and verified.**
> If `retryPendingEvidenceScans` runs while `SMARTWILL_TRUSTED_SCANNER_UID`, `trustedScanners/{uid}`, or `CLAMAV_HOST` / `SMARTWILL_AV_WEBHOOK_URL` (+ `SMARTWILL_AV_WEBHOOK_SECRET`) are missing or misconfigured, every run will fail closed and (until the config-error budget guard is implemented) exhaust each waiting document's 5 retry attempts in ~4 hours, marking valid user documents terminally `SCAN_FAILED` (`MAX_SCAN_RETRIES_EXCEEDED`).

Required sequence in each environment (staging, then production):
1. **Upgrade to Blaze** and confirm Secret Manager + Cloud Scheduler APIs are enabled.
2. **Create `trustedScanners/{SMARTWILL_TRUSTED_SCANNER_UID}`** in Firestore with `status: "ACTIVE"` and the exact runtime `serviceAccountEmail`, and verify `authorizedGovernanceAdmins/{adminUid}` exists for incident recovery.
3. **Provision and smoke-test the authoritative AV backend FIRST** (either ClamAV behind a TLS-terminating `stunnel`/Envoy proxy with pinned CA/mTLS, OR the bidirectional HMAC Managed AV HTTPS webhook) **from the target VPC/network**.
4. **Set all required Functions env vars & secrets** (`SMARTWILL_TRUSTED_SCANNER_UID`, `SMARTWILL_SCANNER_SERVICE_ACCOUNT`, and either `CLAMAV_*` or `SMARTWILL_AV_WEBHOOK_*`).
5. **Deploy the Firestore `COLLECTION_GROUP` index** (`--only firestore:indexes`) and wait until its status is **Enabled / Ready**.
6. **Verify one end-to-end scan** (clean file → `CLEAN`, EICAR test marker → `INFECTED`) via the deployed scanner before enabling the scheduled retry job.
7. **Only then deploy `retryPendingEvidenceScans`** (and run any pre-existing `PENDING_SCAN` backfill).

## 2. Trusted Scanner Service Account (`trustedScanners`)
`scanUploadedEvidence`, `retryPendingEvidenceScans`, and `scanRegisteredEvidenceWorker` all fail closed unless the caller's UID exists in Firestore `trustedScanners/{scannerUid}` with `status: "ACTIVE"` and no `revokedAt`.

Create a dedicated Firestore document in **each** project (staging and production):
- **Collection:** `trustedScanners`
- **Document ID:** `<SMARTWILL_TRUSTED_SCANNER_UID>` (exact runtime UID configured in Functions env)
- **Fields:**
  ```json
  {
    "status": "ACTIVE",
    "serviceAccountEmail": "<functions-runtime-sa>@<project-id>.iam.gserviceaccount.com"
  }
  ```
- **Functions environment variables:**
  - `SMARTWILL_TRUSTED_SCANNER_UID` — must match the `trustedScanners` doc ID.
  - `SMARTWILL_SCANNER_SERVICE_ACCOUNT` — must match `serviceAccountEmail` above.
  - Do **NOT** grant regular user UIDs entries in `trustedScanners`.

## 3. Authoritative AV Backend (choose one)

### Option A — ClamAV via Mandatory TLS Proxy (e.g., `stunnel` / Envoy)
`clamd` does **not** speak TLS natively. Any non-loopback host **strictly requires TLS** (`rejectUnauthorized: true`, **no VPC plain-TCP exception**). Plain TCP is allowed only on loopback (`127.0.0.1` / `localhost` / `::1`).

- Deploy `stunnel` (or Envoy) terminating TLS in front of `clamd:3310` on a private host/VPC connector.
- Configure Functions environment / secrets:
  - `CLAMAV_HOST` — TLS proxy hostname or IP (non-loopback enforces TLS even if `CLAMAV_TLS=false`).
  - `CLAMAV_PORT` — TLS proxy port (default `3310`).
  - `CLAMAV_SERVERNAME` — optional TLS SNI / cert CN when connecting by IP.
  - `CLAMAV_CA_CERT` — PEM CA certificate (single-line `\n`-escaped allowed) for pinning private/internal CA.
  - Optional mTLS: `CLAMAV_CLIENT_CERT` and `CLAMAV_CLIENT_KEY`.

### Option B — Managed AV HTTPS Webhook (Bidirectional HMAC)
Both outbound requests and inbound responses **must** be HMAC-SHA256 authenticated with `SMARTWILL_AV_WEBHOOK_SECRET`. Bearer-only unsigned responses are rejected in every environment.

- Configure Functions secrets:
  - `SMARTWILL_AV_WEBHOOK_URL` — must use `https://` off-loopback.
  - `SMARTWILL_AV_WEBHOOK_SECRET` — shared HMAC-SHA256 secret (mandatory; store in Firebase Secret Manager).
  - Optional: `SMARTWILL_AV_BEARER_TOKEN` (sent additionally as `Authorization: Bearer ...`).
  - Optional: `SMARTWILL_AV_TIMEOUT_MS` (default `15000`).
- **Required webhook response contract:**
  - HTTP `2xx`, `Content-Type: application/json`, body size **≤ 64 KB**.
  - Header `X-SmartWill-AV-Response-Signature`: lowercase hex HMAC-SHA256 over the **raw** response body bytes using `SMARTWILL_AV_WEBHOOK_SECRET`.
  - JSON body must echo exact request bindings: `verdict` (`"CLEAN"` or `"INFECTED"`), `expectedHash`, `storagePath`, `storageGeneration`, `nonce` (and `storageBucket` if present, must match).

## 4. Firestore Composite Index (`firestore.indexes.json`)
Deploy the `COLLECTION_GROUP` index for `retryPendingEvidenceScans` before enabling the scheduler:
```json
{
  "collectionGroup": "evidence",
  "queryScope": "COLLECTION_GROUP",
  "fields": [
    { "fieldPath": "malwareScanStatus", "order": "ASCENDING" },
    { "fieldPath": "nextScanRetryAt", "order": "ASCENDING" }
  ]
}
```
- Deploy via `firebase-safe.cjs` (`--only firestore:indexes`), never unguarded CLI.
- **Pre-existing `PENDING_SCAN` backfill note:** any legacy evidence document created before this change lacks `nextScanRetryAt`. Run a one-time admin script to set `scanAttempts: 0`, `scanRetryable: true`, and `nextScanRetryAt: <ISO now>` on any legitimate pre-existing `PENDING_SCAN` records so the sweeper picks them up. (Oversized/empty, `CLEAN`, and `INFECTED` records are never retried.)

## 5. Runtime Security Invariants
- `scanRegisteredEvidenceWorker` rejects callers absent from `trustedScanners` **before** any GCS/AV call, ignores client-supplied `storageBucket`/`contentType`/`evidenceId`, and returns generic error messages only.
- Files `> 10 MB` (or empty) are rejected via `getMetadata()` before download (with a streaming byte cap fallback for lying metadata) and recorded as **`SCAN_FAILED`** (`scanRetryable: false`, never retried, never mislabeled `INFECTED`).
- **`INFECTED` is immutable:** `commitServerMalwareScanResult` rejects any later attempt to overwrite `INFECTED` with `ERR_INFECTED_VERDICT_IMMUTABLE` (HTTP `409`).
- `retryPendingEvidenceScans` uses a 5-minute transactional lease, exponential backoff (`15m`, `30m`, `60m`, `120m`), and caps at `5` attempts before transitioning to terminal `SCAN_FAILED` (`MAX_SCAN_RETRIES_EXCEEDED`).
- **Config-error budget guard:** missing/revoked scanner identity, missing/invalid AV backend config, missing webhook secret, non-HTTPS off-loopback webhook URL, or `CLAMAV_TLS=false` off-loopback abort before claiming docs (or roll back `scanAttempts` if triggered mid-batch), so misconfiguration never exhausts retry attempts.

## 6. Admin Recovery for Exhausted Scans (`adminRequeueExhaustedEvidenceScan`)
- Grant `"REQUEUE_EXHAUSTED_SCAN"` inside `authorizedGovernanceAdmins/{adminUid}.permissions` **only** to operators permitted to re-queue scan-exhausted evidence (other active governance admins without this exact permission are denied with `permission-denied`).
- Single-document callable `adminRequeueExhaustedEvidenceScan({ willId, evidenceId, reason })` (`reason`: 10–500 chars) accepts **only** `SCAN_FAILED` (`BLOCKED_MALWARE_SCAN`) records with `scanReason === "MAX_SCAN_RETRIES_EXCEEDED"` (never `INFECTED`, `CLEAN`, `PENDING_SCAN`, oversized/empty `SIZE_GUARD`, or `FORMAT_AND_HEURISTIC_REJECTED`).
- Before clearing `scanRecord`, the transaction copies it verbatim into `evidenceAuditLogs` (`action: "ADMIN_EXHAUSTED_SCAN_REQUEUED"`, `previousScanRecord`) and resets the record to `PENDING_SCAN` with `scanAttempts: 0`.
