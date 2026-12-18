# VeriBrief Architecture Specification (Wave 1 & Wave 2)

> **Status:** Binding architecture specification for Wave 1 (2-week core delivery) and Wave 2 (expansion).
> **Companion Contracts:** `docs/API_CONTRACT.md` (HTTP/SSE schemas) and `docs/STORAGE_DESIGN.md` (`Repository` protocol & Supabase schema).

---

## 1. Context

VeriBrief is an evidence-first personalized technology brief platform where every published claim is verified against exact 0-based source sentences (`veribrief.core.text.sentences()`).
Production deploys on **Vercel** — static React 19 + TypeScript (strict) + Tailwind CSS v4 frontend (`frontend/`) paired with a FastAPI Serverless backend at `api/index.py` (Python `>=3.11`) — backed by **Supabase Postgres** via the **Transaction Pooler (port `6543`, `DATABASE_URL`)**.
Local tests and offline CLI workflows run against interchangeable `MemoryRepository` and `SQLiteRepository` adapters with zero external infrastructure.
**Local mode** (BM25 + LSA via `numpy`, extractive/local verification) is the free, zero-key default that executes end-to-end without API keys; **BYOK (Bring Your Own Key)** is optional and strictly transient in browser memory.
To satisfy Vercel's `< 250 MB` serverless bundle ceiling, heavy ML libraries (`torch`, `sentence-transformers`, `transformers`) are forbidden from core runtime dependencies and remain optional lazy-imports for local/CLI research only.

---

## 2. Layer Architecture Diagram

Solid arrows inside Python packages denote the **only allowed import direction** (`api/cli → services → rag/ingestion/storage → core`). `frontend` communicates with `api` exclusively over HTTP/SSE. Dashed nodes and dashed arrows mark **Wave 2** additions.

```mermaid
graph TD
    subgraph fe_zone["Frontend (React 19 / Vercel Static)"]
        frontend["frontend (React 19 + TS + Tailwind v4)"]
        adlc_ui["ADLC Evaluation Dashboard (Wave 2)"]
    end

    subgraph edge_zone["Backend Serverless (api/index.py) & CLI"]
        api["api (FastAPI Serverless api/index.py)"]
        cron["Vercel Cron /api/cron/refresh (Wave 2)"]
        cli["cli (CLI & Offline Ablations)"]
    end

    subgraph app_zone["Core & RAG (LangGraph)"]
        services["services (Workbench Facade + SSE + Export + Discover/Retrieve)"]
        rag["rag (LangGraph Pipeline + Retrieval + Decisions)"]
        ingestion["ingestion (SafeFetcher + Crawlers + Normalizers)"]
        storage["storage (Repository Protocol + Adapters)"]
        core["core (models + config + text)"]
    end

    subgraph ext_zone["External Providers (BYOK / Local)"]
        providers["BYOK LLM / Jev HTTP APIs (Optional)"]
    end

    subgraph db_zone["Supabase (Postgres Pooler :6543 + Auth)"]
        supa_db["Supabase Postgres (Transaction Pooler :6543)"]
        supa_auth["Supabase Auth + RLS (Wave 2)"]
    end

    frontend -->|"HTTP JSON / SSE (Phase 8: discover, retrieve)"| api
    adlc_ui -.->|"HTTP (Wave 2)"| api
    cron -.->|"Bearer CRON_SECRET (Wave 2)"| api

    api --> services
    cli --> services
    services --> rag
    services --> ingestion
    services --> storage
    rag -->|"storage.base Protocol only"| storage
    rag --> core
    ingestion --> core
    storage --> core

    rag -->|"HTTPS (Optional BYOK)"| providers
    storage -->|"SQL / Pooler :6543"| supa_db
    api -.->|"JWT Auth (Wave 2)"| supa_auth
    supa_auth -.->|"RLS Policies (Wave 2)"| supa_db

    classDef wave2 stroke-dasharray: 5 5,stroke-width: 2px
    class adlc_ui,cron,supa_auth wave2
```

---

## 3. Allowed-Imports Matrix

Unidirectional layering is mandatory: `api/cli → services → rag/ingestion/storage → core`. No circular imports are permitted.

| Package | May Import | Must Never Import |
| :--- | :--- | :--- |
| `core` (`src/veribrief/core/`) | Python stdlib (`core.net`: `socket` + `ipaddress` only), `pydantic` v2, `python-dotenv` (config only) | Any other `veribrief.*` layer, HTTP frameworks (`fastapi`, `httpx`), DB drivers (`sqlite3`, Postgres drivers), `langgraph`, or ML packages |
| `rag` (`src/veribrief/rag/`) | `veribrief.core`, `veribrief.storage.base` (the `Repository` Protocol only), `langgraph`, `httpx`, `numpy`; lazy-only `sentence_transformers` inside `[project.optional-dependencies].models` | Concrete `storage` adapters (`MemoryRepository`, `SQLiteRepository`, `SupabasePostgresRepository` — `rag` receives a `Repository` instance via `services`), `ingestion`, `services`, `api`, `cli`, FastAPI, DB drivers |
| `ingestion` (`src/veribrief/ingestion/`) | `veribrief.core` (incl. `core.net` IP guard), `httpx`, stdlib/lightweight feed & text parsers | `rag`, `storage`, `services`, `api`, `cli`, FastAPI, DB drivers, `langgraph` |
| `storage` (`src/veribrief/storage/`) | `veribrief.core`, adapter-scoped DB drivers (`sqlite3`, Postgres driver for `SupabasePostgresRepository`) | `rag`, `ingestion`, `services`, `api`, `cli`, FastAPI, `langgraph` |
| `services` (`src/veribrief/services/`) | `veribrief.core` (incl. `core.net` for `X-LLM-Base-URL`), `veribrief.rag`, `veribrief.ingestion`, `veribrief.storage` | `api` (FastAPI/Starlette), `cli`, `frontend`, concrete HTTP request/response objects |
| `api` (`api/index.py`) | `veribrief.services`, `veribrief.core` (DTOs), FastAPI/Starlette; parses headers only | `rag` internals, `ingestion`, concrete `storage` adapters (wire via `services`), `cli`, `sentence_transformers` |
| `cli` (`src/veribrief/cli/`) | `veribrief.services`, `veribrief.core`, CLI argument parsing; optional `--extra models` only in offline experiment commands | `api`, `frontend`, or duplicated business logic bypassing `Workbench` |
| `frontend` (`frontend/`) | React 19, TypeScript (strict), Tailwind CSS v4; communicates with `api` via HTTP/JSON & SSE only | Python modules, Supabase Service Role keys, raw HTML rendering (`dangerouslySetInnerHTML`) |

**LLM Crawl layering:** `services.Workbench` calls `ingestion.SafeFetcher` to fetch the page, then `rag.ProviderSession` to extract the article text. `ingestion` never imports `rag`.

**Bundle & Optional ML Constraint:** `sentence-transformers`, `torch`, and `transformers` MUST NEVER appear in `[project.dependencies]` or Vercel `requirements.txt` (`< 250 MB` limit). `sentence_model()` (`rag/retrieval.py`) and `cross_encoder()` (`rag/decisions.py`) must keep lazy `import sentence_transformers` inside the function body.

---

## 4. Request Flow & Real-Time SSE Streaming

The browser streams brief generation over `text/event-stream` (`POST /api/briefs/stream`). Optional BYOK headers (`X-LLM-Api-Key`, `X-LLM-Base-URL`, `X-LLM-Model`) are parsed by `api` and passed to `services`, which DNS-checks `X-LLM-Base-URL` with `veribrief.core.net` and wraps them in `Credentials` (`SecretStr`); they are redacted before any log, trace, or error response.

```mermaid
sequenceDiagram
    actor Browser as Browser (React 19)
    participant API as FastAPI (/api/briefs/stream)
    participant WB as Workbench (services)
    participant IO as Ingestion and Storage
    participant LG as LangGraph Pipeline (rag)
    participant PS as ProviderSession (BYOK / Local)

    Browser->>API: POST /api/briefs/stream (profile, inputs, options, optional X-LLM-* headers)
    Note over Browser,API: BYOK X-LLM-Api-Key stays in React memory only (never localStorage, cookies, URL, DB, or logs)
    API->>API: Parse X-LLM-* headers (never logged)
    API->>WB: stream_brief(request, llm_headers)
    WB->>WB: Deployed mode core.net.resolve_public_host(X-LLM-Base-URL host), build Credentials (SecretStr)
    WB-->>API: run_started
    API-->>Browser: SSE run_started
    WB->>IO: SafeFetcher for web, normalize paste/upload, per-request MemoryRepository
    IO-->>WB: Scoped articles (demo/live isolated, future-dated excluded)
    WB-->>API: node_finished (ingest), warning per failed item
    API-->>Browser: SSE node_finished, warning
    WB->>LG: Execute StateGraph in a worker thread (injected Repository + Credentials)
    LG->>IO: save_run (start, status running)

    LG->>LG: load -> retrieve (BM25 + LSA) -> deduplicate -> rank -> history
    LG-->>WB: node_started / node_finished per node (event queue)
    WB-->>API: Drain queue into SSE frames
    API-->>Browser: SSE node_started, node_finished

    LG->>PS: writer -> claim_extractor (Local default or bounded BYOK HTTP call)
    PS-->>LG: Draft claims (secrets redacted on ProviderError)
    LG-->>WB: node_started / node_finished (writer, claim_extractor)
    WB-->>API: Drain queue into SSE frames
    API-->>Browser: SSE node_started, node_finished

    loop Verifier / Editor refinement (up to max_rounds)
        LG->>PS: verifier (local/llm/jev, cross_encoder forbidden) + validate_evidence()
        PS-->>LG: Claim verdicts (supported/contradicted/not_mentioned/unclear)
        LG->>LG: keep valid contradicted claims aside, editor drops or revises unsupported claims
        LG-->>WB: node_finished (verifier, editor, round)
        WB-->>API: Drain queue into SSE frames
        API-->>Browser: SSE node_finished
    end

    LG->>LG: finalize (Evidence Gate: supported claims passing validate_evidence() only)
    LG->>IO: save_run (terminal state, no API keys stored)
    LG-->>WB: Evidence-gated DigestRun
    WB-->>API: result (BriefResult with 0-based source_sentences) then done
    API-->>Browser: SSE result, done
    Note over Browser,API: ": ping" keepalive every 15 s, failures send error then done
```

SSE event names are defined once in `docs/API_CONTRACT.md` §3.2: `run_started`, `node_started`, `node_finished`,
`warning`, `result`, `error`, `done`. Per-node progress flows only through these events, never through storage.

### 4.1 Phase 8 User flow: Discover → optional Retrieve → on-demand verify

The main User UI no longer starts with a full pipeline run. It opens on a stored feed (0 LLM calls), can narrow it with
a two-step search, and runs LangGraph + the Evidence Gate only for the cards the reader selects. Logic lives in
`services/discover.py`, which calls `rag.retrieval` (`CorpusIndex`, `expanded_query`, `matched_keywords`,
`allowed_for_profile`), `rag.decisions.DecisionEngine.rank` (query-aware LLM branch) and the `Repository` Protocol.
`api/index.py` only parses params, body, headers and the optional user. `services` normalises `filters.source_ids`
(owned overrides of default sources also match the shared `Source.id`) before `allowed_for_profile()`. Step 1 indexes
one lead chunk per article (`title + content[:1200]`): query scoring < 50 ms on a built index, cold step 1 ≤ 300 ms
on 500 articles, with no cache layer. Contract: `docs/API_CONTRACT.md` §13, §14, §3.1.

```mermaid
sequenceDiagram
    actor Browser as Browser (React 19)
    participant API as FastAPI (api/index.py)
    participant SVC as services (discover.py + Workbench)
    participant ST as Repository (reader or user scope)
    participant RAG as rag (CorpusIndex + DecisionEngine)
    participant PS as ProviderSession (Server AI or BYOK)

    Browser->>API: GET /api/discover?topic=for_you&days=7 (optional Bearer)
    API->>SVC: discover(params, user)
    SVC->>ST: articles("live"), list_sources(), list_profiles()
    ST-->>SVC: Visible, unexpired, published articles
    SVC->>RAG: allowed_for_profile, CorpusIndex BM25 + LSA, matched_keywords
    RAG-->>SVC: Scores and match tiers (no LLM, no fetch)
    SVC-->>API: DiscoverResponse (filters first, then newest 500)
    API-->>Browser: 200 DiscoverCard list

    opt Two-step search
        Browser->>API: POST /api/retrieve (query, active profile, optional X-LLM-* headers)
        Note over Browser,API: X-LLM-Api-Key stays in React memory only
        API->>SVC: retrieve(request, headers, user)
        SVC->>ST: articles("live")
        SVC->>RAG: Step 1 local BM25 + LSA + synonyms, top 24 candidates
        alt LLM credentials resolve
            SVC->>PS: DecisionEngine.rank(query, 500-char excerpts), one batch call, 20 s deadline, 8 s per attempt
            PS-->>SVC: RankedOutput (failover gemini, groq, openai for Server AI)
            SVC-->>API: RetrieveResponse (reranked true) or 502 provider_error, stage rerank
        else Local mode
            SVC-->>API: RetrieveResponse (reranked false, local reasons)
        end
        API-->>Browser: 200 RetrieveHit list or error envelope
    end

    Browser->>API: POST /api/briefs/stream (profile, article_ids)
    API->>SVC: stream_brief(request, headers)
    SVC->>ST: articles("live"), validate every ID before streaming
    alt Any ID unknown, expired, demo, filtered or not visible (days not applied)
        SVC-->>API: 422 invalid_request
        API-->>Browser: JSON error envelope
    else All IDs valid
        SVC->>RAG: LangGraph pipeline over the selected articles only
        RAG->>PS: writer, claim_extractor, verifier (P7 failover)
        RAG-->>SVC: Evidence-gated DigestRun
        SVC-->>API: run_started, node frames, result, done
        API-->>Browser: SSE frames with source_sentences
    end
```

The legacy `web.sources` preset path (`read_brief_corpus`, newest 10 per shared source) remains for the CLI and Dev
Studio but is not used by the main User UI.

---

## 5. File Migration Table

Every existing file in `src/veribrief/` maps to its target layered location below.

| Current Path | Target Path | Phase / Task | Notes |
| :--- | :--- | :--- | :--- |
| `src/veribrief/__init__.py` | `src/veribrief/__init__.py` | Phase 1 (P1-06) | Keep exact public re-exports; update internal imports to `core.*` / `rag.*` |
| `src/veribrief/models.py` | `src/veribrief/core/models.py` | Phase 1 (P1-06) | Pure Pydantic v2 `Record` contracts (`extra="forbid"`) |
| `src/veribrief/config.py` | `src/veribrief/core/config.py` | Phase 1 (P1-06) | `Credentials`, endpoint validation, `data_directory()` |
| `src/veribrief/text.py` | `src/veribrief/core/text.py` | Phase 1 (P1-06) | `tokens()`, `sentences()`, `canonical_url()`, `suspicious()` |
| *(new file)* | `src/veribrief/core/net.py` | Wave 1 (post-P1) | Pure-stdlib DNS/IP guard `resolve_public_host(host) -> list[IPAddress]`, raises on loopback/private/link-local/metadata/multicast/reserved; used by `SafeFetcher` and `services` |
| `src/veribrief/retrieval.py` | `src/veribrief/rag/retrieval.py` | Phase 1 (P1-06) | Chunking, BM25 + LSA, RRF, lazy `sentence_model()` |
| `src/veribrief/decisions.py` | `src/veribrief/rag/decisions.py` | Phase 1 (P1-06) | `validate_evidence()`, `DecisionEngine`, lazy `cross_encoder()` |
| `src/veribrief/pipeline.py` | `src/veribrief/rag/pipeline.py` | Phase 1 (P1-06) | LangGraph `Pipeline` (`StateGraph`) and backend routing |
| `src/veribrief/providers.py` | `src/veribrief/rag/providers.py` | Phase 1 (P1-06) | Bounded `ProviderSession` and secret-safe `ProviderError` |
| `src/veribrief/engine.py` | `src/veribrief/rag/engine.py` | Phase 1 (P1-06) | Public `build_index()` and `run_rag()` entry points |
| `RunStore` & `_MemoryStore` (in `pipeline.py`) | `src/veribrief/storage/base.py`, `storage/memory.py` | Phase 1 (P1-07) | Deleted from `rag`; `rag/pipeline.py` imports `from veribrief.storage.base import Repository`, the only Protocol (`docs/STORAGE_DESIGN.md` §1.4) |
| *(new package)* | `src/veribrief/ingestion/` | Wave 1 (post-P1) | `SafeFetcher`, RSS/GitHub/arXiv crawlers, `origin_type` normalizers (LLM Crawl extraction is orchestrated by `Workbench`, §3) |
| *(new package)* | `src/veribrief/services/` | Wave 1 (post-P1) | `Workbench` facade, SSE generator, Markdown/JSON exporters |
| *(new package)* | `src/veribrief/cli/` | Wave 1 (post-P1) | CLI runner, offline evaluation, ablation/experiment commands |
| *(new entry point)* | `api/index.py` (repo root) | Wave 1 (post-P1) | Vercel FastAPI Serverless app (`/api/health`, SSE briefs, `/api/cron/refresh`) |
| *(new app)* | `frontend/` (repo root) | Wave 1 (post-P1) | React 19 + TypeScript (strict) + Tailwind CSS v4 static UI |
| *(new file)* | `src/veribrief/services/discover.py` | Phase 8 | `GET /api/discover` and `POST /api/retrieve` logic, `DISCOVER_TOPICS`, caps and constants (`docs/API_CONTRACT.md` §13, §14) |

New packages `ingestion/`, `services/`, `cli/`, `api/index.py`, and `frontend/` are planned for Wave 1 implementation and are **not** created during Phase 1 specs/refactor. Add minimal `__init__.py` files for `src/veribrief/core/` and `src/veribrief/rag/` during P1-06.

**Required `rag` behaviour changes (Wave 1, not part of the P1-06 move):**
- `DigestItem.contradicted_claims`: after each verifier pass, `contradicted` claims passing `validate_evidence()` and `not suspicious(c.text)` are kept there (dedup by `id`) before `edit()` drops them; never published (`docs/API_CONTRACT.md` §3.3).
- `Pipeline` calls `save_run()` only at start and at the terminal state (`completed|failed|cancelled`), not per node (P1-07).

---

## 6. Migration Conventions (Binding for Task P1-06)

1. **Git History & Zero Behaviour Change:** Move every existing module with `git mv` so Git blame/history is preserved; do not alter runtime logic during the move.
2. **No Shim / Compatibility Modules:** Update all imports in `tests/` directly to the new module paths (`veribrief.core.*`, `veribrief.rag.*`). **Do not** create shim or re-export modules at the old paths.
3. **Stable Package Public API:** Preserve the exact public re-exports in `src/veribrief/__init__.py` (`Article`, `Claim`, `CorpusIndex`, `Credentials`, `DigestItem`, `DigestRun`, `Evidence`, `Profile`, `RunOptions`, `Trace`, `build_index`, `run_rag`, plus `__version__`).
4. **Absolute Intra-Package Imports:** All imports inside `src/veribrief/` MUST be absolute (e.g., `from veribrief.core.text import sentences`, `from veribrief.rag.retrieval import CorpusIndex`).
5. **Verification Gate:** After moving files, both `uv run ruff check .` and `uv run pytest -v` must pass cleanly without modifying test assertions.

---

## 7. Non-Negotiable Invariants

| Invariant (`AGENTS.md` §3) | Enforcing Layer(s) | Enforcement Mechanism |
| :--- | :--- | :--- |
| **Evidence Gate** | `rag/decisions.py`, `rag/pipeline.py`, `services` | Only claims with `verdict == "supported"` passing `validate_evidence()` (valid `article_id`, 0-based `sentence_id`, exact `quote == sentences(article.content)[sentence_id]`, `Evidence.url == Article.url` for every origin, `not suspicious(quote)`) are published in `finalize` and exported. Pre-verification writer text is never exported. |
| **Cross-Encoder Scope** | `rag/decisions.py` | `DecisionEngine` allows `cross_encoder` (BGE) for `rank()` and `same_event()` deduplication only; `verify()` explicitly rejects `cross_encoder`. |
| **Demo / Live Isolation & Future-Date Exclusion** | `storage`, `services`, `rag/pipeline.py` | `demo` fixtures and `live` data are partitioned by dataset; articles with `published_at > as_of/now` are excluded at load; provider/API errors never fall back to `demo` output. Discover, Retrieve and `article_ids` read only live, non-demo, unexpired, published articles; a failed rerank is `provider_error`, never the local order or demo. |
| **Secret Hygiene & BYOK Redaction** | `frontend`, `api`, `rag/providers.py`, `rag/pipeline.py` | BYOK key stays in React memory only; `api` wraps headers in `SecretStr` and redacts keys from logs/traces/errors; `ProviderError` and `Pipeline` strip `llm_api_key`, `jev_api_key` and `llm_base_url` from `run.error`, traces, logs and error envelopes; persisted runs keep only `llm_provider_host` + `llm_model`. `.env` and server secrets are never logged or committed. |
| **Untrusted Input Defense (SSRF, Injection, XSS)** | `ingestion`, `core/net.py`, `services`, `core/text.py`, `rag/providers.py`, `frontend` | `ingestion.SafeFetcher` blocks loopback/link-local/private IPs and enforces `robots.txt`; in deployed mode `X-LLM-Base-URL` is DNS-resolved by `services` and rejected (`400 invalid_llm_endpoint`) by the **same** guard, `veribrief.core.net.resolve_public_host()` (no duplicate); `ProviderSession` disables redirects (`follow_redirects=False`); `canonical_url()`/`safe_link()` apply to `web` only; `suspicious()` + system prompt boundaries mitigate prompt injection (including Retrieve rerank reasons); `frontend` renders escaped React text nodes only (never `dangerouslySetInnerHTML`). |
| **Vercel Bundle Limit (`< 250 MB`)** | `pyproject.toml`, `rag/retrieval.py`, `rag/decisions.py` | Heavy ML binaries excluded from core dependencies; `sentence_transformers` lazy-imported only under `[project.optional-dependencies].models`. |
| **Language Convention** | All layers | Code identifiers, schemas, logs, and pipeline prompts in English; user-facing UI copy and Vietnamese docs in clear Vietnamese (or bilingual). |

---

## 8. Wave 1 & Wave 2 Roadmap Mapping

| Wave | Roadmap Item (`AGENTS.md` §2) | Owning Layer(s) | Contract Document |
| :--- | :--- | :--- | :--- |
| **Wave 1** | Flexible web inputs (`origin_type: upload \| paste \| web`) | `core`, `ingestion`, `storage`, `services`, `api`, `frontend` | `docs/API_CONTRACT.md`, `docs/STORAGE_DESIGN.md` |
| **Wave 1** | Interactive citation (`source_sentences` 0-based highlighting) | `core`, `services`, `api`, `frontend` | `docs/API_CONTRACT.md` |
| **Wave 1** | Real-time LangGraph streaming / SSE (`text/event-stream`) | `rag`, `services`, `api`, `frontend` | `docs/API_CONTRACT.md` |
| **Wave 1** | Local default + BYOK mode (`X-LLM-*` headers) | `core`, `rag`, `services`, `api`, `frontend` | `docs/API_CONTRACT.md` |
| **Wave 1** | Quick result export (Markdown / JSON) | `services`, `api`, `frontend` | `docs/API_CONTRACT.md` |
| **Wave 1** | CS311 backlog: Vietnamese Unicode tokenizer (`tokens()`) | `core`, `rag` | `docs/API_CONTRACT.md` *(behavior reflected in search/citations)* |
| **Wave 1** | CS311 backlog: Interest expansion | `core`, `rag`, `services` | `docs/API_CONTRACT.md`, `docs/STORAGE_DESIGN.md` |
| **Wave 1** | CS311 backlog: Out-of-circle filtering & safe keyword highlighting | `rag`, `services`, `frontend` | `docs/API_CONTRACT.md` |
| **Wave 1** | CS311 backlog: Retention TTL (`retention_hours` / `days`) | `core`, `storage`, `services`, `api` | `docs/STORAGE_DESIGN.md`, `docs/API_CONTRACT.md` |
| **Wave 1** | CS311 backlog: Clean main UI & `VERIBRIEF_DEV_MODE` gating | `api`, `cli`, `frontend` | `docs/API_CONTRACT.md` |
| **Wave 2** | Supabase Auth + RLS (profiles, sources, brief history) | `storage`, `services`, `api`, `frontend` | `docs/STORAGE_DESIGN.md`, `docs/API_CONTRACT.md` |
| **Wave 2** | Vercel Cron (`/api/cron/refresh`, `CRON_SECRET`, TTL purge) | `ingestion`, `storage`, `services`, `api` | `docs/API_CONTRACT.md`, `docs/STORAGE_DESIGN.md` |
| **Wave 2** | ADLC evaluation dashboard (`supported` vs `contradicted`, latency) | `storage`, `services`, `api`, `cli`, `frontend` | `docs/STORAGE_DESIGN.md`, `docs/API_CONTRACT.md` |
| **Phase 8** | Instant Discover feed (`GET /api/discover`, 0 LLM calls), two-step search (`POST /api/retrieve`, local top 24 + one LLM rerank), on-demand verify (`BriefRequest.article_ids`); legacy `web.sources` presets kept for CLI and Dev Studio | `rag`, `services`, `api`, `frontend` | `docs/API_CONTRACT.md` §3.1, §13, §14 |

---

## 9. Resolved Questions

1. **`Repository` typing in `rag`** — Lead decision #1: the Protocol lives only in `src/veribrief/storage/base.py`; `rag` imports it, never concrete adapters; no duplicate `RunStore`.
2. **Sync vs async** — Lead decision #2: `Pipeline`, `ProviderSession`, `Repository` stay synchronous; `Workbench` runs the pipeline in a worker thread and the SSE generator drains an event queue.
3. **Vercel SSE duration & keepalive** — Lead decision #3: `: ping` every 15 s, `maxDuration = 60`, run timeout 55 s ending in `error` (`timeout`), never a partial unverified result.
4. **Non-web `Evidence.url`** — Lead decision #4: `Article.url = "veribrief://<origin_type>/<id>"`; `validate_evidence()` checks `Evidence.url == Article.url` for every origin; `canonical_url()`/`safe_link()` apply to `web` only.
