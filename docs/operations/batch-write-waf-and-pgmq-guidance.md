---
title: Batch Dataset Write WAF and pgmq Backpressure Guidance
docType: guide
scope: repo
status: active
authoritative: false
owner: edge-functions
language: en
whenToUse:
  - when investigating Cloudflare WAF 403 blocks on legitimate large TIDAS dataset draft writes
  - when configuring or auditing scoped Cloudflare WAF rules for authenticated app_dataset_* endpoints
  - when planning batch draft-save shard sizes, concurrency, or pgmq backlog pacing for bulk dataset updates
whenToUpdate:
  - when app_dataset_save_draft_batch payload bounds, item limits, or RPC contracts change
  - when Cloudflare WAF scoping recommendations or Supabase/Cloudflare request size limits change
  - when pgmq queue names, trigger coalescing behavior, or api.svc_pgmq_queue_backlog_summary thresholds change
checkPaths:
  - docs/operations/batch-write-waf-and-pgmq-guidance.md
  - supabase/functions/app_dataset_save_draft_batch/**
  - supabase/functions/_shared/commands/dataset/save_draft_batch.ts
  - supabase/functions/_shared/command_runtime/request.ts
  - supabase/functions/process_dataset_extraction_jobs/**
  - supabase/functions/embedding_ft/**
  - test/app_dataset_save_draft_batch_test.ts
lastReviewedAt: 2026-12-06
lastReviewedCommit: 1c420f94e7b58c2b98891e8ae5f80155d65119b9
lastReviewedNote: 'Edge #613 added operational WAF false-positive and pgmq backpressure guidance alongside app_dataset_save_draft_batch.'
related:
  - ../../AGENTS.md
  - ../agents/repo-architecture.md
  - ../agents/repo-validation.md
---

# Batch Dataset Write WAF and `pgmq` Backpressure Guidance

This guide covers two operational boundaries for high-volume owner-draft updates dispatched through `app_dataset_save_draft` and `app_dataset_save_draft_batch`:

1. Preventing and resolving Cloudflare WAF false positives on legitimate large TIDAS JSON payloads without weakening edge security.
2. Monitoring PostgreSQL `pgmq` asynchronous derivative queues and applying producer backpressure so bulk writes never saturate extraction or embedding workers.

## 1. Request Bounds and Security Invariants

`app_dataset_save_draft_batch` enforces strict admission controls before any database RPC executes:

- **Authentication**: Verified Supabase JWT via `getClaims()` (`resolveActorContext`), bound to a request-scoped user Supabase client defaulting to schema `api`. There is no service-role bypass and no anonymous execution path.
- **Payload size ceiling**: `MAX_BATCH_REQUEST_BYTES = 8 * 1024 * 1024` (8 MiB), enforced via both `Content-Length` fast-path rejection and bounded streaming before JSON parsing. Oversized requests return HTTP `413` with code `PAYLOAD_TOO_LARGE`.
- **Batch item bounds**: `1..25` unique `(table, id, version)` items per transaction across the six editable dataset tables (`contacts`, `sources`, `unitgroups`, `flowproperties`, `flows`, `processes`). `lifecyclemodels` is excluded.
- **Mandatory CAS guard**: Every item requires both `jsonOrdered` and `expectedJsonOrdered` JSON objects. Upstream `409 DATASET_BEFORE_CONTENT_CHANGED` responses are propagated directly with zero automatic retry and zero fallback to unguarded single-item saves.
- **Zero trigger bypass**: `api.cmd_dataset_save_draft_batch` commits through normal table triggers under `lock_timeout = '5s'` and `statement_timeout = '30s'`, preserving RLS (`auth.uid()` owner check, `state_code = 0`), `private.command_audit_log`, and downstream derivative queues.

## 2. Cloudflare WAF False Positives on Large TIDAS Payloads

### Why false positives occur

Legitimate TIDAS / ILCD JSON documents—especially large unit processes with detailed life-cycle inventory narratives, literature citations, technology notes, and bilingual translations—regularly trigger managed WAF anomaly scoring (Cloudflare Managed Ruleset / OWASP Core Ruleset SQLi and XSS detectors).

Observed trigger patterns in real LCA datasets (such as large USLCI process payloads like process `5914757a`):

- **Technical and bibliographic prose**: Phrases containing SQL-like keywords or operators (`select ... from`, `union`, `update`, `--`, `;`, `1=1`-like ratios or unit formulas) inside `generalComment`, `technologyDescriptionAndIncludedProcesses`, `dataSourcesTreatmentAndRepresentativeness`, or `sourceCitation`.
- **Markup-like fragments and inequalities**: Scientific comparisons (`<0.01%`, `>95%`, `<script`-adjacent chemical/software references, XML/HTML entities preserved from ILCD XML imports) inside multilingual text nodes.
- **Aggregate anomaly score amplification**: Batch requests carry both `jsonOrdered` and `expectedJsonOrdered` for up to 25 datasets, multiplying the probability that cumulative OWASP anomaly points cross the block threshold even when individual fields are benign.

### Recommended WAF custom-rule scoping

Never disable Cloudflare WAF globally, never turn off Managed Rules across the zone, and never weaken rules on anonymous or public endpoints (`portal_*`, Open Data reads, auth routes).

When verified false positives block legitimate dataset writes, apply the narrowest possible Cloudflare WAF **Skip** custom rule:

1. **Confirm the exact trigger first**:
   - Capture the Cloudflare Ray ID and Security Events entry from the blocked `403` response.
   - Verify the request actually targeted an authenticated `app_dataset_*` endpoint and failed on a specific managed body-inspection rule (for example, an OWASP SQLi/XSS body anomaly rule) rather than a real auth, CORS, or payload-size failure.
2. **Scope the custom rule strictly**:
   - **HTTP Method**: `POST` only.
   - **Exact URL path allowlist**: Match only exact authenticated dataset mutation routes (for example, `/functions/v1/app_dataset_save_draft` and `/functions/v1/app_dataset_save_draft_batch`; add other `app_dataset_*` write paths only when backed by a recorded false-positive event).
   - **Content-Type & auth header presence**: Require `Content-Type` starting with `application/json` and a non-empty `Authorization: Bearer ` header (Cloudflare only checks presence; Edge `getClaims()` and PostgreSQL RLS remain the authoritative authentication and authorization boundary).
   - **Action**: Skip **only** the specific noisy OWASP / SQLi / XSS request-body rules confirmed in Security Events—not all Managed Rules.
3. **Preserve mandatory edge protections**:
   - Keep DDoS protection, IP reputation, Rate Limiting, Bot Fight / Bot Management, TLS/HSTS enforcement, and request-size limits active on all paths.
   - Keep full WAF Managed Rules active on all public, Portal HMAC, search, and login endpoints.
4. **Client-side isolation fallback**:
   - If an unusually large or prose-heavy process (like USLCI `5914757a`) triggers a WAF rule or approaches the 8 MiB payload cap during a multi-item batch, split that dataset into a size-1 batch request so neighboring datasets are not delayed while operators inspect the Cloudflare Security Event and tune the narrow rule exception.

## 3. `pgmq` Backlog Monitoring and Producer Backpressure

### Downstream queue flow

Because `api.cmd_dataset_save_draft_batch` never bypasses triggers, every committed draft update feeds the asynchronous PostgreSQL `pgmq` pipeline:

1. **`dataset_extraction_jobs`**: Enqueued by `util.queue_dataset_extraction_jobs()` (with unread-identity coalescing on `pgmq.q_dataset_extraction_jobs`) and drained by `process_dataset_extraction_jobs` to update deterministic Markdown/search projections.
2. **`embedding_jobs`**: Fed after extraction/content changes and drained sequentially by `embedding_ft` (which calls SageMaker for 1024-dimensional vectors and uses a single bounded Postgres.js connection per isolate).
3. **`webhook_jobs`**: Tracks compatibility webhook deliveries alongside queue failure tables.

Do **not** widen `embedding_ft`'s Postgres.js connection pool or raise worker cron fan-out to outrun a bulk write wave; throttle the write producer instead so database connection slots, lock contention, and SageMaker quotas stay healthy.

### Monitoring backlog via `api.svc_pgmq_queue_backlog_summary`

Operators and authorized automation monitor queue health using the read-only service-role RPC `api.svc_pgmq_queue_backlog_summary` (defined in `tiangong-lca/database#1036`), which summarizes across `dataset_extraction_jobs`, `embedding_jobs`, and `webhook_jobs`:

- Total queue depth (`queue_length` / total queued messages)
- Unread message count
- Oldest message age
- Failure-table counts

Check `api.svc_pgmq_queue_backlog_summary` before starting a multi-wave bulk update and between waves.

### Backpressure pacing thresholds

Keep every request at or below the hard `25` rows/txn and `8 MiB` limits, and pace batch waves according to live queue depth:

| State | Observed `api.svc_pgmq_queue_backlog_summary` signal | Producer shard size & concurrency | Operator action |
| --- | --- | --- | --- |
| **Normal (Green)** | `dataset_extraction_jobs` unread `< 500`, `embedding_jobs` unread `< 1,000`, oldest message age `< 5 min`, failure counts flat | Up to `25` rows/txn (`10–25` for large processes under `8 MiB`), `1–2` concurrent batch requests | Proceed with normal wave execution. |
| **Elevated (Yellow)** | `dataset_extraction_jobs` unread `500–2,000`, OR `embedding_jobs` unread `1,000–5,000`, OR oldest age `5–15 min` | Drop to `5–10` rows/txn, serialize to concurrency `1`, insert `2–5 s` inter-batch pause | Verify `process_dataset_extraction_jobs` and `embedding_ft` are draining steadily before resuming full shard size. |
| **Backpressure Pause (Red)** | `dataset_extraction_jobs` unread `> 2,000`, OR `embedding_jobs` unread `> 5,000`, OR oldest age `> 15 min`, OR rising failure-table counts / DB `57014` lock timeouts | Pause new batch writes (`0` in-flight) | Drain backlog back below Yellow thresholds and inspect worker logs, failure tables, or SageMaker throttling before resuming. |

### Error handling and retry discipline for batch clients

- **`413 PAYLOAD_TOO_LARGE`**: Halve the shard item count (e.g., `25 -> 12 -> 6 -> 1`) until the serialized JSON body is well below `8 MiB`.
- **`409 DATASET_BEFORE_CONTENT_CHANGED`**: **Never blindly retry.** Re-read the affected dataset(s), re-verify the diff against current remote state, refresh `expectedJsonOrdered`, and only then dispatch a new batch.
- **`403` from Cloudflare WAF (HTML/Cloudflare error body rather than JSON `{ ok: false, code }`)**: Stop retrying the same payload in a tight loop, isolate the offending item, capture the Ray ID, and follow Section 2.
- **`504` / DB `lock_timeout` (`5s`) or `statement_timeout` (`30s`)**: Reduce shard size and concurrency, wait for lock contention or queue backlog to clear, and re-verify remote state before re-dispatching.
