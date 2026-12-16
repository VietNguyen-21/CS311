# VeriBrief HTTP API Contract (Wave 1 + Wave 2)

> **Status:** Binding contract for `api/index.py` (FastAPI on Vercel). Consumed by `frontend/` and mirrored by `cli/`
> through `services.Workbench` (no business logic in route handlers). Companion docs: `docs/ARCHITECTURE.md`
> (layers), `docs/STORAGE_DESIGN.md` (stored fields, TTL, RLS). Existing Pydantic models (`Article`, `Profile`,
> `RunOptions`, `DigestRun`, `DigestItem`, `Claim`, `Evidence`, `Trace`, `Credentials`) are reused by name; this
> document defines only deltas (`*Input`, `*View`).

## 1. Conventions

| Rule | Value |
| :--- | :--- |
| Base path | `/api` |
| Encoding | `application/json; charset=utf-8` (except upload: `multipart/form-data`; stream: `text/event-stream`) |
| Timestamps | ISO-8601 UTC with offset, e.g. `2026-12-15T08:00:00Z`; naive inputs → `422 invalid_request` |
| IDs | Opaque strings (`run_…`, `item_…`, `cl_…`, `a_…`) |
| Unknown fields | Rejected (`extra="forbid"`, same as `Record`) → `422 invalid_request` |
| Auth (Wave 1) | None. Wave 2 adds Supabase JWT (§9). |

**Error envelope** (every non-2xx JSON response and every SSE `error` event payload):

```json
{"error": {"code": "byok_required", "message": "LLM Crawl needs X-LLM-Api-Key.", "stage": "ingest"}}
```

- `code` is from the table below; `stage` (optional) is `ingest` or a pipeline node name.
- `message` never contains secrets (`X-LLM-Api-Key`, server env keys, `CRON_SECRET`), the BYOK base-URL path,
  upstream provider HTTP bodies, SQL, or stack traces. Unknown exceptions map to `internal_error` with a fixed message
  (mirrors `Pipeline.execute()` sanitisation).
- **No demo fallback:** an API error is always an error. The server never substitutes `demo` fixtures or cached output.

| HTTP | `code` | When |
| :--- | :--- | :--- |
| 400 | `byok_required` | LLM Crawl (`crawl: "llm"`) requested without `X-LLM-Api-Key` (§2, §4) |
| 400 | `invalid_llm_endpoint` | `X-LLM-Base-URL` fails `Credentials.valid_endpoint` or the deployed-mode IP guard (§4), or base URL/model sent without key |
| 400 | `option_not_allowed` | Dev-only option sent while `VERIBRIEF_DEV_MODE` is not `true` (§8) |
| 400 | `option_unavailable` | Option valid but not installable on this deployment (e.g. `embedding: "sentence_transformer"` on Vercel) |
| 401 | `unauthorized` | Missing/invalid JWT (Wave 2) or `CRON_SECRET` |
| 404 | `not_found` | Unknown route/resource; all `/api/dev/*` routes when dev mode is off |
| 409 | `export_unverified` | Export of a `verify=false` (dev) run (§8) |
| 413 | `payload_too_large` | Body > 4 MB, file > 1 MB, or counts above §2 limits |
| 415 | `unsupported_media_type` | Upload not `.txt`/`.md` or MIME not `text/plain`/`text/markdown` |
| 422 | `invalid_request` | Schema/constraint violation (field path in `message`) |
| 422 | `invalid_encoding` | Upload/paste is not valid UTF-8 |
| 422 | `no_articles` | Ingestion produced zero valid articles (stream: `stage: "ingest"`) |
| 500 | `internal_error` | Sanitised unexpected failure |
| — (SSE) | `provider_error`, `pipeline_error`, `timeout`, `cancelled` | Failures after the stream started (§3) |

Validation errors detected **before** the first SSE byte are returned as plain JSON with the HTTP status above. After
the stream starts the status is already `200`, so failures are reported as an `error` event followed by `done`.

## 2. Flexible Inputs (`origin_type: "upload" | "paste" | "web"`)

**Decision — ingestion is inline in the brief request** (no separate `/api/sources/ingest` in Wave 1): a stateless
serverless invocation can ingest, run, and stream in one call without persisting unverified user text between requests.
Wave 2 adds stored sources (§9).

`BriefRequest.inputs` is a list of `BriefInput` (1–20 entries), discriminated by `origin_type`:

| `origin_type` | Fields | Constraints |
| :--- | :--- | :--- |
| `paste` | `text: str` **or** `articles: list[PastedArticle]` (exactly one) | `text` ≤ 200 000 chars; `articles` 1–50 |
| `upload` | `file_field: str` (name of a multipart part) | Multipart only; see limits |
| `web` | `urls: list[str]`, `crawl: "fetch" \| "llm"` (default `fetch`) | 1–10 URLs, each `http(s)`, ≤ 2048 chars |

`PastedArticle`: `title?: str (1–300)`, `content: str (≤ 200 000, required)`, `published_at?: datetime`.

**Minimum length:** `paste.text`, each `PastedArticle.content` and each uploaded file must be ≥ 30 chars after
`normalize()`. A too-short item is dropped with a per-item `warning` (`content_too_short`); if no article survives
ingestion → `422 no_articles`.

**Upload limits:** `multipart/form-data` with part `request` (the `BriefRequest` JSON) plus ≤ 10 file parts; each file
≤ 1 MB; whole body ≤ 4 MB (below Vercel's 4.5 MB cap). Extension must be `.txt` or `.md` **and** declared MIME
`text/plain` or `text/markdown` (anything else, including `application/octet-stream`, → `415`). Bytes are decoded as
strict UTF-8 (BOM stripped); failure → `422 invalid_encoding`. Raw bytes are never stored.

**Web crawl:**
- `crawl: "fetch"` — every URL goes through `ingestion.SafeFetcher`: `canonical_url()` first, DNS-resolved IP checks
  (loopback/private/link-local/metadata/multicast blocked) on the first request **and every redirect hop**, `robots.txt`
  honoured, timeout and max-byte cap. A per-URL failure emits a `warning` (`fetch_blocked`, `robots_disallowed`,
  `fetch_failed`) and ingestion continues; zero survivors → `no_articles`.
- `crawl: "llm"` (**LLM Crawl**) — BYOK-only: `services.Workbench` fetches pages with `SafeFetcher` (`ingestion`),
  then the user's LLM extracts article text through `ProviderSession` (`rag`); `ingestion` never imports `rag`. In Local mode (no `X-LLM-Api-Key`) the request fails **before streaming** with
  `400 byok_required`. There is no silent downgrade to `fetch`.

**Identity rule** (normaliser output is an `Article`):

| Field | `paste` / `upload` | `web` |
| :--- | :--- | :--- |
| `id` | `stable_id(origin_type + "\n" + normalize(content), "a_")` | `stable_id(canonical_url(url), "a_")` |
| `url` | `veribrief://<origin_type>/<id>` — synthetic, **never** passed to `canonical_url()`/`safe_link()` | `canonical_url(url)` (strict HTTP(S)) |
| `title` | given title → filename (upload) → first sentence truncated to 120 chars | extracted page title |
| `source` | `"Pasted text"` / original filename (basename only) | hostname |
| `published_at` | given value, else request receipt time | extracted date, else fetch time |
| `origin_type` (typed `Article.origin_type`) | `"paste"` / `"upload"` | `"web"` |

- Identical content within one request collapses to one article (`Pipeline.load` rejects duplicate ids).
- `published_at > now` → excluded by `load` (existing invariant) and reported as a `warning`.
- **Evidence URL invariant (all origins):** `Evidence.url == Article.url` as stored; `validate_evidence()` is unchanged.
- The UI renders `veribrief://` URLs as a non-link label (filename / "Pasted text"); `web` links pass `safe_link()`.
- Storage column for `origin_type` and synthetic URLs: see `docs/STORAGE_DESIGN.md` (`articles.origin_type`).
- API-submitted articles always use `RunOptions.dataset = "live"`; `demo` fixtures are CLI/dev-only.

## 3. Brief Stream — `POST /api/briefs/stream` (**Wave 1**)

| Item | Value |
| :--- | :--- |
| Auth | None (Wave 2: optional JWT → run persisted with `owner_id`) |
| Request headers | `Content-Type: application/json` or `multipart/form-data`; `Accept: text/event-stream`; optional `X-LLM-Api-Key`, `X-LLM-Base-URL`, `X-LLM-Model` (§4) |
| Response | `200`, `Content-Type: text/event-stream`, `Cache-Control: no-cache`, `Connection: keep-alive`, `X-Accel-Buffering: no` |

The browser uses `fetch()` + `ReadableStream` (not `EventSource`, which cannot `POST` or send headers).

### 3.1 Request: `BriefRequest`

| Field | Type | Req | Constraints |
| :--- | :--- | :--- | :--- |
| `profile` | `ProfileInput` | yes | §5 |
| `inputs` | `list[BriefInput]` | yes | 1–20, §2 |
| `options.top_k` | int | no | 1–20, default 10 (`RunOptions.top_k`) |
| `options.days` | int | no | 1–90, default 7 (`RunOptions.days`) |
| `options.language` | `"en" \| "vi"` | no | Output language, default `en`; `vi` → `RunOptions.translate = true` |
| `options.*` (other `RunOptions` fields) | — | no | Dev mode only (§8) |

`days` and `language` are per-request and never stored on the profile.

```json
{
  "profile": {"interests": ["LLM evaluation", "RAG"], "excluded_topics": ["crypto"], "filters": {"content_kinds": ["full_text"]}},
  "inputs": [
    {"origin_type": "paste", "articles": [{"title": "Eval note", "content": "OpenAI released a new eval suite. It covers RAG faithfulness."}]},
    {"origin_type": "web", "urls": ["https://example.com/post"], "crawl": "fetch"}
  ],
  "options": {"top_k": 5, "days": 7, "language": "en"}
}
```

Server mapping: `RunOptions(dataset="live", mode="auto", backend="auto", top_k, days=options.days, translate=options.language=="vi")`;
`Credentials` are built **only** from `X-LLM-*` headers — never `Credentials.from_env()` (the server's own
`LLM_API_KEY` must not turn an anonymous Local request into a paid one).

### 3.2 Frames

Each frame: `id: <seq>` / `event: <type>` / `data: <json>` / blank line. Every payload includes `run_id` (str),
`seq` (int, monotonic from 0) and `ts` (ISO-8601). A comment frame `: ping` is sent every 15 s of silence.

| `event` | Payload (in addition to `run_id`, `seq`, `ts`) |
| :--- | :--- |
| `run_started` | `{"run_mode": "local"\|"byok", "backend": str, "verification_backend": str, "input_articles": int, "nodes": [str]}` |
| `node_started` | `{"node": Node, "round": int\|null}` |
| `node_finished` | `{"node": Node, "round": int\|null, "status": "ok"\|"failed", "duration_ms": float, "message": str}` |
| `warning` | `{"code": str, "message": str, "stage": str\|null}` |
| `result` | `BriefResult` (§3.3) — sent at most once, only when `status == "completed"` |
| `error` | error envelope `{"error": {...}}` |
| `done` | `{"status": "completed"\|"failed"\|"cancelled", "duration_ms": float}` — always the last frame |

`Node` = `ingest` (service-level, pre-graph) then the LangGraph nodes `load`, `retrieve`, `deduplicate`, `rank`,
`history`, `writer`, `claim_extractor`, `verifier`, `editor`, `finalize`. `round` is set only for `verifier`/`editor`:
`verifier` round `0` is the first pass, each `editor` pass increments the round (1..`max_rounds`), and the re-check
`verifier` carries the same round as the preceding `editor`. All other nodes send `round: null`. `node_finished.message`
equals the `Trace.message` for that node (already secret-free); `duration_ms` equals `Trace.duration_ms`.

```text
event: node_finished
id: 9
data: {"run_id":"run_3f9c0a1b2c3d4e5f","seq":9,"ts":"2026-12-15T08:00:02Z","node":"verifier","round":0,"status":"ok","duration_ms":41.7,"message":"Source comparison pass 1; revision required=True"}
```

### 3.3 `result` payload: `BriefResult`

| Field | Type | Notes |
| :--- | :--- | :--- |
| `run_id`, `created_at`, `status` | from `DigestRun` | `status == "completed"` |
| `verified` | bool | From `DigestRun.options.verify`, including when `items` is empty |
| `run_mode` | `"local" \| "byok"` | Derived from key presence |
| `backend`, `verification_backend` | str | From `DigestRun` |
| `profile` | `Profile` | Normalised profile actually used |
| `items` | `list[DigestItemView]` | Ranked order |
| `sources` | `list[SourceView]` | Every article referenced by any item `article_ids` or evidence; one entry per `article_id` |
| `warnings` | `list[str]` | `DigestRun.warnings` |
| `metrics` | `dict` | `DigestRun.metrics` (counts, latency, rounds; no secrets) |
| `trace` | `list[Trace]` | Already sanitised |
| `export_markdown` | str | Rendered by the `services` exporter (§6) |

`DigestItemView` = `DigestItem` **minus** `initial_claims` (never sent), with `claims: list[ClaimView]`,
`contradicted_claims: list[ClaimView]`, `match_tier` and `matched_keywords` (§5). `summary` is the `finalize` join of
published claims only (the writer draft is discarded); `translation` is the post-verification translation of those
claims.

`ClaimView` = `Claim` + `published: bool`:
- `claims`: `published: true` iff `verdict == "supported"` **and** `validate_evidence()` passes **and**
  `not suspicious(text)` (exact `finalize` gate).
- `contradicted_claims` (new `DigestItem` field): after each verifier pass, claims with `verdict == "contradicted"`
  that pass `validate_evidence()` **and** `not suspicious(c.text)` are copied there (dedup by `id`) before `edit()`
  drops them. Always `published: false`, never in `summary`, never exported; the UI shows the contradicting sentence.
- `unclear` / `not_mentioned` claims are never sent (except `verify=false` dev runs, §8).
- Required `rag` change (Wave 1): `edit()`/`finalize()` keep `contradicted_claims`.

`SourceView`: `{article_id, title, url, source, origin_type, published_at, content_kind, source_sentences,
source_expired}`. When `source_expired: true`, `title`, `source`, `origin_type`, `published_at` and `content_kind`
are nullable (`null` if absent from `runs.payload`); `article_id`, `url`, `source_sentences: []` and
`source_expired: true` are always present. Otherwise every field is set and `source_sentences: list[{"sentence_id": int, "text": str}]` is
`[{"sentence_id": i, "text": s} for i, s in enumerate(veribrief.core.text.sentences(article.content))]` — the exact
splitter used by `validate_evidence()`. `source_expired` is `false` for live results; history (§9) sets it to `true`
with `source_sentences: []` when the article was purged by TTL (the claim's `Evidence.quote` is still shown).
**Invariant** for every sent claim and evidence `e`, with `source_by_id = {s.article_id: s for s in sources}` and the
source not expired: `source_by_id[e.article_id].source_sentences[e.sentence_id].text == e.quote` and
`e.url == source_by_id[e.article_id].url`.

### 3.4 Cancel, reconnect, limits
- Client abort (`AbortController`) closes the connection; the server detects disconnect, stops before the next node,
  closes the `ProviderSession`, and saves the run with `status = "cancelled"` (no `result`).
- **No resume in Wave 1:** `Last-Event-ID` is ignored; reconnecting starts a new run with a new `run_id`.
- Vercel function `maxDuration = 60` s; run deadline `VERIBRIEF_RUN_TIMEOUT_S` = 55 s → `error` `timeout` + `done`,
  never a partial unverified result.
- Sync bridge: `Pipeline`, `ProviderSession` and `Repository` stay synchronous. `services.Workbench` runs the pipeline
  in a worker thread that pushes node events into a queue; the FastAPI SSE generator drains the queue (e.g.
  `anyio.to_thread`) and interleaves `: ping` keepalives.
- `ProviderError` → `error` `provider_error` (`stage` = failing node), message already redacted by `providers.py`.

## 4. Local Mode + BYOK

| Header | Rule |
| :--- | :--- |
| `X-LLM-Api-Key` | Optional; 16–512 printable ASCII chars, including values supplied by CLI `--llm-key-env`. Invalid values → `400 invalid_llm_endpoint`. Presence → `run_mode = "byok"`, `Credentials.has_llm` → `resolve_backend` picks `llm` |
| `X-LLM-Base-URL` | Optional; validated by `Credentials.valid_endpoint` (HTTPS, or HTTP only for `localhost`/`127.0.0.1`/`::1`; no userinfo/query/fragment). Default `https://api.openai.com/v1` |
| `X-LLM-Model` | Optional; 1–100 chars `[A-Za-z0-9._:/-]`. Default `Credentials.llm_model` |

- **Local mode is the default**: no headers → BM25 + LSA retrieval, `local` decision/verification backend, zero keys.
  The `RunOptions.mode`/`DigestRun.mode` value for this path is the legacy name `"demo"`; API clients read `run_mode`.
- Base URL or model without a key → `400 invalid_llm_endpoint` (avoids silently running Local while the user expects BYOK).
- BYOK-only features: LLM Crawl (`byok_required` error), Vietnamese translation (`language: "vi"` in Local mode runs
  but emits `warning` `translation_requires_byok`, matching current `finalize` behaviour).
- Server-side LLM SSRF guard: an `http://localhost` base URL is allowed by `valid_endpoint` for local CLI use only.
  In **deployed** mode the `X-LLM-Base-URL` host is DNS-resolved before any connection and rejected with
  `400 invalid_llm_endpoint` if any resolved IP is loopback/private/link-local/metadata/multicast/reserved. The guard
  is the single pure-stdlib helper `veribrief.core.net.resolve_public_host(host)` (`socket` + `ipaddress`), also used
  by `SafeFetcher`; `services` calls it before building `Credentials` (`api` only parses headers and calls
  `services`). `ProviderSession` keeps `follow_redirects=False`.
- Provider responses are limited to 2,000,000 bytes on the wire and after decoding. Exceeding either limit closes
  the response stream and returns a fixed provider error.

**Redaction policy:**
- `llm_api_key`, `jev_api_key` and `llm_base_url` are redacted from `DigestRun.error`, `Trace`, logs and error
  envelopes. The key is held only as `SecretStr` for the duration of the request; never logged (including access
  logs/headers dumps), never in `Trace`, `Usage`, `decisions`, SSE frames, exports, or persisted runs.
- Persisted runs store `llm_provider_host` (hostname only) and `llm_model`; the full base URL is never stored because
  its path may embed tokens. Field names: see `docs/STORAGE_DESIGN.md`.
- Frontend: key lives only in React state (`useState`); never `localStorage`, `sessionStorage`, cookies, URL, or
  service-worker caches. It is cleared on tab close.

## 5. Profile Filters & Relevance

`ProfileInput` (delta over `Profile`):

| Field | Type | Req | Constraints |
| :--- | :--- | :--- | :--- |
| `id` | str | no | Default `stable_id(json(profile), "p_")` |
| `name` | str | no | 1–100, default `"My brief"` |
| `interests` | list[str] | yes | 1–30 items, each 1–100 chars |
| `excluded_topics` | list[str] | no | ≤ 30 items, each 1–100 chars |
| `description` | str | no | ≤ 1000 chars |
| `filters.source_ids` | list[str] | no | Allow-list of `Source.id`, matched on the typed `Article.source_id` field; applies only to stored corpus articles — articles supplied in the request (paste/upload/ad-hoc web) always pass; empty = all |
| `filters.content_kinds` | list[`Article.content_kind`] | no | `demo` rejected; empty = all |
| `filters.languages` | list[str] | no | Matched on the typed `Article.language` field; untagged articles pass; empty = all |

`filters` is the persisted `ProfileFilters` (`docs/STORAGE_DESIGN.md`). `services.Workbench` applies it as a
pre-filter before retrieval; `days` and output `language` are request options (§3.1).

Per `DigestItemView` (both fields are `DigestItem` fields, persisted in `runs.payload`):
- `matched_keywords: list[str]` — the profile interests (and their expansion synonyms) whose `tokens()` occur in the
  item's title or content, as plain strings. The UI highlights them by splitting text into React text nodes (never
  HTML, never `dangerouslySetInnerHTML`); the server never returns markup.
- `match_tier: "in_profile"` — `matched_keywords` is non-empty (the item matched ≥ 1 interest or synonym).
- `match_tier: "filter_fill"` — if in-profile hits are `< top_k`, the remaining slots are filled with the other
  allowed articles (not excluded, inside `days`, passing `filters`, `published_at <= now`) ordered by
  `published_at desc, id asc`; `matched_keywords = []`. The UI labels them as such.
- **Out-of-circle articles** (any `excluded_topics` term present, `allowed_for_profile()` false) or articles failing
  `filters.*` are dropped before retrieval and never returned in `items`, `sources`, or `background`.

## 6. Export (**Wave 1**: client-side)

**Decision:** Wave 1 export is client-side from the `result` event. Serverless instances share no memory and Local runs
may not be persisted, so a `GET` would need storage that Local mode does not guarantee; the result is already gated.
To avoid two formatters, Markdown is rendered once by the `services` exporter and shipped as `export_markdown`.

- **Markdown:** `export_markdown` verbatim (copy or download `veribrief-<run_id>.md`).
- **JSON:** `BriefResult` with every item's `claims` filtered to `published == true`, `trace` removed
  (`veribrief-<run_id>.json`).
- Both contain only published claims, each with citations (`article_id`, `sentence_id`, `quote`, `url`); items with
  no published claims are listed as withheld with no text. No pre-verification text, no `contradicted_claims`, no keys.
- `verify=false` (dev) runs cannot be exported: `export_markdown` is empty, the UI disables export, and the
  server export returns `409 export_unverified`.
- Wave 2 adds `GET /api/briefs/{run_id}/export?format=md|json` for persisted history (§9), using the same exporter
  on `services.public_run(run)`.

## 7. Ops

### `GET /api/health` (**Wave 1**)
Auth none. Response `200`:

```json
{"status": "ok", "version": "0.1.0", "dev_mode": false,
 "modes": {"local": true, "byok": true, "llm_crawl": "byok_only"},
 "storage": {"backend": "supabase", "status": "ok"}, "db_configured": true}
```

`storage.backend`: `memory | sqlite | supabase`; `storage.status`: `ok | unavailable | not_configured`;
`db_configured: bool` = `DATABASE_URL` is set (the value is never returned). Never includes
`DATABASE_URL`, hosts, keys, env values, or provider endpoints. Degraded storage → `"status": "degraded"`, still `200`.

### `GET|POST /api/cron/refresh` (**Wave 2**)
Vercel Cron issues `GET`; `POST` is accepted for manual triggers. Header `Authorization: Bearer <CRON_SECRET>` compared
with `hmac.compare_digest`; missing/wrong → `401 unauthorized` (same body either way). No body. This is the only
route that uses the privileged (RLS-bypassing) DB connection. Fetches enabled shared sources only
(`owner_id IS NULL`) via `SafeFetcher`, upserts `web` articles with each source's `retention_hours`, then purges
expired non-pinned articles of all owners (`docs/STORAGE_DESIGN.md` §1.2). User-owned sources are not refreshed
by cron; they are refreshed on demand when that user runs a brief.

```json
{"fetched": 42, "inserted": 17, "updated": 25, "purged": 9,
 "errors": [{"source_id": "5b1c9e2a-0d4f-4c1e-9a7b-3f2e1d0c9b8a", "code": "fetch_failed"}], "errors_count": 1,
 "duration_ms": 8120.4}
```

`updated = fetched - inserted` (per batch: `len(batch) - upsert_articles(...)`); `errors_count = len(errors)`.

## 8. Dev Mode & CLI Split

`VERIBRIEF_DEV_MODE=true` (server env) enables:
- `options.*` overrides in `BriefRequest`: `backend`, `embedding`, `deduplicate`, `history`, `verify`, `routing`,
  `multi_agent`, `max_rounds`, `candidate_k`, `as_of`, `dataset` (`demo` allowed only here).
- `GET /api/dev/annotations?run_id=` (→ `list[Feedback]`) and `POST /api/dev/annotations` (`{run_id, claim_id,
  label: "correct" | "incorrect" | "unsure", note?}`) → `201 {"id": str}`. Stored via `Repository.add_feedback` /
  `list_feedback` (Memory/SQLite locally in Wave 1; Postgres in Wave 2).

When dev mode is off: **overrides are rejected** with `400 option_not_allowed` (explicit beats silently ignored —
a user never gets a different pipeline than they asked for); `/api/dev/*` returns `404 not_found`. With `verify=false`
(dev only): `summary = ""`, claims are emitted with `published: false`, items have `status: "unverified"`,
`export_markdown` is empty and export returns `409 export_unverified`.

CLI (all via `services.Workbench`; names are contract-level):

| Command | Purpose |
| :--- | :--- |
| `veribrief brief --profile P --input FILE\|URL… [--json]` | Same as `POST /api/briefs/stream`, prints progress + result |
| `veribrief export RUN_ID --format md\|json` | Same exporter as §6 |
| `veribrief refresh [--purge-only]` | Same as `/api/cron/refresh` |
| `veribrief eval --dataset demo\|live` | Offline evaluation metrics |
| `veribrief ablate --toggle deduplicate\|history\|verify\|routing\|multi_agent` | Ablations (CLI-only) |
| `veribrief experiment --config FILE` | Experiments incl. `sentence_transformer` / `cross_encoder` (`--extra models`) |
| `veribrief annotate RUN_ID` | Annotation without the web UI |

## 9. Wave 2 (contract sketch)

- **Auth:** `Authorization: Bearer <Supabase access token (JWT)>`, verified against Supabase JWKS. Repository calls run
  with the user's JWT so RLS (`owner_id = auth.uid()`) applies. RLS-bypassing connections
  (`SUPABASE_SERVICE_ROLE_KEY` or table owner) are used **only** by `/api/cron/refresh`.
  **JWT verification (binding):** tokens are verified with Supabase JWKS — fetch the project JWKS, look up the signing
  key by the token header `kid`, verify the RS256 signature, and require `iss` to be the Supabase project issuer
  (`https://<project-ref>.supabase.co/auth/v1`) and `aud` to be `authenticated` (plus a valid `exp`). The JWKS is
  cached in memory; on an unknown `kid` the cache is refreshed once and the lookup retried before rejecting with
  `401 unauthorized`. No shared-secret (`SUPABASE_JWT_SECRET`) fallback.
  Anonymous briefs (§3) keep working without auth on a per-request `MemoryRepository`; nothing from them is written
  to Postgres or added to history.
- **Persistence:** an authenticated run is stored once at its terminal state as `services.public_run(run)` (strips
  `decisions`, `initial_claims`, pre-finalize `summary`); history and export read the same projection.
- **Endpoints** (all `401` without JWT; other users' rows → `404`, never `403`, to avoid id probing):

| Method + path | Body / query | Response |
| :--- | :--- | :--- |
| `GET /api/profiles` | — | `list[Profile]` |
| `POST /api/profiles` | `ProfileInput` | `201 Profile` |
| `PATCH /api/profiles/{id}` · `DELETE /api/profiles/{id}` | partial `ProfileInput` | `200 Profile` · `204` |
| `GET /api/sources` · `POST /api/sources` | `SourceInput = {kind: "rss"\|"github"\|"arxiv"\|"web", locator: str, retention_hours?: int}` | `list[Source]` · `201 Source` |
| `DELETE /api/sources/{id}` | — | `204` |
| `POST /api/briefs/stream` | `BriefRequest` + `profile_id?`, `use_stored_corpus: bool` | SSE (§3); run persisted with `owner_id` |
| `GET /api/briefs?limit=&cursor=` | — | `{items: [{run_id, created_at, status, supported_count, contradicted_count}], next_cursor}` (keyset on `created_at desc, run_id desc`) |
| `GET /api/briefs/{run_id}` | — | `BriefResult`; purged articles → `SourceView.source_expired: true`, `source_sentences: []`, metadata fields nullable (§3.3) |
| `GET /api/briefs/{run_id}/export?format=md\|json` | — | `text/markdown` or `application/json`, same rules as §6 |
| `GET /api/metrics/adlc?group_by=prompt_version\|pipeline_version&from=&to=` | — | `{series: [{version, runs, supported, contradicted, supported_ratio, avg_latency_ms}]}` |

`Source` = `{id, kind, locator, retention_hours, name, enabled, shared}`; `locator` is an https URL (`rss`/`web`),
`owner/repo` (`github`) or a category such as `cs.CL` (`arxiv`); `retention_hours > 0`, omitted = system default.
Field → column → method mapping: `docs/STORAGE_DESIGN.md` §4. Metrics aggregate only the caller's runs (RLS).

## 10. Sequence Diagram — SSE Brief Flow

```mermaid
sequenceDiagram
    actor Browser as Browser (React 19)
    participant API as FastAPI (/api/briefs/stream)
    participant WB as Workbench (services)
    participant ING as Ingestion (SafeFetcher)
    participant LG as LangGraph Pipeline
    participant PS as ProviderSession

    Browser->>API: POST BriefRequest (optional X-LLM-Api-Key, X-LLM-Base-URL, X-LLM-Model)
    Note over Browser: BYOK key lives in React memory only
    API->>API: Validate schema, sizes, dev-only options, parse X-LLM-* headers
    API->>WB: stream_brief(request, llm_headers)
    WB->>WB: core.net.resolve_public_host(base URL host), build Credentials (SecretStr)
    alt invalid before stream
        WB-->>API: validation error
        API-->>Browser: 4xx JSON error envelope
    end
    WB-->>API: event run_started
    API-->>Browser: SSE run_started
    WB->>ING: normalise paste and upload, fetch web URLs (SSRF + robots.txt)
    ING-->>WB: Articles (synthetic veribrief URLs for non-web)
    WB-->>API: event node_finished (ingest) and warning per failed URL
    API-->>Browser: SSE node_finished, warning
    WB->>WB: pre-filter by profile filters, start worker thread + event queue
    WB->>LG: execute(articles, profile, options)
    loop load, retrieve, deduplicate, rank, history
        LG-->>WB: node_started then node_finished (duration_ms)
        WB-->>API: queue drain
        API-->>Browser: SSE node_started, node_finished
    end
    LG->>PS: writer, then claim_extractor (Local or BYOK)
    LG-->>WB: node_started then node_finished (writer, claim_extractor)
    WB-->>API: queue drain
    API-->>Browser: SSE node_started, node_finished
    loop verifier and editor rounds (max_rounds)
        LG->>PS: verify claims (never cross_encoder)
        LG-->>WB: node_finished (verifier or editor, round)
        WB-->>API: queue drain
        API-->>Browser: SSE node_finished
    end
    LG->>LG: finalize evidence gate (supported + validate_evidence)
    LG-->>WB: DigestRun (no keys)
    WB-->>API: event result (published claims, source_sentences, export_markdown) then done
    API-->>Browser: SSE result, done (completed)
    Note over Browser,API: ": ping" every 15 s of silence. Client abort cancels the run, error is always followed by done
```

## 11. Wave 1 Compatibility Table

| AGENTS.md §2 Wave 1 item | Satisfied by |
| :--- | :--- |
| 1. Flexible inputs (`upload \| paste \| web`, no false `canonical_url` rejection) | `BriefRequest.inputs[].origin_type`, §2 identity rule (`veribrief://` synthetic URLs) |
| 2. Interactive Citation | `result.sources[].source_sentences`, `ClaimView.evidence[].sentence_id`, invariant in §3.3; contradicted claims with `published: false` |
| 3. Real-time LangGraph SSE | `POST /api/briefs/stream`, `node_started`/`node_finished` with `round`, `duration_ms` |
| 4. Local default + BYOK | No headers = Local; `X-LLM-Api-Key`/`X-LLM-Base-URL`/`X-LLM-Model`; §4 redaction |
| 5. Quick export (Markdown/JSON) | `result.export_markdown`, client JSON export (§6) |
| 6a. Vietnamese Unicode tokenizer | Transparent: affects `matched_keywords`, retrieval; no API field |
| 6b. Interest expansion | `matched_keywords` includes synonyms; `match_tier` |
| 6c. Out-of-circle filter + safe highlighting | `excluded_topics` never returned; `matched_keywords` as plain strings for text-node highlighting |
| 6d. Retention TTL | `retention_hours`/`expires_at` purge in `/api/cron/refresh` and `veribrief refresh` (STORAGE_DESIGN) |
| 6e. Clean main UI + dev gating | `VERIBRIEF_DEV_MODE`, `option_not_allowed`, `/api/dev/*` 404, CLI-only ablations (§8) |

## 12. Open Questions

1. `RunOptions.mode`/`DigestRun.mode` value `"demo"` for the Local path is a confusing legacy name; renaming is out of
   scope here (API exposes `run_mode`).
2. Retention TTL in Wave 1 runs only through `veribrief refresh` (CLI) since cron is Wave 2 — confirm acceptable.
