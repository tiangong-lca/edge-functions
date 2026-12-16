---
title: edge-functions Architecture Notes
docType: guide
scope: repo
status: active
authoritative: false
owner: edge-functions
language: en
whenToUse:
  - when you need a compact mental model of the repo before editing runtime code, shared helpers, tests, or deploy tooling
  - when deciding which function family or shared module owns a behavior change
  - when auth, command-runtime, LCA, TIDAS, or embedding hotspots are mentioned without file paths
whenToUpdate:
  - when major repo paths or hotspot families change
  - when shared runtime boundaries move
  - when deploy or validation architecture changes enough to make this map misleading
checkPaths:
  - docs/agents/repo-architecture.md
  - contracts/lca-study/**
  - .docpact/config.yaml
  - docs/operations/**
  - package.json
  - pnpm-lock.yaml
  - pnpm-workspace.yaml
  - .nvmrc
  - .tool-versions
  - deno.json
  - supabase/config.toml
  - supabase/functions/**
  - test/**
  - scripts/**
  - test.example.http
  - .github/workflows/**
  - .github/dependabot.yml
  - .github/PULL_REQUEST_TEMPLATE/**
  - .githooks/pre-push
  - scripts/docpact
  - scripts/docpact-gate.sh
  - scripts/install-git-hooks.sh
lastReviewedAt: 2026-12-16
lastReviewedCommit: 60cb4d5e318aec64c3d323598944a1aab9e8f670
lastReviewedNote: 'Edge #671 verified the optional short-lived managed Dev binding, required certificate and host verification, refusal paths and operator cleanup. Edge #669 reviewed Dev-only driver parameter isolation, verified TLS and explicit startup settings. Edge #666 reviewed the separate Dev Flow route, exact manifest membership, atomic acknowledgement and deployment guard. Edge #662 reviewed explicit actor-bound historical artifact reads with private storage integrity and no compute fallback. Edge #658 checked unit queries with fallback disabled and retained explicit single-solve compatibility. No change to deployment or permissions. Edge #656 reviewed fixed 409 responses for stale correction bindings on direct authenticated lookups. Existing role, deployment and ownership rules are unchanged. Edge #654 reviewed message binding and atomic embedding acknowledgments for both workers. Authentication, scheduling, deployment and model configuration are unchanged. Edge #648 reviewed exact timestamp parameters in the Dev-only conditional write and the precision regression controls. Scope, permissions and deployment boundaries remain unchanged. Edge #646 reviewed a temporary Dev-only manifest-bound process embedding recovery route, dedicated service/model credentials, serialized transactions and queue-free writeback. Production admission remains disabled.'
related:
  - ../../AGENTS.md
  - ../../.docpact/config.yaml
  - ./repo-validation.md
  - ../../README.md
---

# edge-functions Architecture Notes

## Study runtime entrypoint

W04 introduces the separately versioned `lca.study-api.v2` authenticated `app_lca_study` adapter. P0 v1 remains offline. The [runtime contract](lca-study-runtime-contract.md) owns deployment capability/profile gates, resumable source acquisition, actor/service RPC separation, team resource grants, freeze validation and bounded authorized artifact bytes. P2 analysis/report/export producers are separately gated through the [reporting contract](lca-study-reporting-contract.md); V4 review/finalization/named-share adapters have a separate default-off gate and require Database and installed-consumer qualification. Default runtime configuration admits only capability read; source code and synthetic tests do not enable a hosted endpoint.

The W06 adapter uses typed Study `task.read`/`task.cancel` resource references rather than generic requester-only job routes. Artifact RPCs expose opaque short-lived intents to actors; only service resolution yields a locator, and the shared bounded reader resolves current authority again after byte/hash verification. The opt-in owned runtime qualifier composes actual handlers with the separately owned Database/Worker processes and keeps hosted admission separate; details stay in the runtime contract.

## Repo Shape

This repo is organized around Edge Function families plus a shared runtime layer under `supabase/functions/_shared`.

Shared Supabase clients default database operations to `api`. Every direct relation access selects `public` explicitly and is limited to the nine core entity tables. Worker, identity, review, LCA, TIDAS, and Data Product internal state is consumed only through database-owned capability façades; Edge never selects `private` through the Data API.

Data Product closure intent admits allocation v3, v4 and v5 and forwards an explicitly requested version unchanged. Omitted policy remains Database-owned. Database #789 freezes v5 for new requests and rejects stale explicit versions; Worker #311 owns v5 compilation for Product/Waste allocation targets in either direction. Coordinate those deployments before v5 admission is enabled. Edge transport compatibility does not grant historical certificates current validity or upgrade their evidence.

## Stable Path Map

| Path group | Stability | Why it matters |
| --- | --- | --- |
| `contracts/lca-study/v1/**` and `docs/agents/lca-study-api-contract.md` | versioned contract only | P0 strict Study requests/responses, typed references and offline relationship checks; no Function entrypoint or enabled runtime |
| `supabase/functions/<name>/index.ts` | stable | default Edge Function entrypoint; baseline `pnpm check` includes every enabled `index.ts` root in bounded shared Deno graph batches |
| `supabase/functions/<name>/handler.ts` | stable | larger routes sometimes split real logic here while `index.ts` stays thin |
| `supabase/functions/portal_r0_hmac_verify_v1/**` and `_shared/portal_r0_*` | disposable | non-business EdgeOne Web Crypto/Supabase Deno interoperability fixture with R0-only HMAC, publishable-key, Redis, namespace, receipt, local-test, and live Preview deployment contracts |
| `supabase/functions/_shared/auth.ts` | stable | central claims-first JWT assurance, minimal principal, explicit fresh-user, and canonical invalid-bearer failure mapping |
| `supabase/functions/_shared/portal_hmac.ts`, `portal_redis_guard.ts`, and the Portal adapter in `redis_client.ts` | stable | Portal-only raw-body request verification, explicitly isolated provider credentials, Hybrid atomic replay/recovery/budget/concurrency/circuit admission, LCIA guard primitives, TTL lease cleanup, and hash-key cache behavior without unprefixed Redis fallback |
| `supabase/functions/_shared/portal_public_transport.ts` | stable | dedicated current-project publishable-key resolution, platform-only current-project URL, exact inbound/legacy-anon transport, Cookie rejection, and bounded raw-byte reader shared by signed Portal routes |
| `supabase/functions/_shared/portal_security_event.ts` and `portal_hybrid_security_event.ts` | stable | route-specific allowlisted exactly-once Portal events, correlation IDs, fixed rewrite/embedding outcome and bounded-latency fields, and the R2 bounded background logger boundary |
| `supabase/functions/_shared/portal_hybrid_contract.ts` and `portal_hybrid_repository.ts` | stable | strict R2 request/public candidate/Edge response DTOs and the publishable-only `api.portal_hybrid_search_v1` transport |
| `supabase/functions/_shared/portal_hybrid_deadline.ts` | stable | one absolute 25-second Edge handler-entry deadline with five seconds of BFF headroom, shared model/database AbortSignal, remaining-time operation caps, and non-blocking bounded cleanup |
| `supabase/functions/_shared/portal_hybrid_provider.ts`, `portal_hybrid_kernel.ts`, and `portal_openai_structured.ts` | stable | strict Portal-only OpenAI/SageMaker/AWS configuration plus non-stored, 256-token, none-reasoning, low-verbosity structured Responses parameters resolved after the kill switch; generic credentials stay isolated; raw rewriting has its own required model/none contract |
| `supabase/functions/_shared/command_runtime/**` | stable | request parsing, actor context, audit payload, and command-handler skeleton |
| `supabase/functions/_shared/commands/**` | stable | dataset, review, membership, notification, and profile command logic |
| `supabase/functions/_shared/db_rpc/**` | stable | thin wrappers over database RPC calls; SQL truth still lives in `database-engine` |
| `supabase/functions/_shared/openai_*.ts`, `hybrid_search_kernel.ts`, and `hybrid_query_utils.ts` | stable | shared abortable OpenAI/SageMaker and query-rewrite kernels used by AI-backed routes without sharing route authorization or database clients |
| `supabase/functions/_shared/ai_worker.ts` | stable | service-role adapter for versioned AI worker enqueue/read database façades |
| `supabase/functions/_shared/lca_*.ts` | stable | scope, snapshot, freshness, and shared storage-first/HTTP-fallback artifact fetch helpers (`lca_artifact_fetch.ts`) for LCA endpoints |
| `supabase/functions/_shared/tidas_package.ts` | stable | import, export, and diagnostics shaping for TIDAS package flows |
| `test/**` | stable | repo-level Deno tests for functions and shared modules |
| `scripts/**` | stable | exact environment contract, bounded Deno graph inventory, Node contracts, deploy contract, auth probe, and LCA smoke helper |
| `.tool-versions` | stable | exact standalone Deno version shared by local version managers and CI |
| `supabase/config.toml` | stable | local serve and remote edge deploy config; not database schema truth |
| `supabase/functions/deno.json` | stable | Deno config and import map used by local checks and scripted remote deploy bundling |
| `test.example.http` | stable | checked-in smoke request collection for local and remote routes |
| `docs/operations/batch-write-waf-and-pgmq-guidance.md` | stable | operational guidance for Cloudflare WAF false-positive scoping on authenticated `app_dataset_*` writes and `pgmq` backlog backpressure pacing |
| `.github/PULL_REQUEST_TEMPLATE/*.md` | stable | M2 branch-specific PR note shape for feature and promote flows |
| `.github/dependabot.yml` and `.github/workflows/ci.yml` | stable | bounded dependency discovery and the existing secretless canonical gate for runtime, contract, test, tooling and dependency changes; detailed scope and coverage limits live in the validation guide |

Auth-probe destination selection is local by default: unqualified URLs must be loopback, while remote URLs require explicit target selection. The generic HTTP env example leaves the remote destination empty. Probe target flags are mutually exclusive; a missing selected endpoint and invalid or credential-bearing URL fail before dispatch. This does not alter the explicitly selected maintainer deployment project refs.

## Shared browser preflight policy

Shared `corsHeaders` retains the existing public-origin and custom-header wildcard, explicitly lists `authorization` because it is not covered by the Fetch header wildcard, and advertises a 600-second preflight cache lifetime. This caches browser permission to send request headers, never a business response or an authenticated principal. Every later request still passes the route's method and actor checks; the CORS change does not advertise additional methods or enable cookie credentials.

## Raw Hybrid request admission

The shared Hybrid handler authenticates and parses before rejecting raw omitted/latest requests whose page or recall count exceeds 100, whose page-current cannot fit the RPC integer argument, or whose offset exceeds 2,147,483,647 row slots. Division checks the offset before multiplication; deep valid pages remain accepted. These failures return HTTP 400 before rewrite, embedding, client creation or RPC work. Matched-version and Open Data selectors retain their separate contracts. Database `22023` errors return HTTP 400, including errors from the legacy threshold-zero retry; other RPC errors retain HTTP 500.

Canonical dataset classification filters are accepted on all seven raw Hybrid routes as bounded `scope`/`code` entries with optional classification `system` and complete ancestor-code `path`. Invalid shapes, excessive bounds and elementary-flow scope on non-Flow routes are rejected before rewrite or embedding. The filter is forwarded unchanged; Database owns matching within one classification system, descendant semantics, recall, count and final version hydration. Model Hybrid uses the additive `hybrid_search_lifecyclemodels_filtered` RPC and forwards state/team context on both initial and threshold-zero calls; selected-team requests require a team before model work. Database #838 must precede this consumer rollout. Existing Process/Flow matched-version and Portal RPC boundaries remain unchanged.

## Branch Model In Practice

`tiangong-lca-edge-functions` is an M2 repo:

- Git `dev` is the daily integration trunk
- Git `main` is the promoted release line
- routine feature or fix PRs target `dev`
- promotion PRs target `main`
- `.github/PULL_REQUEST_TEMPLATE/feature-to-dev.md` and `promote-dev-to-main.md` encode the repo-level PR handoff shape

This means branch behavior is part of the repo contract, not just a GitHub UI preference.

## Auth And Deploy Architecture

The authoritative runtime/compiler is Deno `2.1.4` and the actual compiler reported by that runtime is TypeScript `5.6.2`. This matches Supabase CLI `3.5.0` -> Edge Runtime `1.80.0` -> Deno `2.1.4`, with each mapping bound to reviewed upstream source evidence. There is no npm TypeScript or format-plugin compiler sidecar. Exact Node `24.19.0` plus pnpm `11.24.0` remain only because the repository still needs the pinned Supabase CLI, non-mutating Prettier, and Node orchestration/contracts. The runner groups enabled function and test roots into batches of at most 200 for Deno graph checks. Canonical validation reports its actual inventory and Node/Deno test counts; the credentialed live Upstash test is opt-in and ignored by default.

Edge #379 removes the final identity-provider client, leaving AWS only for SageMaker Runtime. Edge #495 qualifies exact AWS SDK 3.1152.0, OpenAI 7.38.0, Supabase JS/Functions JS 2.118.0 and Deno Redis 0.42.0 plus explicitly reviewed Zod 4.6.7 on the unchanged runtime stack. All direct Supabase consumers match the mapped graph. Edge #361 keeps Functions JS declarations behind the mapped alias and rejects JSR, npm, HTTPS and alternative direct specifiers. HTTPS Upstash/Postgres and TIDAS SDK 0.4.1 remain unchanged. The separately owned #496 CLI 2.121.0 / default Edge Runtime 1.77.4 and Prettier 3.9.10 scope is normally composed with #495 in this candidate; combined local gates and both latest inventories passed, while hosted stack qualification remains pending. The unchanged SDK 0.4.1 package resolves its Zod dependency to 4.6.7 too; its Contact consumer is included in qualification. Redis packages remain only for Portal; the existing provider split preserves `get`/`eval`, Lua, timeout and error semantics. Actual installed-library tests cover wire serialization/auth, claims/JWKS, explicit fresh-user lookup and both Redis transports using only synthetic I/O.

The hosted local-stack harness keeps both the CLI prerequisite stack and standalone Kong/Edge slice on exclusively internal Docker networks. Owned host-loopback TCP relays provide the CLI/client access that internal Docker bridges do not publish, binding every connection to an inspected UUID label, fixed container ID and sole network/IP. They carry opaque bytes and preserve half-close/backpressure/abort; listener closure joins the existing strict resource cleanup proof. This is synthetic harness transport, not a product auth or deployment change.

The repo intentionally keeps gateway JWT verification off in its standard operator paths:

- local serve: `pnpm start`
- scripted remote deploys: `pnpm deploy:dev`, `pnpm deploy:main`

Both paths use `--no-verify-jwt`.

Edge #588 consolidates all live Supabase JS types, clients and error constructors behind `@supabase/supabase-js@2`, resolved by the same Functions import map as the retained Functions JS declaration alias. Qualification helpers already select that config; historical stack/source JSON fixtures remain immutable. The actual Redis provider also consumes its existing mapped alias. Exact selected versions and bypass rejection are owned by the existing toolchain contract; this import-identity correction changes no actor/service selection, domain protocol or deployment authority.

Scripted remote deploys also pass `supabase/functions/deno.json` as the Supabase CLI import map. Keep shared npm/jsr import mappings there so local `deno check` and server-side Supabase bundling use the same resolution contract.

The real auth boundary is therefore inside `supabase/functions/_shared/auth.ts`.

Supported runtime auth modes currently include:

- Supabase `JWT`, which defaults to verified claims/JWKS and returns `userId`, optional email, auth method, optional OAuth `clientId`, session ID, and verified claims in a minimal principal
- explicit `fresh_user` Supabase JWT assurance for `identity_login_sync`; it verifies claims first and then performs the online user lookup
- `SERVICE_API_KEY`
- Portal-only `portal-hmac-v1`, which is not a user identity or a substitute for route budgets

Non-JWT bearer values are sent only to Supabase claims verification and known invalid-token failures normalize to HTTP 401; status-0/network failures become 503, throttling remains 429, and upstream 5xx stays retryable. There is no password exchange, external bearer classifier, or generic Redis auth path. Redis remains entirely Portal-owned under `PORTAL_*`/`PORTAL_R0_*`. A remote MCP request carries the same Supabase access JWT that its resource server already verified; Edge treats MCP as another untrusted caller, runs `getClaims()` again, and forwards the verified actor and optional `client_id` to database authorization. Neither boundary stores an OAuth session or uses Redis for authentication. Downstream authorization consumes `AuthResult.principal`; the full Supabase `User` object is retained only for explicit `identity_login_sync` fresh assurance.

`scripts/probe-functions-auth.cjs` exists because gateway rejection and runtime-auth rejection are different operational failures.

## Current Function Families

`data_product_results` adds the opt-in `processes_one_impact_exact` public reader for 1–100 unique Process ID/version references and one explicit impact UUID. It resolves the current public package once, caps anonymous POST bodies at 256 KiB (`readBoundedJsonBody`), skips unused process metadata queries (and skips `fetchPreviewMetadata` whenever no impact refs are needed), and returns ordered `{id, version, status, value, unit}` rows. Exact mode never selects a different impact; absent revisions/categories/cells return `missing` with null value, while finite zero and negative results remain `available`. Inconsistent snapshot/query bindings fail with `published_lcia_projection_invalid`. The legacy selected/ranked/all-impact projections retain their existing contracts. Deploy this additive reader before the Published Processes consumer release; it does not enqueue Solver work.

### Command-style app and admin endpoints

These endpoints usually share the same runtime skeleton:

- `supabase/functions/app_dataset_*`
- `supabase/functions/app_review_*`
- `supabase/functions/app_team_*`
- `supabase/functions/app_user_*`
- `supabase/functions/admin_*`

The shared layers that matter most are:

- `supabase/functions/_shared/command_runtime/**`
- `supabase/functions/_shared/commands/**`
- `supabase/functions/_shared/db_rpc/**`

`app_dataset_submit_review` is the review-submission boundary. It accepts only the dataset identity, calls stable database command `cmd_review_submit`, and never starts, polls, or asserts a worker numerical Gate.

`admin_review_quality_diagnostic` is a JWT-authenticated Review Admin route with only `start` and `read` actions. The browser cannot submit Review IDs, Process IDs, or another scope; database RPCs derive the current pending-review scope, enforce Review Admin membership, reuse one active run, and project one or the latest report. Edge returns `clear`, `findings`, `not_evaluable`, and worker `failed` states as information and never translates them into assignment, approval, or rejection guards.

The retired review-submit Gate, coordinator, and job endpoints are not part of the deployed Edge surface. `app_worker_jobs` remains the authenticated task-center API for user-visible jobs; the operator-visible Review Admin diagnostic is read through its dedicated route rather than through generic task-center access.

Process create, create-version, and save-draft commands accept `modelVersion` only alongside `modelId`, validate the `NN.NN.NNN` form, and forward it unchanged as `p_model_version`. Omission remains the database-owned legacy fallback to the Process version; Edge never infers a LifecycleModel version or substitutes the latest Model. Save-draft additionally accepts one optional `expectedJsonOrdered` object; when present Edge calls only the database-owned `cmd_dataset_save_draft_guarded` facade with the complete expected before image and the unchanged model, rule-verification and audit context, and when omitted it sends the exact legacy `cmd_dataset_save_draft` arguments. A malformed or null before image fails in the strict request schema before dispatch, and a guarded conflict or unavailable guarded RPC is never retried and never falls back to the unguarded save. `app_dataset_save_draft_batch` extends this guarded owner-draft boundary to 1–25 unique `(table, id, version)` items across the six editable tables (`contacts`, `sources`, `unitgroups`, `flowproperties`, `flows`, `processes`, excluding `lifecyclemodels`) behind an 8 MiB bounded JSON body reader (`413 PAYLOAD_TOO_LARGE`), mandatory per-item `expectedJsonOrdered`, process-only `modelId`/`modelVersion` policy checks, and a single actor-scoped `api.cmd_dataset_save_draft_batch({ p_items, p_audit })` call that propagates `409 DATASET_BEFORE_CONTENT_CHANGED` with zero retry or fallback.

`app_data_product_commands` is the JWT-only command boundary for Data Product scope-closure checks and result-build requests. It forwards only user scope intent to actor-bound database RPCs; the database derives snapshot, policy, certificate, and artifact-lifecycle bindings. The shared data-product repository preserves the database-owned versioned check/issues/feed projections while explicitly allowlisting the closure-check public DTO, decoding its fixed-order artifact summaries, and recursively rejecting private locator or credential fields. For downloads, the strict public request requires exactly `closure_report_xlsx` or `closure_issue_manifest`, forwards that selector to the database's two-argument actor RPC, and signs only a matching ready, unexpired descriptor. Partition selectors are not part of this public endpoint. Signed URLs are capped at 900 seconds, reserve a clock-skew/signing safety budget before artifact expiry, and use the database-provided semantic filename. Owner-visible expiry maps to a stable `410`, while unavailable, unauthorized, deleted, unready, and integrity-invalid artifacts remain one opaque `404`. Unexpected RPC/PostgREST failures and every Storage signing throw, rejection, malformed result, or SDK error collapse to fixed locator-free `502` responses. The service client may see the private bucket/path solely for the signing step and never returns either field or source error details to the browser. Task feed visibility is database-owned ACL, not a consequence of task-center category or presenter metadata.

### Disposable Portal R0 interoperability route

`portal_r0_hmac_verify_v1` is a non-business, removable proof endpoint for one EdgeOne Preview signer. It accepts the public canonical path `/functions/v1/portal_r0_hmac_verify_v1` and the exact pinned-CLI stripped runtime path while always signing the public path. Raw request bytes, timestamp, 128-bit nonce, method, body hash, key ID, and current/previous HMAC key are verified before its dedicated publishable-key transport, Redis, or JSON. The sole valid body is `{"schemaVersion":"portal.r0-hmac-verify-request.v1"}` and success is the bounded `portal.r0-hmac-redis-receipt.v1` receipt.

The route reads only `PORTAL_R0_*` configuration plus the platform-owned `SUPABASE_PUBLISHABLE_KEYS` registry. Its namespace is `portal:r0:<fixture>:v1`; it cannot name Dev/Main/Production, and R0 never falls back to retained Portal or generic HMAC, publishable, Redis, provider, Supabase, or service variables. Nonce registration is exact `SET NX EX 120`, followed by the reviewed atomic budget/concurrency Lua primitive and synchronous lease cleanup. It has no cache, database, RPC, model, provider, repository, storage, business DTO, event, or logger surface. Every failure is a fixed locator-free receipt.

The generic deploy scripts reject R0. Both dedicated commands verify Main parent, project ref, nondefault/nonpersistent/no-data flags, branch name, Git branch, optional PR, and clean SHA from live CLI JSON. Deploy then requires `FUNCTIONS_DEPLOYED`, `ACTIVE_HEALTHY`, deploy acknowledgement, and future expiry within 24 hours. Cleanup uses its separate acknowledgement and intentionally ignores status, health, and past expiry after identity succeeds, so paused/unhealthy/failed branches still receive the fixed function-delete attempt; delete failure blocks. An absent target in a valid nonempty response is terminal. External cleanup is exact-key and temporary-secret only: the approved shared Upstash database, coordinated source token, and Dev/Main namespaces must remain untouched. Fixed messages never include metadata or tokens.

### Private Portal catalog search notifications

`dispatch_portal_index_notifications` drains leased Database outbox work on an authenticated scheduler POST. The scheduler secret authorizes a fixed dispatch operation with deployment-configured scope and destinations. The daemon binds its exact Portal data brand allowlist and canonical origin to the Database configuration and rechecks each lease before provider I/O. It uses only the platform-provided Supabase URL and a named current-project secret from its registry, with the service credential scoped to its fixed `api` RPC transport. It returns bounded outcome counts without identifiers, URLs, credentials, or provider response details.

The daemon generates only the four localized exact Process and Flow canonical URLs. IndexNow receives JSON add/update and withdrawal URLs, with distinct accepted and key-validation-pending receipts. Baidu ordinary submission receives newline-separated upserts. A receipt that identifies all rejected URLs and accounts for all remaining URLs retains the proved accepted locales. Baidu omits repeats from its success count, so a lower count blocks the event for review without acknowledging any new URL. Database applies durable provider holds when a provider reports rate or quota exhaustion, including when Baidu cannot attribute its count to individual URLs. The independent Baidu withdrawal lane verifies canonical GET returns HTTP 404 for each locale, and records per-locale proof under its lease for the withdrawal feed.

A separate read-only credential admits only the exact `GET /functions/v1/dispatch_portal_index_notifications/baidu-withdrawals.txt` route, or its pinned CLI stripped equivalent. Its single service RPC freshly excludes reactivated URLs and returns previously public, exact locale proofs. The output is bounded plain text with `no-store` and `noindex`. It carries private version, canonical origin and sorted brand headers so the Portal relay can verify deployment scope before serving the body. Portal invokes the feed with its dedicated credential and project publishable key. Baidu registration and search-engine indexing require separate evidence.

### Portal signed public LCIA route

`portal_data_product_results_v1` is an additive server-to-server route for the anonymous Portal BFF. It accepts exactly one raw JSON serialization over public `POST /functions/v1/portal_data_product_results_v1` and the exact `/portal_data_product_results_v1` path produced after pinned CLI `2.121.0` strips the public prefix. The raw bytes, body hash, timestamp, 128-bit nonce, method, and public function path are bound by `portal-hmac-v1`; the runtime pathname is never substituted into canonical bytes. Suffixes and cross-function paths fail. The verifier has one current key and an optional previous key only during rotation. Preview/dev and Production/main use separate keys, Redis databases, tokens, and `portal:<environment>:v1` namespaces.

After HMAC succeeds, transport validation reads only `PORTAL_SUPABASE_PUBLISHABLE_KEY`, proves the modern key is present in the platform-owned current-project `SUPABASE_PUBLISHABLE_KEYS` registry, binds database transport only to platform-injected `SUPABASE_URL`, requires an exact constant-time inbound `apikey` match, and rejects every Cookie. Hosted transport is HTTPS and rejects every Authorization. Pinned CLI `2.121.0` maps the matched publishable key into `sb-api-key` and does not inject Authorization; exact local `SUPABASE_URL=http://kong:8000` retains only the older-client exact `SUPABASE_ANON_KEY` Bearer compatibility after the trusted publishable key matches. User, service, and other Bearers fail before Redis. The same once-resolved dedicated key is passed to the public repository; generic and `REMOTE_*` key/URL precedence or indirect helper import is not available.

Redis atomically registers the nonce for 120 seconds and runs one Lua admission operation for minute/day budgets plus a TTL-backed concurrency lease. The Portal adapter reads only `PORTAL_REDIS_*` / `PORTAL_UPSTASH_REDIS_*` provider credentials and has no unprefixed fallback. LCIA keeps its independent 30-second lease. Hybrid uses a separate 35-second default, covering the 500 ms Redis budget, 25-second operation deadline, and five-second recovery margin. Missing configuration, timeout, malformed response, or provider outage fails closed before JSON, cache, or database work. The lease is released in `finally`; its TTL recovers an interrupted isolate and Lua reports only the recovered count. Public-result cache keys contain only the request body hash and expire in at most 60 seconds. Every admitted request rechecks the current Database result even on a cache hit, so revocation never waits for this TTL; Redis does not decide visibility or authorization.

The disposable Portal live-fixture runner may accept an external operator's Upstash exports under `UPSTASH_REDIS_REST_URL/TOKEN`, then maps them into one isolated child process as `PORTAL_UPSTASH_REDIS_URL/TOKEN`; these source names are not Edge runtime secrets. Long-lived Portal/EdgeOne application secrets remain Portal-prefixed with no fallback. The fixture derives one runtime-compatible test namespace by losslessly base36-encoding a CSPRNG UUIDv4 receipt printed before child startup. Concurrent runs therefore share no replay, budget, lease, cache, startup-cleanup, or final-cleanup key. Interrupted cleanup requires that retained non-secret run ID and deletes only the exact derived keys. Portal application code never loads the credential file.

The route then calls only `api.portal_get_published_lcia_values_v1` with explicit `Content-Profile: api` and the strictly validated dedicated publishable credential. It rejects `sb_secret_*`, JWT credentials, non-project keys, credential-bearing/non-HTTPS remote URLs, user context, service clients, artifacts, and locators. A successful response is the exact bounded `portal.published-lcia-page.v1` DTO. A missing publication is unavailable with zero rows, never numeric zero.

Every request resolves or generates one correlation UUID, returns it as `X-Portal-Correlation-Id`, and invokes exactly one non-blocking `portal.security-event.v1` logger. Its schema includes only route, correlation, mode, cache state, fixed HMAC/transport outcomes, fixed backend class, bounded latency/rows/status/error, current/previous key match, recovered-lease count, and the validated `PORTAL_LCIA_DEPLOYMENT_SHA` or `unknown`. It never falls back to the Hybrid or retired shared SHA. It has no fields for raw request/query, dataset UUIDs, nonce, key ID, body hash, Redis key, cache value, API key, secret, Cookie, or locator. Logger throws, rejections, and never-resolving promises do not change or delay responses.

### Portal signed public Hybrid route

`portal_hybrid_search_v1` is a separate R2 server-to-server route. It reuses the exact R1 HMAC/keyring/path and dedicated project-bound public-apikey/Cookie transport plus the shared OpenAI rewrite and SageMaker embedding kernels, but not the old Hybrid handler's credentials, authentication, service client, raw RPCs, request options, database response, or fallback. The extraction keeps all seven login Hybrid endpoints on their existing generic provider precedence and request/RPC/fallback/response semantics.

The strict signed request contains only schema version, Process/Flow kind, a 512-code-point/2048-byte control-free query, bounded lowercase public filters, and limit at most 20. Filter strings are trimmed and lowercased before their 128-code-point/1024-byte bounds and the transformed filter object receives the 4096-byte aggregate bound, so Unicode lowercase expansion cannot bypass the contract. It has no cursor, state, actor, team, data source, model, weight, threshold, embedding, visitor hash, or notes. HMAC and exact public transport finish before the default-off `PORTAL_HYBRID_ENABLED` switch. Exact false or unset returns before Redis, JSON, OpenAI, SageMaker/AWS, or database configuration is read. Only after exact true does the route require one complete, format-checked `PORTAL_OPENAI_*` / `PORTAL_SAGEMAKER_*` / `PORTAL_AWS_*` configuration and construct the current-project public repository; missing, partial, malformed, unsafe, generic-only, or cross-project key/URL configuration fails before Redis or cost work. The Provider object is then passed explicitly to Portal-only shared kernels. Nonce, independent minute/day budgets, a TTL concurrency lease, and circuit state then finish before JSON or cost work. Redis/guard, budget, concurrency, disabled, circuit, timeout, upstream, and contract failures return fixed locator-free codes. Edge never calls a lexical fallback; the Portal BFF owns that behavior through the separate R1 public façade.

After HMAC/transport, the route calls one Hybrid-only atomic begin script. Within Redis it registers the nonce and rejects replay first, removes expired leases before reading budget/concurrency state, performs minute/day budget checks, decides concurrency and acquires the TTL lease, then checks circuit-open last. This is the existing atomic guard's recovery/concurrency order, now in the same call as replay and circuit. An admitted open circuit still returns its lease for existing cleanup. Only admitted closed results reach JSON/schema validation and the separate hash-only model-cache read, so cache faults cannot displace invalid-request precedence and no provider starts before the full guard. On a valid model-cache miss, the route completes and validates the provider-explicit OpenAI rewrite before passing only normalized `semantic_query_en` to SageMaker, using the same operation signal inherited from the absolute deadline. A rejected, malformed, empty, oversized, or timed-out rewrite starts neither embedding nor database work; an active failure cancels downstream work before response and lease release. Rewrite output supplies the model-generated interpretation and bounded aliases; the original query in any language is always retained in full-text request terms, with case-insensitive deduplication. The English-query embedding remains exactly 1024-dimensional. Database work waits for both calls, then starts concurrently with the validated model-cache write so those independent network operations do not accumulate serially. The two settled outcomes are inspected before a Database rejection event is sanitized, retaining observable cache-write failure without serializing the success path. The model cache uses `portal.hybrid-model-cache.v2` under the separate `portal_hybrid_english_v2` keyspace plus the signed body hash, never reads old raw-query cache keys, and expires in at most 60 seconds. It contains only bounded model-generated interpretation terms plus the vector. It does not contain the raw user query or any database candidates, so every successful request still calls only `api.portal_hybrid_search_v1` with explicit `Content-Profile: api` and the once-resolved publishable credential. The database owns unioned public scope, stable ranking, public-card hydration, fingerprint, and evidence. Edge validates the exact public DTO, including exhaustive reference, functional-unit, technology, source/license, and public-quality context, adds only `source=model_generated`/`advisory=true` interpretation, and rejects missing/malformed context, raw/private/locator fields, negative distance, evidence drift, duplicate candidates, or more than 20 items.

One absolute 25-second Edge deadline starts at handler entry, retaining five seconds of headroom before the Portal BFF's 30-second deadline, and caps raw-body/HMAC work plus every awaited Redis, OpenAI, SageMaker, public PostgREST, cache-write, circuit-record/reset, and final-response step to its remaining budget. OpenAI, SageMaker, and PostgREST share the deadline's AbortSignal. No operation that resolves after expiry can start downstream model/database work or turn a timed-out request into HTTP 200. The 35-second Hybrid lease includes Redis plus five-second interrupted-cleanup recovery headroom. Lease release and owned-client close run as bounded detached cleanup and never delay the response. The route sanitizes its final allowlisted `portal.hybrid-security-event.v1`, using only the validated `PORTAL_HYBRID_DEPLOYMENT_SHA` or `unknown`, fixed rewrite/embedding outcomes, and nullable bounded per-stage latency, performs the last deadline decision, and only then schedules exactly one logger invocation in a later macrotask. Success marks both provider stages `succeeded`, cache hits mark both `cache_hit`, rewrite failure leaves embedding `not_called`, while later failure preserves the completed rewrite outcome, and shared-deadline expiry marks pending stages `aborted`. It never falls back to the LCIA or retired shared SHA. Supabase receives the bounded delivery promise through `EdgeRuntime.waitUntil`; local and test runtimes use the same handled macrotask without joining it to the handler promise. Logger throws, rejections, and never-settling promises are absorbed within a fixed delivery window, while the emitted status and error code always describe the actual final response. The event has no query, terms, embedding, model name, endpoint, provider error, identifiers, credentials, Redis data, or locators. The route returns the same correlation UUID in its response and exposes no wildcard CORS header. Correct semantic completion is the release criterion; latency remains observed for subsequent optimization. Live database integration stays deferred until the matching database-engine façade is present in the selected non-production environment.

### Search, embedding, and AI-backed routes

Portal wire V2 adds query-bound group continuation to the existing signed endpoint without changing HMAC, admission, 25-second deadline or publication authority. It consumes only the public V2 Database page: at most 20 best-version representatives plus all exact `versionGroups` members from the two 200-candidate branches. Cache namespace `portal_hybrid_english_query_v3` binds only query/kind/provider identity and retains the existing 60-second model-only lifetime; every page rechecks Database visibility. A missing continuation cache is an explicit restart, not another model call or a silent change of retrieval identity. V1 requests still use the V1 Database/response.

Process/Flow optionally negotiate `version_scope=matched`. That path requires the verified authentication principal's `authMethod=supabase_jwt` before client creation or models; a service-key success plus an unverified JWT-shaped header is not user authentication. It uses only the exact-version V2 RPCs with a fixed 200 budget, forwards state/team context, and returns an explicit `versionScope=matched` acknowledgement even for empty data. A selected-team `te` request without a team fails before model work; an optional public `tg`/`co` institution team is preserved. Process accepts only the reviewed dataset-type enum, while Flow validates its type, input-direction, and bounded classification filters before model work. The Database V2 RPC owns threshold fallback in the same matched-mode Edge call. Omitted and explicit `latest` Process/Flow requests retain the legacy RPC parameter contract and one Edge-owned empty-result retry at threshold zero; matched-only visibility/type parameters never reach those legacy RPCs. Foundation routes, source embedding models and generic provider configuration remain compatible. The new bounded term selector preserves any-language raw query plus interleaved English/Chinese aliases; the legacy term selector is unchanged. Portal V2 validates both within-group version ordering and cross-group representative order (score descending, dataset UUID ascending, version descending) before returning ranked results.

The authenticated example scope is `data_source=ex`. All seven routes require a verified Supabase JWT before model or RPC work, preserve that JWT for database authorization, and normalize the state filter to `-1`. Conflicting state filters fail before model calls. Process/Flow support both latest and matched modes; legacy RPC signatures remain unchanged. The database fixes example visibility independently of request parameters. Portal and existing open-data scopes retain their current publication rules.

These routes cluster around:

- `flow_hybrid_search`
- `process_hybrid_search`
- `lifecyclemodel_hybrid_search`
- `contact_hybrid_search`
- `flowproperty_hybrid_search`
- `source_hybrid_search`
- `unitgroup_hybrid_search`
- `ai_suggest`
- `embedding_ft`
- `webhook_*_embedding_ft`
- `process_dataset_extraction_jobs`

Important shared helpers:

- `supabase/functions/_shared/ai_worker.ts`
- `supabase/functions/_shared/openai_chat.ts`
- `supabase/functions/_shared/openai_structured.ts`
- `supabase/functions/_shared/hybrid_query_utils.ts`
- `supabase/functions/_shared/hybrid_search_handler.ts`
- `supabase/functions/_shared/foundation_dataset_extraction.ts`
- `supabase/functions/_shared/dataset_extraction_worker.ts`
- `supabase/functions/_shared/embedding_ft_job.ts`
- `supabase/functions/_shared/embedding_ft_postgres.ts`
- `supabase/functions/_shared/embedding_ft_queue.ts`
- `supabase/functions/_shared/embedding_vector.ts`

All seven Hybrid endpoints are thin route configurations over one shared handler. It owns runtime authentication, deterministic query-rewrite prompts, 1024-dimensional SageMaker validation, JWT preservation for `my`/`te`, response shape, and redacted stage-timing logs that contain no query, vector, or result identifiers. Every route forwards one `lexical_weight` plus `semantic_weight`; no second lexical request control exists. The four foundation routes forward their reviewed optional `state_code_filter` and `team_id_filter` fields and retain Edge-owned threshold retry. Process/Flow matched mode instead calls its exact-version V2 RPC, forwards state/team context plus the reviewed entity filters, and delegates threshold fallback to that single Database call. Team authorization, adaptive exact/HNSW routing, and candidate hydration remain database-owned. The four foundation datasets use deterministic English-heading Markdown extractors and the compact database-owned extraction queue; missing id/version pairs are acknowledged as stale no-ops, while invalid entity/table combinations are terminal failures. The `embedding_ft` worker accepts canonical PostgreSQL UUID text, including imported dataset identities whose version or variant bits are not RFC-classified, because the database owns those identifiers. It accepts only seven reviewed dataset tables and nine unique schema-qualified function targets: `api.flows_embedding_ft_input`, `private.flows_derivative_rebuild_embedding_input`, `api.processes_embedding_ft_input`, `private.processes_derivative_rebuild_embedding_input`, `api.lifecyclemodels_embedding_ft_input`, `api.contacts_embedding_ft_input`, `api.flowproperties_embedding_ft_input`, `api.sources_embedding_ft_input`, and `api.unitgroups_embedding_ft_input`. Request-provided SQL identifiers are never an open dynamic target surface.

The queue message `schema` identifies the source table and remains `public` for every supported job. It is independent of the reviewed function target schema: seven normal input helpers are in `api`, while the two guarded derivative helpers remain in `private`. The SQL builder quotes each function schema/name and source table schema/name separately; schema relocation never authorizes a request-supplied target or a public compatibility alias.

Each `embedding_ft` Edge isolate processes one `SERVICE_API_KEY`-authenticated batch (`1..50` jobs) sequentially, so its Postgres.js client is intentionally capped at one connection, closes after 20 idle seconds, and has a 300-second maximum lifetime; each request registers a reject-on-`beforeunload` watcher and removes the listener in `finally`. The `embedding-ft-edge` application name makes aggregate connection evidence auditable without exposing row identities. A wider default pool or an unbounded idle lifetime can multiply retained connections across isolates and must not be used to accelerate database-owned queue backfill. `embedding_ft_local` fails closed outside explicit loopback local runs (`EMBEDDING_FT_LOCAL_ENABLED=true`) and enforces `SERVICE_API_KEY` plus the same allowlisted job/SQL contract; retired `antchain_*` functions are removed from `supabase/functions/`, and `scripts/deploy-function.cjs` blocks `portal_r0_hmac_verify_v1`, `embedding_ft_local`, and `antchain_*`.

The hosted and loopback FT consumers first match an active `embedding_jobs` claim to the message ID and all routing fields. The database dispatches the original message with its ID. Neither the extra rebuild metadata nor a service key alone identifies a claim. Before acknowledging or deferring, the consumer locks that same queue row and checks its target and observed `xmin`. Another claim or a change to the stored visibility timestamp invalidates the observation. The initial read requires an unexpired visibility window. If that window lapses during inference, the original worker can still finish while the row is unchanged. Waiting for the window to expire does not establish that work has stopped. The scheduler supplies no attempt token, so this comparison covers changes after the initial read. It cannot detect a delayed request that first arrives during a later claim of the same message.

For a proposed write the worker locks the dataset row before the message, in the same order as guarded rebuild admission. A missing target skips the write. The vector update and a confirmed single-message deletion share one transaction. An unsuccessful deletion rolls back the update. A timeout may defer only the same observed delivery. Deferred work stays in the queue. Batch HTTP success and a completed stale job do not demonstrate a new vector. An interrupted client may miss the commit outcome, so inspect both the actual row and the message before any retry.

Both embedding workers hash the exact UTF-8 text sent for inference. At writeback the conditional update checks ID, version and the current digest from the same allowlisted SQL function, including the two functions that read accepted rebuild proposals. No database lock spans inference. Missing or changed input yields a zero-row acknowledgement. A later projection must still have its own delivery. This check cannot repair earlier stale vectors or coordinate a change of model.

Flow, Process and LifecycleModel extraction reads the current ordered body and PostgreSQL row version in one PostgREST query. Both the queue worker and the three compatibility Webhooks apply deterministic output to the exact ID, dataset version and observed `xmin`. A concurrent edit or metadata update causes a fresh read; sustained contention leaves a queue delivery available for its existing retry policy. The Webhooks use only the event identity. The worker acknowledges only its claimed message IDs and counts actual removals.

Deploy the guarded worker and all three compatibility Webhooks on the predecessor database first. Drain executions of the previous binaries and replay any version touched during that overlap through the guarded handler before switching the five database triggers. The compatibility endpoints remain available for delayed pg_net requests. Rollback of the database producer is compatible with these guarded consumers.

The three legacy OpenAI summary webhooks and the generic non-FT embedding worker are retired from the source inventory. The deterministic `webhook_*_embedding_ft` and `embedding_ft` routes remain active and covered by the default validation baseline.

`ai_suggest` is an authenticated asynchronous adapter, not a model runtime. It accepts legacy Process/Flow TIDAS JSON requests, enforces the 2 MiB Edge limit and matching dataset root, and calls the service-only `svc_ai_tidas_suggestion_enqueue/read` database façades. Its public projection contains only requester-scoped job state and the versioned result; queue payloads, lease fields, diagnostics, and provider errors stay private. The database owns durable `worker_jobs`, while the generic Rust `ai-worker` owns rule loading and OpenAI-compatible provider calls. LangGraph is not on this path.

### Historical replacement reads

`lca_results` accepts `download=true` alongside an original `result_id`. The authenticated projection must resolve a different, completed historical replacement. The handler downloads only its verified `hdf5:v1` object from the configured project private `lca_results` bucket, validates its byte count and SHA256, rechecks the original binding and returns attachment bytes with `no-store`. There is no HTTP fallback. Reads are capped at 512 MiB per object.

`lca_query_results` accepts an explicit `original_result_id`, `allow_fallback=false` and one existing query mode. Only an authorized replacement `lca.solve_all_unit` result may use this branch. Its snapshot metadata, ordered axes, query index, bundle manifest and compressed chunks retain their historical identities. Snapshot objects remain within that snapshot directory. Bundle objects remain within the bound legacy job and content digest directory. The response includes `historical=true`, original and replacement identities, `fallback_used=false` and axis entries with values. `process_all_impacts` requires a unique `process_id` and optional `process_version`. `processes_one_impact` requires a unique `impact_id`. Other filters are rejected. Missing, withdrawn or changed bindings fail closed. This branch cannot queue work, modify policy evidence or confer new-compute eligibility.

### LCA async job and result routes

This cluster includes:

- `lca_solve`
- `lca_jobs`
- `lca_results`
- `lca_query_results`
- `lca_contribution_path`
- `lca_contribution_path_result`

The JWT-authenticated `lca_jobs` and `lca_results` routes use the caller-scoped Database projections. When the projection reports `LCA_CORRECTION_STALE` with status 409, the direct lookup returns HTTP 409 with only the fixed error code. Clients must not infer a current result from a stale binding. Null projections remain hidden as 404 and other lookup failures remain 500. This contract does not redirect snapshot-scoped queries, package downloads or cache entries.

Shared scope logic lives in:

- `supabase/functions/_shared/lca_process_scope.ts`
- `supabase/functions/_shared/lca_snapshot_scope.ts`

`supabase/functions/_shared/worker_jobs_cutover.ts` owns the handoff from Edge runtime requests to database-owned `worker_jobs`, while `lca_snapshot_capabilities.ts` and `lca_snapshot_build_queue.ts` consume the service-only snapshot read/enqueue façades. The default path enqueues `lca.solve_one`, `lca.solve_all_unit`, `lca.build_snapshot`, and `lca.contribution_path` through `svc_lca_*`/`svc_worker_*` capability RPCs without directly reading or writing internal job, cache, result, or snapshot relations. Setting `LCA_WORKER_JOBS_ENABLED=false` or `WORKER_JOBS_CUTOVER_ENABLED=false` disables new LCA worker submissions and fails closed with `legacy_queue_disabled`; it must not fall back to legacy `lca_enqueue_job`. Edge still owns auth and request normalization only; `database-engine` owns persistence and `tiangong-lca-worker` owns execution.

The public `scope` field on solve, result-query, and contribution-path requests selects a database snapshot family; it is not a deployment-environment label or an arbitrary cache namespace. Edge defaults an omitted or blank value to `full_library`, accepts `data_product` as the only alternate value, rejects every other value before snapshot lookup or enqueue, and carries the same canonical value through candidate lookup, request hashing, cached-job enqueue, and snapshot-build enqueue.

The named `public_plus_owner_draft` calculation scope is a distinct versioned snapshot family. Edge freezes the authenticated actor and exact public-state-100 plus owner-state-0 predicate in a manifest and SHA-256. `team_id` and `review_id` remain collaboration workflow metadata and do not remove an actor-owned state-zero process or flow from the v2 scope; the legacy v1 manifest retains its original null-team/null-review meaning through a different manifest hash. That scope manifest applies only to processes and flows. LCIA method/factor truth is bound separately to the reviewed frontend static-cache manifest: Edge embeds the exact manifest bytes, raw SHA-256, path, and release hashes, but never accepts a client URL, path, or hash; the worker resolves the base URL from trusted configuration. Worker execution must independently enforce request/snapshot v2 and return exact `lca.calculation_evidence.v2` with all four source hashes and a non-empty 25-row `exchange_method_pair` coverage matrix. Every method identity and artifact locator must match the reviewed manifest, every row must have the same pair cardinality, aggregate counts must equal the row sums, and v2 gap-artifact record counts must equal all unmatched, invalid, and unsupported-direction pairs. Solve, query, and contribution-path routes reject v1 database/union evidence, missing evidence, and any source, identity, cardinality, count, status, or artifact drift before returning numeric values. `validateLcaCalculationEvidence` / `rejectFatalLciaCoverageGaps` also separates fatal LCIA factor-coverage gaps (`unsupported_direction > 0` → `lcia_factor_coverage_unsupported_direction`; `invalid > 0` → `lcia_factor_coverage_invalid_amount`) from normal uncharacterized elementary flows (`unmatched > 0` with `unsupported_direction === 0` and `invalid === 0`), blocking fatal gaps while keeping `lcia.method_factor_coverage.contract.v3` wire-compatible. Missing characterization factors are never represented as complete zero impact; raw private-storage gap URLs remain immutable evidence locators rather than browser download links.

### Public numerical Process eligibility

Published numerical Process eligibility is exactly state `100`. The reserved publication segment `101..199` grants no numerical eligibility, and the published derived Result state `120` is never a root, provider, demand target, or matrix axis. `_shared/lca_snapshot_scope.ts` owns `PUBLIC_NUMERICAL_PROCESS_STATES` and the `NUMERICAL_SNAPSHOT_POLICY_VERSION` marker (`public-numerical-state-100-excluding-result-120:v1`), whose literal is owned by Worker `solver_worker::NUMERICAL_SNAPSHOT_POLICY_VERSION`. Edge uses that marker for snapshot lookup identity, request-hash identity, and stored ready evidence admission: it is not a request field, and Worker records the field `numerical_policy_version` in its own snapshot build config. Edge does not restate Database or Worker eligibility-predicate versions that it does not consume. `DEFAULT_PUBLISHED_PROCESS_STATES` survives only so already deployed `100..199`-shaped filters still parse and can be named by `isRetiredNumericalStateArgument` as filters that must never be reused for a new calculation.

Every Edge snapshot producer — `current_user`, `open_data`, `all_data`, `public_plus_owner_draft` — builds a filter whose `process_states` is exactly `[100]`, and every one of them still carries an explicit owner clause. The non-versioned `current_user`/`open_data`/`all_data` filters send `include_user_id` without `include_user_state_codes`; Worker materializes those as `state_code = 100 OR (user_id = actor AND state_code = 0)`, so `buildSnapshotVisibilityOrExpression` must bind the owner branch to an explicit owner state code rather than an owner-all-states branch. `_shared/lca_process_scope.ts` applies the same rule to root and demand admission: `open_data` admits only exact `100`; `all_data` admits exact `100` plus the actor's own state-`0` draft; `current_user` keeps its own "only the actor's own Process" rule and, within it, admits the actor's numerically eligible `100` row or own state-`0` draft. Owner identity is a visibility fact and never numerical eligibility, so a state-`120` row owned by the requesting actor is rejected exactly like a foreign one, and the review state `20` stays reachable only through its existing dedicated Review Admin quality diagnostic. When the rejected row is the published Result state, `validateProcessEntriesInDataScope` returns the locatable `published_result_process_is_not_a_numerical_input` reason, aligned with the Worker rejection vocabulary, instead of a generic scope error; foreign owner drafts keep their existing generic error.

The v2 `public_plus_owner_draft` scope manifest keeps its agreed semantics: it admits exactly public state `100` plus every actor-owned state-`0` row irrespective of `team_id`/`review_id` workflow metadata, and rejects `120` and every other owner state.

`rejectNonNumericalSnapshotProcessFilter` validates the **raw stored** `processFilter`, not a normalized one, because `parseSnapshotProcessFilter` is lossy: an absent, non-array, or empty state list becomes `[]`, which a normalized check would admit as numerical. It therefore requires an object, an explicit boolean `all_states: false`, and a non-empty integer-array `process_states`, and fails closed with `snapshot_process_filter_missing`, `snapshot_process_filter_malformed`, or `snapshot_process_states_missing` otherwise. It then rejects `all_states: true`, state `120`, the review-diagnostic state `20`, the retired `100..199` membership, and any other non-`100` published state. The JSON array form is the only accepted state-list shape because both writers of `private.lca_network_snapshots` — Worker `snapshot_builder` and the Database `api.svc_lca_snapshot_build_enqueue` draft insert — write arrays; the comma-separated string form belongs to the Worker payload contract and is not accepted here.

### Stored-snapshot evidence contract

A stored ready snapshot backs a new calculation only when it declares the current numerical policy. This is an explicit cross-repo contract over the existing transport, not a Database field or RPC change:

- **Worker #289 (producer, assigned separately):** `upsert_snapshot_artifact_row` writes `numerical_policy_version` into the server-authored **`ready`** `private.lca_network_snapshots.process_filter` object, with the same literal it records in the artifact's `SnapshotBuildConfig`. `api.svc_lca_snapshot_candidates` already returns `processFilter` verbatim, so no new Database field or RPC is required.
- **Edge (consumer, implemented):** the marker read from that existing object field decides whether a stored ready snapshot may back a new calculation.

Two validators keep the two questions separate. `rejectNonNumericalSnapshotProcessFilter` asks "is this proposed filter numerically shaped?" and never requires a marker, because a proposed filter may carry one without proving anything about any stored row. `rejectNonCurrentSnapshotEvidence` asks "does this already-persisted ready snapshot carry current policy evidence?" and requires the marker to be present and current, then applies the filter check. A missing marker (`snapshot_numerical_policy_version_missing`) or a retired one (`snapshot_numerical_policy_version_not_current`) fails closed, and a marker is never inferred from a `100`-shaped `process_states` list — an older owner-all-states filter also stored `process_states: [100]`, which is exactly the regression this keeps closed.

`evaluateSnapshotEvidenceForNewCalculation` applies that decision to a candidate row and also requires a ready artifact URL, so a `draft` enqueue-time row (which stores `coalesce(p_process_filter,'{}')` and can never carry the marker) cannot authorize a ready build. `_shared/lca_snapshot_scope_db.ts` wraps it in the three resolution forms the read paths use, and every one of them returns the accepted candidate only after the decision passes:

- `verifySnapshotEvidenceForNewCalculation` — the explicit-snapshot branch. One candidate lookup returns the accepted row, an absent row reports `matches: false` so callers keep their existing `snapshot_not_ready` handling, and a present-but-non-current row reports the locatable `409` reason.
- `resolveLatestSnapshotForNewCalculation` — the no-user latest-snapshot fallback. It owns the whole fallback, so the snapshot id cannot be observed before the decision passes.
- the per-candidate re-check inside the actor-scoped lookup loop, layered under the `buildSnapshotContainsFilter` containment request.

Callers must reach one of these **before** any cached-result return or enqueue. `test/lca_snapshot_scope_db_test.ts` proves the decisions by calling the helpers with controlled candidate rows; `test/lca_snapshot_evidence_gate_test.ts` only asserts that each entrypoint is wired to them and does not read a latest candidate itself, and it does not prove runtime control flow.

Edge writes the marker in exactly two places: `buildSnapshotContainsFilter`, so `svc_lca_snapshot_candidates` skips pre-policy rows, and the snapshot build request hash. It is deliberately **not** added to `buildSnapshotBuildPayloadFields`, because Worker does not accept it as a caller-supplied payload field. The stored marker the evidence gate consumes is authored by Worker at upsert time, never by Edge.

Historical artifact reads and administrative routes never call the evidence gate, so pre-policy snapshots and their artifacts stay readable. Reading history and accepting an old snapshot as the basis of a new calculation are separate decisions, and only the second one is gated.

Rollout dependency: deploy the compatible Worker producer and build new `ready` snapshots before enabling the Edge consumer gate in an environment. A `ready` snapshot that predates the producer carries no marker and fails closed on all three LCA read paths, so the gate must not be enabled ahead of the producer and its snapshot rebuild.

Support datasets are unaffected: flows, flowproperties, unitgroups, sources, contacts, and lifecyclemodels keep their own state rules, and the TIDAS package export open-data range stays a support-dataset rule rather than a numerical one.

`lca_query_results` keeps historical `all-unit-query:v1` matrix reads and consumes `all-unit-query:v2` as a bounded index over Calculation Bundle LCIA chunks. The v2 path verifies the persisted query-index size and SHA-256, keeps child paths inside the referenced bundle, and validates each downloaded gzip chunk's size, SHA-256, process range, record count, method identity, ordering, and finite values before returning a row or hotspot projection. It loads only the covering chunks for selected queries and processes full-hotspot chunks sequentially instead of rebuilding the removed full H matrix. Query-reader task, calculation and method IDs are opaque nonempty strings; the reader imposes no UUID version/variant requirement. Persisted query-index digests bind the full document, including its task and bundle references; snapshot equality and exact method/version axis membership remain required.

For `process_all_impacts`, callers requesting one reference flow must send `allow_fallback: false`. The query returns the all-unit scores, result ID and computation time without reading single-solve history. This gives the same unit basis as `processes_one_impact`. When the flag is true or omitted, the legacy preference for an equally recent or newer single solve is retained. Its amount scales the verified unit row. A zero amount stays zero. Non-finite products fail with `non_finite_process_impact` instead of producing null values. An explicitly supplied non-boolean flag returns `invalid_allow_fallback`.

Data Product package preview shares that strict v1/v2 artifact reader. Historical v1 packages retain inline-matrix compatibility; current v2 packages verify the durable query-index size and SHA-256 and read only the LCIA chunks covering the requested result page and selected impact category. Package preview must not require an inline `h_matrix` from v2 or reconstruct the complete result matrix in Edge.

### TIDAS package flows

This cluster includes:

- `import_tidas_package`
- `export_tidas_package`
- `tidas_package_jobs`

Shared behavior lives in:

- `supabase/functions/_shared/tidas_package.ts`
- `supabase/functions/_shared/redis_client.ts`

The default TIDAS package path uses the four `svc_tidas_package_*` façades for export enqueue, import prepare, import enqueue, and job/artifact projection. Edge shapes upload/download responses but does not directly read or mutate package cache, artifact, or worker relations. Setting `TIDAS_PACKAGE_WORKER_JOBS_ENABLED=false` or `WORKER_JOBS_CUTOVER_ENABLED=false` disables new package worker submissions and fails closed with `LEGACY_QUEUE_DISABLED`; it must not fall back to legacy `lca_package_enqueue_job`. The database preserves compatibility identifiers, canonical worker lifecycle, DTOs, and deleted/expired artifact semantics.

### LCI/LCIA release control plane

`app_lca_release_commands` is the authenticated control-plane boundary for deterministic LCI/LCIA releases. It accepts only a verified Supabase user access JWT. Interactive CLI callers obtain that JWT through their client-local OAuth session; an approved headless orchestrator may inject a separately verified short-lived actor token. There is no TianGong User API-key exchange. Database RPCs re-evaluate the current account's `data_product_manager` role for prepare, approval, publish, readback verification, unpublish, private reads, and Calculation Bundle reads.

The artifact path deliberately has two identities. Actor-bound RPCs authorize the requested release and bind its exact publish-plan hash. The Edge service client then creates retryable signed uploads under a server-derived private object key; upsert is confined to that content-addressed release/plan/profile/format/hash identity. It downloads each of the four TIDAS/ILCD profile ZIPs, verifies byte size and SHA-256, repeats the actor-bound role check, and invokes the service-only finalize RPC. Release clients never receive the Supabase secret/service-role key and cannot select a storage bucket or object key.

Calculation Bundle reads follow the same projection rule. The database returns only the manager-authorized immutable bundle ref and role-bound product download descriptors. Edge accepts historical `tiangong.calculation-bundle.v1` and current `tiangong.calculation-bundle.v2`, downloads the private manifest, verifies its exact size and SHA-256 plus exact durable-schema/content-hash/artifact-count binding, rejects unsafe child paths, and returns short-lived signed URLs for preview shards. It separately validates and signs the fixed LCIA XLSX/CSV, LCI Parquet/CSV, and whole-bundle audit roles with semantic filenames. Raw Worker object URLs and storage locators are never browser download contracts.

`lca_release_results` exposes current or superseded public release metadata, source-Process-to-Model/Result identity projections, and signed artifact downloads without requiring a session. Process projections bind an exact Process UUID/version and return no storage locator. A matching Supabase project publishable key, including the configured legacy anon key, may appear as a Bearer credential on ordinary browser-client requests and remains a public read rather than actor authentication. Any other Authorization header must authenticate successfully, and private release reads remain subject to the database projection's manager check. The endpoint never signs an object until the database returns an authorized bucket/object-key projection. It resolves the authoritative release version and profile before signing, returns a server-derived `downloadFilename`, and binds that same semantic filename into the signed URL rather than exposing the content-addressed object name to browser downloads.

## Database Boundary

This repo consumes database truth but does not own it.

`app_review_contact_activate` is the authenticated Review Member command for initial profile creation and later version creation. Edge forces the Contact ownership reference to the submitted Contact identity, runs the TIDAS SDK rule validator, and forwards one idempotent command to the database-owned atomic activation RPC. Database truth controls membership, current-binding fencing, open publication, and optional rebinding; this route does not alter generic Contact-list behavior.

Typical signs the task also belongs in `database-engine`:

- a route depends on a missing RPC such as `worker_enqueue_job`
- command wrappers need new SQL contract or policy behavior
- published-state or `state_code` semantics changed

Fix the runtime here. Fix schema truth there.

## Validation Hotspots

The widest fan-out changes usually touch:

1. `_shared/auth.ts`
2. `_shared/command_runtime/**`
3. `_shared/db_rpc/**`
4. `_shared/openai_*.ts`
5. `scripts/deno-check-all.cjs`
6. `scripts/probe-functions-auth.cjs`

If one of those changes, assume more than one function family is affected.

## Common Misreads

- GitHub default branch `main` is not the daily trunk
- `supabase/config.toml` does not own database schema truth
- `--no-verify-jwt` does not remove runtime auth requirements
- a merged child PR does not finish workspace delivery

## Local Docpact Push Gate

This repository has a versioned local `pre-push` hook under `.githooks/pre-push` that delegates to `scripts/docpact-gate.sh` and then runs non-mutating `pnpm lint` plus canonical `pnpm check`. The hook aborts if the lint step changes the working tree, so generated formatting changes must be reviewed and committed before push. The gate resolves the CLI through `scripts/docpact`, so local agent shells do not need bare `docpact` on `PATH`. The hook is the local guard for docpact config validation, enforced doc-governance linting, and the complete Edge Function type/behavior gate. The GitHub `CI` workflow reuses the canonical commands for narrowly scoped dependency-input PRs and manual dispatch, without deployment authority.

Package enqueue accepts optional `import_policy=root_closure_v2`, dispatches it to `svc_tidas_package_import_enqueue_v2`, and rejects unknown policies before RPC. Omission keeps legacy enqueue. Status reads use owner-scoped `svc_tidas_package_read_v2`; `import_progress` contains committed receipt counts. `import_details` uses the existing artifact lifecycle/signing path; Edge performs no dataset validation.

## Explicit query-rewrite model configuration

Raw Hybrid rewriting reads required `HYBRID_OPENAI_CHAT_MODEL` at call time and sends explicit reasoning `none`. Portal keeps required `PORTAL_OPENAI_CHAT_MODEL` and isolated provider credentials with its existing none/non-stored/low/256 contract. The production upgrade target for both is `gpt-6-luna`; this is operator configuration, not a code fallback. `_shared/openai_model.ts` validates explicit model inputs before provider construction. Generic translation retains required `OPENAI_CHAT_MODEL` or its existing explicit caller model and is not silently migrated by the search setting.

Portal V1 and V2 hashes now bind provider identity, reasoning, actual synonym rules/schema and a named task-template revision. V1 still includes the entire signed body; V2 still uses query/kind so filter/page changes reuse model inputs. Model or prompt identity changes miss old cache entries, and incompatible V2 continuation fails before new model/DB work. Payload schema, TTL, authorization and candidate budgets are unchanged.

## Dataset display command

`app_dataset_display_set_batch` replaces the retired one-way Process publisher. It authenticates through the shared command runtime, accepts only `items` and boolean `isVisible`, and validates 1–100 exact identities from the seven dataset kinds (excluding LCIA methods and ILCD). It forwards the verified actor client to `api.cmd_dataset_display_set_batch`; the database owns the live manager role, source existence, locks and atomic visibility storage. No owner, team or state constraint is introduced, no actor identity is accepted in payloads, and no service client is used. Responses preserve changed/unchanged counts for both set and cancel. Authentication, role, input, infrastructure and invalid-response failures remain distinct. The matching Database migration must precede this endpoint and the frontend rollout.

## Portal deployment scope (Edge #473)

`portal_brand_scope.ts` admits only a nonempty, unique, sorted array of the four Database brand codes and derives a versioned scope identity. Its source is Database commit `489402c6d118be4202cef22f9b89266c9229ed76`, common-types v2. `portal_scoped_hybrid_contract.ts` defines the opt-in signed Hybrid request v3: required `allowedBrandCodes`, separate optional `filters.brand`, and retained query/filter/cursor/limit restrictions. A known out-of-scope filter remains a valid empty-result query. Missing scope, unknown codes and unknown keys fail.

The live parser admits explicit Hybrid V3 and rejects scope fields on legacy wires. V3 calls only `api.portal_hybrid_search_v3` with required `p_allowed_brands`, validates candidate page V3 including every exact member's brand, and returns Edge page V3. The V3 model-cache identity binds wire version, canonical complete scope and user brand. Scope changes therefore cannot reuse a continuation from another deployment. V1/V2 remain explicit compatibility paths and never serve as V3 fallback.

LCIA request V2 requires the same signed `allowedBrandCodes`; it calls only `api.portal_get_published_lcia_values_v2`. Browser fields and numeric page V1 stay unchanged. Cache identity includes the exact signed bytes, and a cached numeric payload never skips the current database visibility/publication check. Every read obtains current DB results, including a revocation before the former 60-second cache boundary. No provider credentials, endpoint, HMAC path or ordinary actor route changes. Local checks do not activate any hosted function.

LCIA replay coverage (Worker #320 / Edge #480): new build requests use coverage contract v3 (`snapshot_replay`) and a v3 request identity. Consumers accept matrix v2 only with `lcia-coverage-replay-snapshot:v1`, retaining all source, identity, count and scope checks; matrix v1 still requires legacy JSONL v2. A replay locator identifies private snapshot metadata, never a browser download. Snapshot enqueue accepts only `queued`/`in_progress` as pollable; Database failure/blockage and unexpected modes terminate polling. Deploy compatible consumers and Worker before admitting v3 requests.

Independent calculation exports (Edge #483 / Worker #320) use `request_calculation_export` and `get_calculation_export` on `app_lca_release_commands`. Both recheck the actor-authorized completed package and call the service-only Database export facade with server-authenticated actor identity. Omitted format selects Parquet. Read mode never enqueues. Completed results must match package/job/format/Bundle/manifest bindings and bounded role/name/media/size/count tuples; sign at most 20 members plus the manifest per request. CSV members are independently gzipped, audit members reuse exact canonical paths, and response metadata removes raw locators. Failed/cancelled/blocked export states remain terminal and never change numerical readiness.

## Calculation identity and snapshot reuse

The Worker owns calculation descriptor bytes and their SHA-256 identity. Database #873 stores the immutable descriptor, activates an identity only through a service-only compare-and-set operation, and projects `calculationCurrent` on `svc_lca_snapshot_candidates`. Edge requires the literal boolean `true` before returning a snapshot to a new solve, result-query or contribution request, including explicit IDs and automatic lookup. A missing projection is incompatible; deploy Database #873 before this consumer.

Edge does not interpret descriptor fields or maintain an LCIA algorithm version. The existing numerical input eligibility and actor checks remain separate. Changing default-factor selection requires a new Worker descriptor and explicit activation, not another Edge constant or scanner migration. Historical artifact/package reads remain independent of new-computation admission. Exchange location and factor coverage do not participate in this compatibility decision.

## Frozen LCIA result metadata

Snapshot method IDs, revisions, units and numeric values remain authoritative for private and published result reads. The optional `impact_version` field carries the snapshot revision in `process_all_impacts` rows. Package-preview labels may be enriched only from the exact method ID/revision pair; independent ID/version query filters are post-filtered to those pairs. Missing revisions skip live method lookup and retain frozen names and units. Metadata enrichment never substitutes a latest revision or changes calculation readiness.

## HDF5 query gateway

Release-owned final Results use separate `_shared/result_query_v2.ts` modes `final_current`, `final_history`, `source_results` and `final_query`. `final_current` uses actor-only `api.qry_current_final_result_publication` to project the current public final publication identity/version/format (or null), without source lookup, manager recovery state, storage access or reader I/O. Actor-only `api.qry_source_final_results_v2` enumerates direct relations with publication-bound pagination; `api.qry_final_result_query_v2` resolves exact selected Results, including Derived Results independently of ancestor visibility. The worker envelope binds publication, immutable artifact, Result and deployed reader hash. Edge repeats the descriptor check after I/O, pins runtime/publication for cursors, and projects frozen public metadata. Release owns projection, HDF5/ZIP generation and publication; Worker owns the read/cache runtime. These routes do not compute or materialize Results.

`_shared/result_download_v2.ts` owns `final_download`. The authenticated `api.qry_final_result_download` resolves the current publication when no ID is supplied, or an exact current/superseded publication otherwise, plus its sealed complete-Candidate selection and registered archive. Edge verifies the canonical storage target and signs the two fixed Result 7z files with server-side credentials. The Supabase signer reuses the existing service-role/secret key for the exact same project and obtains a single-object Storage capability; it does not disclose an Auth session token in a presigned S3 URL. A post-signing live recheck pins the resolved publication ID and rejects withdrawal before disclosure; URLs remain bearer capabilities for at most 60 seconds. Legacy behavior stays in its existing path, never selected by a v2 failure.

`lca_release_results` keeps its existing metadata/download modes and adds an explicit authenticated `query` mode through `_shared/result_query.ts`. The actor client reads the exact original Process using `public` RLS before the service client resolves `api.svc_result_query_resolve`. Database owns current formal-release membership; Worker owns file integrity, indexing and local cache. The gateway signs the exact descriptor-bound request and validates both returned result identity and numeric DTO before projecting frozen metadata. It does not use Portal Redis, fetch mutable labels, accept client storage paths or cache permission decisions. See README for the wire/configuration contract.

## P2 reporting contract preparation

The [reporting and portable consumer contract](lca-study-reporting-contract.md) owns V2/V3 portable codecs and the separately gated P2 analysis/report/export producer. The actual handler validates report claims against byte-bound Worker artifacts, rechecks Database intents around I/O, renders the exact approved view and signs a detached export. The default remains off. Installed end-to-end qualification and immutable consumer publication remain distinct evidence; source and synthetic tests enable no hosted operation, grant or signing key.

Study `advanced_*.ts` modules and `contracts/lca-study/v5/` own the separate advanced analysis/catalog/report/review adapter. Worker schema pins are held in `contracts/lca-study/worker/advanced-manifest.json`; the advanced contract owns this family, preserving prior adapters.

## Lifecycle Model bundle error boundary

Both guarded and ordinary saves validate a Model declaring `parent.jsonTg.resultPolicy = single-primary-v1` before dispatch. Its sole standard resulting Process reference must match the primary member by UUID and version. Each allocated member must resolve through a versioned standard process instance. Unmarked legacy Models retain their original result set. Database owns transactional membership and revision allocation.

Save and delete retain known database business codes: missing Model/result is HTTP 404, version conflict 409, invalid plan 400, missing authentication 401 and forbidden 403. Unknown persistence errors are HTTP 500. Public details contain only validated exact dataset identifiers/versions; raw database messages and detail text are not returned. Success payloads and actor-bound RPC execution are unchanged.

`final_history` delegates through the actor-only `api.qry_final_result_publication_history` with bounded keyset pagination. It exposes release identity/version/date/status/formats only, excludes the current head and never walks dataset dependencies. Withdrawn releases are omitted from public history. History does not enable historical numeric queries.

`dev_process_embedding_recovery` is an explicitly temporary Dev operator route. The deploy wrapper refuses Main and runtime admission requires the exact Dev Supabase URL plus a matching Dev database target. Configuration is default-off, expires within a day and binds exactly 44 distinct process versions and original failure identities to a canonical manifest digest. A dedicated `DEV44_SERVICE_API_KEY` is passed explicitly to the existing service authenticator. An independent `DEV44_RECOVERY_GUARD` is also required. No generic service or AWS credential fallback is available.

The private operator configuration contains the manifest header. `DEV44_RECOVERY_ENTRIES_1` through `_4` contain exactly eleven reviewed entries each, with source/input hashes and original failure metadata. Each part is bounded to 16 KiB. The full canonical manifest digest covers the concatenated entries in increasing numeric failure-ID order. Requests identify one approved failure, an operation ID and recover/readback mode. The route reads the actual original failure record, actual API input and exact Process preimage, then uses only `DEV44_*` SageMaker credentials. It does not send, acknowledge, defer or select queue work. Metadata-only duplicate reads of the queue and pending table guard the approved process. Existing unrelated Flow work has no mutation path through this function. The source operation is limited to the approved vector and its timestamp.

A dedicated transaction lock serializes this temporary recovery lane, with a second lock on the failure identity. Source and failure rows stay locked during the bounded inference. This is a scoped exception to the ordinary worker's lock-free inference. The conditional update repeats the source and actual input digest guards and requires an empty vector. Both timestamp parameters bind as text before PostgreSQL casts them to timestamptz. This preserves microsecond precision through the client and keeps the nullable embedding timestamp comparison exact. Existing vectors stop further inference. The pilot stage permits only the selected pilot. Remaining-stage requests verify the independently recorded pilot vector digest, timestamp and unchanged source before inference. Readback observes state without model calls. Response loss requires reconciliation of the private intent and vector evidence, and does not establish permission to repeat a failed inference.

The operator must retain a private exclusive intent before dispatch and preserve the receipt, manifest, deployment identity and readback. Only aggregate counts belong in public delivery records. No real dataset identities or payloads belong in the repository. Remove or disable the temporary Dev route and its dedicated configuration after acceptance. Source merge does not activate it in a hosted environment.

## Dev Flow embedding recovery

`dev_flow_embedding_recovery` handles one exact public Flow revision per request. Its deploy guard refuses Main. Its runtime checks the persistent Dev project, database, dedicated service identity, independent recovery guard and a short-lived configuration. The model request uses only the existing dedicated Dev identity and a fixed endpoint. Ordinary embedding and Process recovery credentials do not authenticate the operator.

The operator first verifies the original version, transitive source closure, exclusions, current body, input and exact job or failure evidence. The reviewed entry includes the scope digest. The server binds a bounded Merkle root and entry count in `DEV_FLOW_RECOVERY_CONFIG`. Requests must prove membership. A one-entry pilot precedes wider use. Subsequent batches require the signed successful pilot receipt and matching live vector. Protected, disputed and inseparable sources stay excluded. No hidden source is inferred eligible from a public state.

The database adapter checks the typed source and queue evidence under the target lock. It refuses unrelated, claimed, pending and rebuild work. A successful transaction stores a validated vector and acknowledges exactly the reviewed queue messages. Failed acknowledgements roll back the write. Prior failure evidence is retained. Observation does not request inference. Keep operation IDs, manifests and readback receipts private. Reconcile unknown outcomes before another request.

The Flow adapter constructs explicit connection options from the validated Dev authority. The raw URL and its query never reach the driver. The bounded pooler hint only selects prepared statement handling. Fixed startup options protect the application name and timeouts. Conflicting routing, session, certificate and weaker TLS instructions fail before connecting. Rejections expose a fixed category only.

Every hosted recovery connection requires verified TLS, including a URL that omits `sslmode`. The default parser rejects weaker modes. Host overrides and duplicate options are always refused. With an explicit DEV_FLOW_RECOVERY_DATABASE_TLS_BINDING the adapter may discard a recognized libpq mode from the platform-provided URL only after checking the fixed project, verified-only policy, expiration within 24 hours and exact managed URL digest. Recheck the binding before opening a socket. The driver always uses verify-full for hosted connections. Never expose the URL, its digest or parameter values in reports. Remove the short-lived binding with the other Dev operator settings. Only the explicitly injected Unix test connector may use a plaintext local socket. Request fields and environment variables cannot select that connector.

The Dev operator sets the independent `DEV_FLOW_SERVICE_API_KEY` and `DEV_FLOW_RECOVERY_GUARD` and verifies `DEV_FLOW_RECOVERY_EXCLUDED_SHA256` against the reviewed list before dispatch. Only a signed one-entry write receipt with the expected pilot values qualifies a subsequent manifest. Each operation uses an exclusive, time-limited database transaction. The `postgres-socket` alias points to the existing pinned Postgres.js transport. This adapter retains ownership of the raw and upgraded sockets through EOF and cancellation. It drains pending SQL before leaving the transaction callback. A disconnect during commit is an unknown outcome until independently reconciled. No other consumer uses this connection factory.
