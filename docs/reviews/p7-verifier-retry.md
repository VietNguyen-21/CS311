# P7-13 · Verifier retry review

**Request changes · High confidence.** Reviewed `git diff dev...HEAD` at `7e7e9b4...b8337bb` on `fix/p7-verifier-retry`. The Evidence Gate holds. Two provider failure cases block approval.

## B1 · P1 · One retry can send three additional requests

`src/veribrief/rag/decisions.py:311-314` calls the shared batch validator once more. That call goes through `ProviderSession.structured` and the three-attempt loop in `src/veribrief/rag/providers.py:174-199,280,345`. Each attempt counts against `max_calls` and `metrics.api_calls`.

I used the three-story fixture from `tests/test_live_pipeline_budget.py`, omitted one of six decisions and returned HTTP 429 with `Retry-After: 0` for that one-claim batch. The same batch reached the transport three times in the first verifier pass. Returning success on its second submission even published the sixth claim with no warning. A single allowed attempt would have retained five claims and reported the omission.

**Fix.** Limit the targeted batch to one HTTP attempt, preserving normal provider retries for the original pass and other stages. Test the actual request count with a 429 followed by a valid response. The second targeted request must never reach the transport.

## B2 · P1 · A failed retry can still cost the entire brief

`src/veribrief/rag/decisions.py:313-314` keeps the initial decisions on provider failure, but the pipeline only checks the remaining call count at `src/veribrief/rag/pipeline.py:725-729,770-773,820-829`. It can immediately call the same rate-limited provider again. The edit also assumes one request will leave enough budget for re-verification.

| Mocked provider sequence | Observed result |
|---|---|
| Five valid decisions and one omission, then HTTP 429 with `Retry-After: 60` from the targeted batch onward | The editor immediately called the provider again. The stream ended with `editor / rate_limit` and no result. |
| Vietnamese brief, one omission during the final verification pass, then the same persistent 429 | Translation ran immediately. The stream ended with `finalize / rate_limit` and no result. |
| English brief, `max_calls=5`, one omission, targeted HTTP 400, editor HTTP 503 then success with no edits | The editor used calls four and five. Re-verification failed with `budget`. Replaying the same handler against `dev` completed with five verified claims in five calls. |

**Fix.** Carry the retry failure into the routing decision. On rate limit or exhausted budget, finalize the checked subset locally and skip further provider work, including translation. Reserve a call for mandatory re-verification across editor transport retries, or skip editing when the reservation cannot be met. Assert a completed live result with five checked claims and one blocked warning in these cases. Keep cancellation and the run deadline intact.

## Other findings

| Priority | Finding |
|---|---|
| P2 | At `pipeline.py:741-751`, direct `RunOptions(mode="demo", backend="llm")` runs verify per item. With three items and empty decision lists, the first verifier node made three original calls and three targeted retries. With four calls including ranking, it ran out before checking the third item. Use the scoped batch for all LLM verification or restrict retries to the batched path. This configuration was selected explicitly. I saw no automatic demo fallback. |
| P2 | At `pipeline.py:771-773,848,865,877`, skipping revision for budget counts the same blocked claim in both `initial_bad` and `dropped`. With four calls allowed and a targeted 400, six initial claims yielded five published and two rejected. The same fixture on `dev` reported one rejection. Count each rejected claim once. |
| P2 | At `decisions.py:388-394`, a retry citing an in-range sentence containing “Ignore previous instructions” became `unclear` and stayed unpublished, but the blocked count fell to zero and the warning disappeared. Include failed evidence validation in the remaining blocked count for retried decisions. Keep ordinary valid abstentions separate. |

## Checks that passed

- Both passes share `_verify_llm_batch`. Strict nonnegative sentence IDs, range, duplicate decisions and pointers, required evidence, per-claim scope, source-derived quotes and `validate_evidence` remain in force. Swapping citations between two affected articles in the same retry blocked both. The retry excluded the third article. Finalization still checks support, exact evidence and suspicious text.
- The system prompt and untrusted-data boundary matched across passes. Synthetic key echoes, a private endpoint path and an HTTP error body marker stayed out of captured logs, diagnostics and stream events. Isolated provider errors preserved the first decisions when subsequent stages succeeded.
- A valid recovery cleared the warning. Persistent malformed pointers produced one warning. The frontend maps stream and result text to a single Vietnamese `verifier_blocked` warning outside `NOTICE_CODES`.
- The shared validator avoids duplicating policy. No new dependencies or configuration. A small failure flag alongside the existing counts can drive the routing fix.

## Local verification

`uv run ruff check .`, `uv run pytest -v` (1,009 passed), frontend `npx tsc --noEmit`, `npm run test` (147 passed across 13 files), `npm run build` and `git diff --check dev...HEAD` passed. Additional probes used HTTPX MockTransport and synthetic credentials. No live provider was contacted.
