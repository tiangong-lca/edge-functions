---
title: edge-functions Repo Contract
docType: contract
scope: repo
status: active
authoritative: true
owner: edge-functions
language: en
whenToUse:
  - when the task may change Edge Function runtime behavior, auth handling, request or response semantics, deploy scripts, or repo validation flow
  - when routing work from the workspace root into tiangong-lca-edge-functions
  - when deciding which document owns a rule, command, or runtime boundary
whenToUpdate:
  - when repo facts, branch rules, deploy/auth rules, or source-of-truth boundaries change
  - when the repo validation or repo-shape entry docs become inaccurate
  - when documentation ownership becomes redundant or ambiguous
checkPaths:
  - AGENTS.md
  - contracts/lca-study/**
  - README.md
  - .docpact/**/*.yaml
  - docs/agents/**
  - docs/operations/**
  - package.json
  - pnpm-lock.yaml
  - pnpm-workspace.yaml
  - .nvmrc
  - .tool-versions
  - deno.json
  - .prettierrc.js
  - supabase/config.toml
  - supabase/functions/**
  - test/**
  - scripts/**
  - test.example.http
  - supabase/.env.example
  - .github/workflows/**
  - .github/dependabot.yml
  - .github/PULL_REQUEST_TEMPLATE/**
  - .githooks/**
  - scripts/docpact
  - scripts/docpact-gate.sh
  - scripts/install-git-hooks.sh
lastReviewedAt: 2026-12-16
lastReviewedCommit: 60cb4d5e318aec64c3d323598944a1aab9e8f670
lastReviewedNote: 'Edge #671 verified the optional short-lived managed Dev binding, required certificate and host verification, refusal paths and operator cleanup. Edge #669 reviewed Dev-only driver parameter isolation, verified TLS and explicit startup settings. Edge #666 reviewed the separate Dev Flow route, exact manifest membership, atomic acknowledgement and deployment guard. Edge #662 reviewed explicit actor-bound historical artifact reads with private storage integrity and no compute fallback. Edge #658 checked unit queries with fallback disabled and retained explicit single-solve compatibility. No change to deployment or permissions. Edge #656 reviewed fixed 409 responses for stale correction bindings on direct authenticated lookups. Existing role, deployment and ownership rules are unchanged. Edge #654 reviewed message binding and atomic embedding acknowledgments for both workers. Authentication, scheduling, deployment and model configuration are unchanged. Edge #648 reviewed exact timestamp parameters in the Dev-only conditional write and the precision regression controls. Scope, permissions and deployment boundaries remain unchanged. Edge #646 reviewed a temporary Dev-only manifest-bound process embedding recovery route, dedicated service/model credentials, serialized transactions and queue-free writeback. Production admission remains disabled.'
related:
  - .docpact/config.yaml
  - docs/agents/repo-validation.md
  - docs/agents/repo-architecture.md
  - README.md
---

## Study runtime entrypoint

W04 introduces the separately versioned `lca.study-api.v2` authenticated `app_lca_study` adapter. P0 v1 remains offline. The [runtime contract](docs/agents/lca-study-runtime-contract.md) owns deployment capability/profile gates, resumable source acquisition, actor/service RPC separation, team resource grants, freeze validation and bounded authorized artifact bytes. P2 analysis/report/export producers are separately gated through the [reporting contract](docs/agents/lca-study-reporting-contract.md); V4 review/finalization/named-share adapters have a separate default-off gate and require Database and installed-consumer qualification. Default runtime configuration admits only capability read; source code and synthetic tests do not enable a hosted endpoint.

W06 adds typed Study task recovery/cancellation and service-resolved artifact read intents. The owned local runtime qualifier remains opt-in; private Study/source authority is rechecked by Database before and after bounded artifact I/O, and generic job endpoints do not grant Study access. Exact source/queue/native/Storage evidence and hosted admission remain separate gates.

V6 method assessments, registered declared evidence and mandatory method reports use the separate [method contract](docs/agents/lca-study-method-contract.md). Exact Worker schema/source pins, method summary, actor/service contexts and view3/renderer3/export4 are independent from V5. All actual admission, current rights, source eligibility and scientific qualification remain evidence-bound.

## Repo Contract

`tiangong-lca-edge-functions` owns the checked-in Supabase Edge Function runtime contract for TianGong LCA: function entrypoints, shared runtime helpers, repo-level validation tooling, deploy scripts, supporting request collections, and repo-local documentation governance.

Start here when the task may change Edge runtime behavior, auth/deploy semantics, repo proof expectations, or repo documentation ownership.

## Documentation Roles

| Document | Owns | Does not own |
| --- | --- | --- |
| `AGENTS.md` | repo contract, branch and delivery rules, hard boundaries, minimal execution facts | deep runtime path maps, full proof matrix, long setup prose |
| `.docpact/config.yaml` | machine-readable repo facts, routing intents, governed-doc rules, ownership, coverage, freshness | explanatory prose or narrative walkthroughs |
| `docs/agents/repo-validation.md` | minimum proof by change type, probe/deploy proof guidance, PR validation note shape | repo contract, branch policy truth, large setup notes |
| `docs/agents/repo-architecture.md` | compact repo mental model, stable path map, hotspot families, common misreads | checklists or current proof queue |
| `docs/agents/lca-study-api-contract.md` | versioned Study API vocabulary, compatibility, permissions and offline P0 evidence | deployed endpoints, SQL invariants, numerical algorithms or live authorization proof |
| `README.md` | human landing context, setup, local serve, operator-facing notes, and request-example guidance | machine-readable routing or lint semantics or the raw request-collection artifact |
| `.github/PULL_REQUEST_TEMPLATE/*.md` | branch-specific PR note shape and handoff prompts | canonical proof rules or repo ownership truth |

## Load Order

Read in this order:

1. `AGENTS.md`
2. `.docpact/config.yaml`
3. `docs/agents/repo-validation.md` or `docs/agents/repo-architecture.md`
4. `README.md` or `.github/PULL_REQUEST_TEMPLATE/*.md` only when the task needs setup or PR handoff details
5. `test.example.http` only when you need concrete local or remote request payloads after the contract surface has already routed the task

Do not start from repo landing prose or raw function inventories when the core contract surface is enough.

## Operational Pointers

- path-level ownership, routing intents, governed-doc inventory, and lint rules live in `.docpact/config.yaml`
- minimum proof and deploy/auth-probe expectations live in `docs/agents/repo-validation.md`
- stable path groups and hotspot families live in `docs/agents/repo-architecture.md`
- human setup and request-example guidance stay in `README.md`
- `test.example.http` is a supporting request collection for concrete payloads, not a governed source doc
- repo-local documentation maintenance is enforced locally by the pre-push docpact gate; `.github/workflows/ai-doc-lint.yml` is manual-dispatch fallback
- Study contract routing uses `lca-study-contract`; its `contracts/lca-study/v1/` schemas and offline fixtures enable no Function, database migration or deployed capability
- the main routing intents are `function-runtime`, `auth-runtime`, `portal-public-runtime`, `command-runtime`, `data-product-runtime`, `review-quality-diagnostic`, `search-and-embedding`, `lca-runtime`, `tidas-package`, `deploy-auth-drift`, `proof`, `repo-docs`, `portal-index-notifications`, and `root-integration`

## Minimal Execution Facts

Keep these entry-level facts in `AGENTS.md`. Use `README.md` and `docs/agents/repo-validation.md` for the full setup and proof details.

- authoritative runtime/compiler: Deno `2.1.4` with its actual bundled TypeScript `5.6.2`, matching the selected Supabase CLI `3.5.0` / Edge Runtime `1.80.0` qualification target; this repository does not install or claim TypeScript 7
- auxiliary package manager/runtime: pnpm `11.24.0` on Node `24.19.0`, retained for the exact Supabase CLI, Prettier, and Node validation wrappers only
- latest reviewed import graph: SageMaker and Result archive S3 client/presigner AWS SDK `3.1167.0`, OpenAI `7.55.0`, Supabase JSR `2.119.0`, Upstash Redis `1.38.3`, Deno Redis `0.43.0`, Zod `4.6.7`, and Prettier `3.9.10`; every live Supabase JS import uses the mapped `@supabase/supabase-js@2` alias and every Functions JS type import uses `@supabase/functions-js/edge-runtime.d.ts`; direct JSR, npm, HTTPS or other SDK specifiers are forbidden so clients and error constructors share one exact module identity; full dependency refreshes require `pnpm outdated` and exact-Deno `deno outdated --latest` to be empty; scoped additions pin the latest compatible stable version without upgrading unrelated packages
- local serve command: `pnpm start`
- required stack qualification: `pnpm qualify:stack` runs only on an owned Docker-enabled hosted Linux runner; source fixtures and local checks do not establish a hosted stack pass; every fixture network stays internal, and exact owned endpoint relays provide loopback-only host access with verified listener/resource cleanup
- baseline local validation: non-mutating `pnpm lint` and canonical `pnpm check`
- runtime, contract, test, tooling and dependency-input PRs to `dev` and `main` reuse the secretless `CI` workflow; monitoring scope, security routing and remaining URL/toolchain pins are recorded in `docs/agents/repo-validation.md`
- `pnpm check` validates exact runtime versions, checks all enabled function/test roots through bounded shared Deno graph batches, runs the Node contract tests, and executes default Deno behavior tests. The live Upstash test and the isolated Flow recovery driver test require explicit fixtures and are ignored by default
- schema-boundary regression: `test/schema_boundary_contract_test.ts`
- formatting fix command: `pnpm format`
- remote deploy entrypoints:
  - `pnpm deploy:dev <function-name> [more-function-names...]`
  - `pnpm deploy:main <function-name> [more-function-names...]`
  - `pnpm deploy:portal-r0 preview` for the fixed disposable R0 function only
  - `pnpm cleanup:portal-r0 preview` for guarded remote function deletion plus external Redis/credential cleanup checks
- auth and connectivity drift probe: `pnpm probe:auth --remote` or `pnpm probe:auth --local`; an unqualified probe is loopback-only, and missing/conflicting/invalid selected targets fail before network dispatch
- local serve and scripted remote deploys both use `--no-verify-jwt`
- scripted remote deploys pass `supabase/functions/deno.json` as the Supabase CLI import map so remote bundling resolves shared npm/jsr imports consistently
- gateway JWT verification being off does not make runtime auth optional; functions must still authenticate and authorize requests explicitly
- ordinary Supabase JWT authentication defaults to `getClaims(token)` and exposes a minimal principal; only `identity_login_sync` may request `jwtAssurance: 'fresh_user'`
- non-Portal user requests accept only verified Supabase JWT/OAuth claims; service routes may additionally accept their explicit service key. Password-encoded and foreign-issuer bearers have no classifier, cache, or fallback I/O
- Redis in this repository is Portal-only under `PORTAL_*`/`PORTAL_R0_*`. The independently deployed MCP resource server keeps no OAuth state store: it forwards the verified inbound Supabase access JWT, and Edge independently verifies that JWT with `getClaims()`
- TIDAS package endpoints use database `worker_jobs`/Worker contracts and do not import the JavaScript TIDAS SDK; TIDAS SDK 0.2 compatibility is owned and tested by its direct consumers rather than duplicated in Edge

## Ownership Boundaries

The authoritative path-level ownership map lives in `.docpact/config.yaml`.

At a human-readable level, this repo owns:

- `supabase/functions/**` for Edge Function entrypoints, handlers, and runtime request or response behavior
- `supabase/functions/_shared/**` for auth, command runtime, DB-RPC wrappers, OpenAI, Redis, Supabase client helpers, and shared domain utilities
- `portal_r0_hmac_verify_v1` and `_shared/portal_r0_*` for the disposable, non-business EdgeOne/Supabase Web Crypto, current/previous HMAC, isolated publishable-key, `SET NX EX`, and atomic Redis admission fixture
- `portal_data_product_results_v1`, `portal_hybrid_search_v1`, and retained `_shared/portal_*` for raw-body Portal HMAC verification, replay/admission control, the publishable-only public LCIA projection, and the separately budgeted/default-off R2 Hybrid projection
- direct review submission through the stable database command, the Review Admin-only manual quality-diagnostic projection, and compatibility-only handling for already deployed review-submit Gate/coordinator clients
- `test/**` for repo-level Deno tests
- `scripts/**` for deno-check inventory, deploy contract, auth probes, and smoke helpers
- `package.json`, `supabase/config.toml`, and `supabase/.env.example` for repo runtime/deploy/operator configuration
- `README.md`, supporting request collection `test.example.http`, `.github/PULL_REQUEST_TEMPLATE/**`, and repo-local governed docs

This repo does not own:

- database schema, migrations, persistent Supabase branch governance, or SQL regression-test truth
- frontend page behavior, app-side workflow behavior, or frontend env selection
- workspace submodule pointer bumps or delivery completion

Route those tasks to:

- `database-engine` for schema truth, migrations, SQL tests, RPC truth, and persistent branch governance
- `tiangong-lca-next` for frontend behavior and app-side flows
- `lca-workspace` for root integration after merge

## Branch And Delivery Facts

- GitHub default branch: `main`
- true daily trunk: `dev`
- routine branch base: `dev`
- routine PR base: `dev`
- promote path: `dev -> main`
- hotfix path: branch from `main`, merge into `main`, then back-merge `main -> dev`

Do not infer routine workflow from GitHub default-branch UI alone.

## Documentation Update Rules

- if a machine-readable repo fact, routing intent, or governed-doc rule changes, update `.docpact/config.yaml`
- if a human-readable repo contract, branch rule, or hard boundary changes, update `AGENTS.md`
- if proof expectations change, update `docs/agents/repo-validation.md`
- if repo shape, hotspot families, or path ownership explanation changes, update `docs/agents/repo-architecture.md`
- if setup steps or operator-facing guidance change, update `README.md`
- if checked-in request examples change, update `test.example.http`; update `README.md` too only when the human guidance or coverage summary changed
- if PR handoff prompts or M2 branch-note shape changes, update `.github/PULL_REQUEST_TEMPLATE/*.md`
- do not copy the same rule into multiple docs just to make it easier to find

## Hard Boundaries

- `dev_process_embedding_recovery` and `dev_flow_embedding_recovery` are disabled unless explicitly configured on persistent Dev. Never deploy either route to Main. Keep their operator proofs and credentials separate from ordinary embedding jobs.

- Portal V3 requires a canonical HMAC-bound `allowedBrandCodes` set and uses only scoped Database V3; LCIA request V2 similarly uses scoped LCIA V2 and rechecks visibility/publication on every cache hit. There is no unscoped fallback for either wire.
- Portal V2 is an explicit wire-version opt-in on the same signed endpoint. It calls only the additive public V2 Database API, validates best-version groups plus every exact member, and uses opaque query-bound continuation. V1 callers retain their old public API contract. Never relabel a V1 response as V2.
- Process/Flow matched-version mode requires a verified JWT context before model work, fixes each recall budget at 200, and acknowledges exact-version output with `versionScope=matched`. It validates and forwards state/team context, requires a selected team for `te` before paid work, forwards the reviewed Process dataset type, and validates the canonical Flow type/input/classification contract. The Database V2 RPC owns threshold fallback inside the single matched-mode Edge RPC call; omitted and explicit `latest` mode retain the legacy RPC parameter contract and Edge-owned empty-result retry at threshold zero. Service credentials gain no new RPC grant.
- Raw Hybrid omitted/latest requests reject page_size or match_count above 100 and integer-range pagination before rewrite, embedding or RPC work. Matched 200-candidate and Open Data routes retain their own contracts. Database SQLSTATE `22023` maps to HTTP 400; other RPC failures retain HTTP 500.
- The bounded full-text selector always reserves the original query and alternates English/Chinese model aliases so OR expansion cannot starve English terms. This does not restrict source-document languages or change the legacy selector.
- do not invent schema truth or migration history in this repo
- do not bypass `supabase/functions/deno.json` with a direct JSR, npm, HTTPS, or other `@supabase/supabase-js` or `@supabase/functions-js` specifier; live production, test and helper imports use their exact mapped aliases so client types and error constructors resolve one reviewed 2.119.0 graph. Historical stack/source JSON fixtures retain their independently reviewed immutable identities
- do not interpret `--no-verify-jwt` as permission for anonymous business logic
- `embedding_ft` accepts only `AuthMethod.SERVICE_API_KEY` with bounded `1..50` job batches and cleans up its `beforeunload` termination listener after each request; `embedding_ft_local` fails closed outside explicit loopback local runs (`EMBEDDING_FT_LOCAL_ENABLED=true`) and enforces `SERVICE_API_KEY` plus the same allowlisted job/SQL contract; retired `antchain_*` functions are removed from `supabase/functions/`, and `scripts/deploy-function.cjs` blocks `portal_r0_hmac_verify_v1`, `embedding_ft_local`, and `antchain_*`
- LCA snapshot freshness checks in `_shared/lca_snapshot_scope_db.ts` fail closed (`500 snapshot_freshness_check_failed`) on database errors instead of reusing stale snapshots, and `fetchProcessScopeLookup` chunks UUID lookups (50 per query) with deterministic `.range()` pagination across PostgREST's 1,000-row cap
- do not deploy `portal_r0_hmac_verify_v1` through persistent Dev/Main tooling or let it read any long-lived Portal/generic credential; remote deploy accepts only a live `FUNCTIONS_DEPLOYED` / `ACTIVE_HEALTHY`, nondefault, nonpersistent, no-data Preview branch returned by a read-only `branches list` against the configured Main parent and exactly matching the operator-supplied branch name, Git branch, and optional PR number. It also requires complete `PORTAL_R0_*` configuration, a current-project R0 publishable key, and a `portal:r0:<fixture>:v1` namespace. Local `test` is not a remote deploy target. The function must never call a database, RPC, model, provider, repository, storage, or business kernel
- do not require an identified R0 branch to remain ready or healthy before cleanup; once Main parent, project ref, nondefault/nonpersistent/no-data flags, branch name, Git branch, optional PR, exact SHA, and cleanup acknowledgement still match, cleanup must attempt the fixed function deletion and surface any real delete failure
- do not delete the user-approved shared Upstash database, scan or delete broad prefixes, touch Dev/Main namespaces, or rotate the shared token for one R0 cleanup; remove only the exact receipt-bound fixture keys and disposable Preview secret copies, verify absence, and preserve the shared resource
- do not let signed public Portal runtime use `SERVICE_API_KEY`, a Supabase secret/service-role key, a user JWT/Cookie context, or a database/storage locator; signed Portal routes resolve only `PORTAL_SUPABASE_PUBLISHABLE_KEY`, prove it is present in the platform-owned current-project `SUPABASE_PUBLISHABLE_KEYS` registry, use only the platform-injected `SUPABASE_URL`, and pass that same key from exact inbound `apikey` matching to their reviewed public `api` RPC. They never use generic or `REMOTE_*` key/URL precedence. Authorization is absent in hosted and pinned-CLI `3.5.0` traffic: local Kong maps the matched publishable key into `sb-api-key` and does not inject Authorization. The exact `http://kong:8000` plus configured `SUPABASE_ANON_KEY` Bearer remains only a narrow older-local-client compatibility path after HMAC
- `dispatch_portal_index_notifications` is the private search-notification daemon. It uses distinct scheduler and read-only feed credentials. Only the daemon code resolves the named key from the current project's injected secret registry and uses it for the service-only catalog notification RPCs. Provider activation and Baidu cleartext transport require explicit configuration.
- do not let signed Portal routes read unprefixed or unrelated Redis credentials; Portal replay, admission, circuit, and cache storage requires the explicit `PORTAL_REDIS_*` / `PORTAL_UPSTASH_REDIS_*` surface and fails closed when it is absent
- do not change ordinary Supabase JWT routes back to per-request `getUser`; `getClaims` must validate issuer, audience, expiry, issued-at time, authenticated role, UUID subject/session, and optional OAuth `client_id`, while `fresh_user` remains explicit and exclusive to `identity_login_sync`
- do not reintroduce `USER_API_KEY`, an external bearer classifier, password sign-in, generic Redis auth state, or a non-JWT fallback into shared Edge authentication
- do not let signed Portal Hybrid read or fall back to generic OpenAI, SageMaker, or AWS variables; after the exact-lowercase-true kill switch it resolves the complete `PORTAL_OPENAI_*`, `PORTAL_SAGEMAKER_*`, and `PORTAL_AWS_*` configuration and injects it explicitly into shared kernels, while login Hybrid and embedding consumers retain separately configured generic credentials
- do not use one shared Portal deployment SHA; LCIA events read only `PORTAL_LCIA_DEPLOYMENT_SHA` and Hybrid events read only `PORTAL_HYBRID_DEPLOYMENT_SHA`, with invalid or missing values normalized to `unknown`
- do not route `portal_hybrid_search_v1` through legacy `hybrid_search_processes`/`hybrid_search_flows`, a service client, or an Edge-side field projection; it remains default-off until the exact Database façade exists, and every guard/circuit/timeout failure returns a fixed signal for the Portal BFF to handle through its separate lexical façade
- do not return a successful Portal Hybrid response after its absolute 25-second Edge application deadline; the checked-in default and maximum retain five seconds of headroom before the Portal BFF's 30-second deadline, every awaited guard/cache/model/database/finalization step consumes the same remaining budget, and the Hybrid-only 35-second lease covers the 500 ms Redis budget plus operation deadline and five-second recovery margin. Lease release remains detached and bounded so Redis TTL is the interrupted-cleanup recovery authority; latency is observed and optimized but is not a release gate
- after Portal Hybrid HMAC/transport, one Hybrid-only atomic Redis begin must execute nonce registration/replay rejection, expired-lease recovery, minute/day budget checks, concurrency/lease acquisition, and circuit check in that exact order; replay stops before recovery/counters, recovery preserves the existing guard's concurrency semantics, budget/concurrency precede circuit, and an admitted open circuit retains a lease for existing cleanup. Only a closed admitted result may proceed to JSON/schema and the separate hash-only model-cache read. On a valid cache miss, complete and validate the OpenAI rewrite before generating a 1024-dimensional SageMaker embedding from its normalized `semantic_query_en`, then overlap the validated model-cache write with the public Database query and settle both outcomes before finalizing any Database rejection so cache-write telemetry is accurate. All operations share the absolute deadline, rewrite failure prevents embedding and any active failure cancels downstream work before lease release, and the rewrite remains the sole model-interpretation/alias source while `portal.hybrid-model-cache.v2` in the separate `portal_hybrid_english_v2` keyspace stores only its bounded interpretation plus the English-query vector and never the raw query. Full-text terms always retain the original query in any language alongside bounded model aliases, deduplicated case-insensitively
- require an explicit valid model for every active OpenAI wrapper; never choose a built-in model when an option/configuration is absent or invalid. Raw rewriting uses required `HYBRID_OPENAI_CHAT_MODEL` and explicit reasoning `none`; translation preserves its explicit caller model or required `OPENAI_CHAT_MODEL`.
- keep Portal rewriting non-stored, explicitly reasoning `none`, low verbosity, and capped at 256 output tokens under the strict JSON Schema and AbortSignal. Retained SDK-capability Chat uses the equivalent parameters. Raw search uses its own output contract; do not inherit the Portal cap or opt into priority/flex tiers implicitly. Bind Portal cache identities to provider and rewrite contract as well as their existing V1/V2 request semantics.
- sanitize the final Portal Hybrid event before the last deadline decision, including only fixed rewrite/embedding outcome enums and nullable bounded stage latencies—never query, model name, endpoint, provider error, or credential—then schedule its allowlisted logger outside the handler promise; use `EdgeRuntime.waitUntil` when available and a handled macrotask fallback locally, so observability cannot delay or change the final response
- do not move repo-level tests into `supabase/functions/**`; this repo keeps Deno tests in `test/**`
- do not treat GitHub default branch `main` as the daily trunk
- do not mark delivery complete if root workspace integration is still pending

## Workspace Integration

A merged PR in `tiangong-lca-edge-functions` is repo-complete, not delivery-complete.

If the change must ship through the workspace:

1. merge the child PR into `tiangong-lca-edge-functions`
2. promote or select an eligible child SHA according to workspace policy
3. update the `lca-workspace` submodule pointer deliberately

## Local Docpact Push Gate

Install the versioned local hook once per checkout:

```bash
./scripts/install-git-hooks.sh
```

The `pre-push` hook runs `scripts/docpact-gate.sh`, which delegates CLI lookup to `scripts/docpact` and performs strict config validation plus enforced lint before the push leaves the machine. It then runs non-mutating `pnpm lint` and canonical `pnpm check` as the local test gate, and aborts if the lint step changes the working tree. The wrapper checks `DOCPACT_BIN`, Cargo install locations, Homebrew install locations, and then `PATH`, so local agent shells should not fail only because bare `docpact` is unavailable. The default comparison base is `origin/dev` for routine branches and `origin/main` for promote or hotfix branches. Override it for unusual stacks with `DOCPACT_BASE_REF=<ref>` or `scripts/docpact-gate.sh --base <ref>`. The gate writes its detailed report to a temporary file so normal pushes do not create `.docpact/runs/` artifacts. The GitHub `CI` workflow supports manual dispatch and narrowly scoped dependency/stack qualification input PRs.

## P2 reporting contract preparation

The [reporting and portable consumer contract](docs/agents/lca-study-reporting-contract.md) owns pure V2 codec distribution and the separate V3 reporting/signature source protocol. The handler now shares V2 response selection validation with installed consumers. P2 producer integration, actual consumer qualification and immutable artifact publication remain in progress; source schemas and crypto tests enable no hosted operation, grant or signing key.

V5 advanced Study analysis and report production are separately negotiated and default-off; [the advanced contract](docs/agents/lca-study-advanced-contract.md) owns Worker v2 schema consumption, source-bound parameter catalogs and renderer2.0/export3 compatibility. Actual runtime and source integration qualification remain separate.
