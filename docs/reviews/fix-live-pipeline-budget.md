# LPB-03 review of the live pipeline budget

**PASS at `e3c1ecd`.** Both merge blockers and the optional crawl trace finding are resolved. All five checks passed on `VietNguyen-21/fix/live-pipeline-budget`. The original review covered `9aaf2aa...7f3b1c3` and is preserved in `f057c4a`. This re-review checked the changes since that report and repeated the reproductions with synthetic credentials and HTTPX mock transports.

## Re-review of the three findings

### B1 · Resolved · Duplicate and missing evidence

`src/veribrief/rag/decisions.py:345-360` now blocks repeated article and sentence pairs and requires evidence for supported and contradicted verdicts. The original run had published a repeated citation and retained confidence 0.9 on an empty evidence list.

Two five-item runs paired a duplicate pointer with an empty list, first on a supported verdict and then on a contradicted verdict. In both runs, the two defective claims became unclear with zero confidence, no evidence and the reason `Invalid or omitted verifier pointer; blocked`. The verifier counted two blocked claims on the first pass and zero on the second. All eight valid claims survived, including one with two distinct citations. Neither defective claim appeared in the final summaries or translation input.

### B2 · Resolved · Retry waits without a deadline

`src/veribrief/rag/providers.py:33-34,191-199` limits each requested delay to 30 seconds and the remaining run budget. With no deadline, the original 429 response requesting 86,400 seconds now returns `rate_limit` after one attempt with no sleep. A far-future HTTP date behaves the same way.

A simulated clock covered ten cases each for 429 and 503. A 30-second delay was accepted and 31 seconds was rejected. With 40 seconds left, only the first of two 30-second delays was accepted. A 10-second delay was rejected with five seconds left. Zero, negative and malformed values and a one-call limit also behaved as expected. HTTP 503 retained the `http_error` classification.

### N1 · Resolved · Failed LLM crawl trace

`src/veribrief/services/workbench.py:378-389,415-432` records the failed ingest step before propagating the provider error. Mocked BYOK crawls returning 429 and 503 each emitted `node_started`, `node_finished`, `error` and `done` in order. Each saved run had exactly one failed ingest trace. Its code and kind matched the terminal error, and its message and duration matched the finish event. Neither SSE nor the saved snapshot exposed the synthetic key, full endpoint, private path, response body marker or retry header value.

## Checklist

| # | Result | Evidence |
|---|---|---|
| 1 | PASS | Per-claim item scope is built at `src/veribrief/rag/pipeline.py:725-734` and checked at `src/veribrief/rag/decisions.py:340-350`. The final gate rebuilds summaries from supported claims, checks exact evidence and rejects suspicious quotes and claim text (`pipeline.py:719-720,832-850`, `decisions.py:65-75`). Public projection drops drafts and diagnostics. Exports require verification and published claims (`src/veribrief/services/export.py:89-111`). |
| 2 | PASS | Missing or duplicate decision rows, malformed pointers, unknown articles, out-of-range indices and cross-item citations are isolated. Unknown claim IDs are ignored. Local and Jev verification remain per item. Cross-encoder verification is rejected at `src/veribrief/rag/decisions.py:435-436`. |
| 3 | PASS | A five-item Vietnamese run used one call each for writing, verification, editing, re-verification and translation before retries. Empty editor results retained only supported candidates for rechecking. Three returned translations left two absent with a warning. Translation receives only finalized summaries and remains supplementary (`src/veribrief/rag/pipeline.py:769-850`). Invalid batch schemas fail closed. Optional LLM crawl is outside the default budget. |
| 4 | PASS | Seconds and HTTP dates work. Past dates yield zero. Negative and garbage values fell back to backoff. Explicit deadlines and `max_calls` prevent excess waits and calls. Optional ingestion now reports and persists the failure kind. |
| 5 | PASS | The provider discards HTTP error bodies and supplies constant kinds. Mocked 400/429 redaction tests cover SSE, logs and persistence (`tests/test_api.py:733-771`). BYOK stays in React state and request headers (`frontend/src/App.tsx:124`, `frontend/src/api/client.ts:95-105`). Vietnamese errors use the kind lookup. No raw HTML injection or browser storage of keys found. Public DNS pinning, redirect checks, robots rules and bounded reads remain in place. No RLS changes. |
| 6 | PASS | No manifest or lockfile changes. Core dependencies exclude torch, sentence-transformers and transformers. The optional models extra remains separate. The deployed Vercel artifact was not measured against 250 MB. |
| 7 | PASS | Shared helpers handle verification, batched edits and translation. Both nested output schemas are used. No material dead code or duplicate implementation found. |
| 8 | PASS | All five commands below exited successfully. |
| 9 | PASS | The local ranking change is appropriate for the call budget. The verifier is resolved before the ranking override and passed explicitly to the engine (`src/veribrief/rag/pipeline.py:123-136,155-165`). Mocked live resolution gave local ranking and LLM verification for single-agent auto, LLM for both with multi-agent auto or explicit LLM, and LLM verification with cross-encoder ranking. Dev Studio exposes the LLM selection and enabled overrides reach the DTO (`frontend/src/components/DevStudio.tsx:337-351`, `frontend/src/lib/requestBuilder.ts:260-280`, `src/veribrief/services/dto.py:177-179`). |

## Automated checks at `e3c1ecd`

| Directory | Command | Result |
|---|---|---|
| Repository root | `uv run ruff check .` | PASS |
| Repository root | `uv run pytest -v` | PASS, 937 tests |
| `frontend/` | `npx tsc --noEmit` | PASS |
| `frontend/` | `npm run test` | PASS, 132 tests in 11 files |
| `frontend/` | `npm run build` | PASS |

The review used the main worktree's untracked project rules, runbook §2.4 and security audit skill. All code inspection and checks ran on the feature worktree with Python dotenv loading disabled.
