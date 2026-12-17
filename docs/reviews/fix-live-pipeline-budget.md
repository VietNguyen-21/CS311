# LPB-03 review of the live pipeline budget

**Hold the merge.** Two blocking findings remain in `9aaf2aa...7f3b1c3` on `VietNguyen-21/fix/live-pipeline-budget`. All five automated checks passed. Additional in-memory tests used synthetic credentials and HTTPX mock transports.

## Findings

### B1 · blocking · Repeated evidence pointers survive publication

`src/veribrief/rag/decisions.py:342-373` checks for duplicate decision rows, scope and bounds. It never checks uniqueness of the `(article_id, sentence_id)` pairs inside a decision. The duplicate case in `tests/test_live_pipeline_budget.py:153-167` repeats a whole decision.

In a five-item run, one supported decision included the same valid pointer twice. The final brief retained that claim as supported with two identical citations. A second supported decision with `evidence=[]` became unclear through the later generic evidence check, kept confidence 0.9 and missed the prescribed reason. The first pass reported zero blocked claims.

Route duplicate pairs and empty evidence for supported or contradicted verdicts through the existing per-claim block at line 350. Assert zero confidence, no evidence, the reason `Invalid or omitted verifier pointer; blocked`, the correct blocked count and an unchanged valid sibling. Keep distinct citations and legitimate abstentions valid.

### B2 · blocking · A provider can stall runs without a deadline for days

`src/veribrief/rag/providers.py:191-201` checks the platform timer limit and an optional deadline. Direct pipelines (`src/veribrief/rag/pipeline.py:156`) and evaluations (`src/veribrief/services/evaluate.py:164`) create sessions without a deadline. In that case `src/veribrief/core/net.py:38-53` accepts the entire provider delay. The HTTP request timeout does not bound that sleep.

With a mock returning HTTP 429 and `Retry-After: 86400`, a spy on `RequestBudget.pause` recorded two 86,400-second waits across three attempts. No real sleep was used. Apply a finite retry wait budget even without a deadline and return the classified failure immediately when the requested delay exceeds it. Test this path with both seconds and a far-future date.

### N1 · non-blocking · Optional LLM crawl loses the failed node trace

`src/veribrief/services/workbench.py:378-406` creates the ingest trace only after the crawl returns. A provider exception reaches the outer handler at `src/veribrief/services/workbench.py:328-329` first. A mocked BYOK crawl returning 429 produced `node_started(ingest)`, `error(rate_limit)`, `done(failed)` and an empty stored trace. The ordinary writer failure path has both the paired event and trace. Emit and persist a sanitized failed ingest event with the same code and kind before returning the terminal error.

## Checklist

| # | Result | Evidence |
|---|---|---|
| 1 | PASS | Per-claim item scope is built at `src/veribrief/rag/pipeline.py:725-734` and checked at `src/veribrief/rag/decisions.py:340-348`. The final gate rebuilds summaries from supported claims, checks exact evidence and rejects suspicious quotes and claim text (`pipeline.py:719-720,832-850`, `decisions.py:65-75`). Public projection drops drafts and diagnostics. Exports require verification and published claims (`src/veribrief/services/export.py:89-111`). B1 repeats a valid in-scope citation. |
| 2 | **B1 · blocking** | Missing or duplicate decision rows, malformed pointers, unknown articles, out-of-range indices and cross-item citations are isolated. Unknown claim IDs are ignored. Local and Jev verification remain per item. Cross-encoder verification is rejected at `src/veribrief/rag/decisions.py:435-436`. |
| 3 | PASS | A five-item Vietnamese run used one call each for writing, verification, editing, re-verification and translation before retries. Empty editor results retained only supported candidates for rechecking. Three returned translations left two absent with a warning. Translation receives only finalized summaries and remains supplementary (`src/veribrief/rag/pipeline.py:769-850`). Invalid batch schemas fail closed. Optional LLM crawl is outside the default budget. |
| 4 | **B2 · blocking** | Seconds and HTTP dates work. Past dates yield zero. Negative and garbage values fell back to backoff. Explicit deadlines and `max_calls` prevent excess waits and calls. N1 affects failure reporting during optional ingestion. |
| 5 | PASS | The provider discards HTTP error bodies and supplies constant kinds. Mocked 400/429 redaction tests cover SSE, logs and persistence (`tests/test_api.py:733-771`). BYOK stays in React state and request headers (`frontend/src/App.tsx:124`, `frontend/src/api/client.ts:95-105`). Vietnamese errors use the kind lookup. No raw HTML injection or browser storage of keys found. Public DNS pinning, redirect checks, robots rules and bounded reads remain in place. No RLS changes. |
| 6 | PASS | No manifest or lockfile changes. Core dependencies exclude torch, sentence-transformers and transformers. The optional models extra remains separate. The deployed Vercel artifact was not measured against 250 MB. |
| 7 | PASS | Shared helpers handle verification, batched edits and translation. Both nested output schemas are used. No material dead code or duplicate implementation found. |
| 8 | PASS | All five commands below exited successfully. |
| 9 | PASS | The local ranking change is appropriate for the call budget. The verifier is resolved before the ranking override and passed explicitly to the engine (`src/veribrief/rag/pipeline.py:123-136,155-165`). Mocked live resolution gave local ranking and LLM verification for single-agent auto, LLM for both with multi-agent auto or explicit LLM, and LLM verification with cross-encoder ranking. Dev Studio exposes the LLM selection and enabled overrides reach the DTO (`frontend/src/components/DevStudio.tsx:337-351`, `frontend/src/lib/requestBuilder.ts:260-280`, `src/veribrief/services/dto.py:177-179`). |

## Automated checks

| Directory | Command | Result |
|---|---|---|
| Repository root | `uv run ruff check .` | PASS |
| Repository root | `uv run pytest -v` | PASS, 931 tests |
| `frontend/` | `npx tsc --noEmit` | PASS |
| `frontend/` | `npm run test` | PASS, 132 tests in 11 files |
| `frontend/` | `npm run build` | PASS |

The review used the main worktree's untracked project rules, runbook §2.4 and security audit skill. All code inspection and checks ran on the feature worktree with Python dotenv loading disabled.
