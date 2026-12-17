# P7-16 · Server AI failover review

**Request changes · High confidence.** Automatic Server AI can retry a failed stage with another configured provider and keep using it for later stages. Two issues block approval. A pinned connection can forward a provider's cookie to another provider, and editor retries can consume the call reserved for verification.

Reviewed `git diff dev...HEAD` at `7fbf179...436127b` against P7-15 as reproduced in [API contract §4](../API_CONTRACT.md#4-server-ai-local-mode-and-byok). This checkout has no separate `docs/specs` directory. The probes used one normal brief at a time with up to three configured providers.

## Must fix

### 1 · P1 · Cookies cross provider boundaries on a shared IP

`src/veribrief/rag/providers.py:150–157,294–314,380–385`

The session reuses one HTTPX client. In deployed mode the URL contains the pinned IP, so HTTPX can match a host-only cookie against another provider using that IP. Separate TLS handshakes and correct Host and SNI values do not isolate the cookie jar.

I pointed Gemini and Groq at the same mock public IP. Gemini returned 401 with a secure, root-scoped session cookie containing its synthetic API key. Both the Groq writer and verifier received that key in the Cookie header alongside Groq's own authorization. With distinct addresses neither Groq request carried the cookie. This requires a cookie from the first provider. Ordinary authorization headers alone did not cause the leak.

**Fix.** Clear the session's cookies when switching providers, before issuing the next request. Add a deployed-mode regression test with two hostnames sharing one IP. Assert the fallback receives only its own credentials on the initial and subsequent calls.

### 2 · P1 · Editor failover can spend the verifier's last call

`src/veribrief/rag/pipeline.py:726–733,774–777` and `src/veribrief/rag/providers.py:190–224,368–385`

After a targeted retry, the pipeline reserves three editor attempts and one mandatory recheck. With one fallback the editor can make five requests, and with two it can make seven. The global cap holds, but a successful edit can leave no call for verification. The run then loses the entire checked brief.

I replayed the three-story fixture from `tests/test_live_pipeline_budget.py:374–407` through `Pipeline.stream()` with one fallback. The writer, first verification and single targeted HTTP 400 used three calls. Five of six claims already had valid evidence. The editor returned 503 twice on the primary, then 503 twice and a valid empty edit on the fallback.

| Call limit | Observed outcome |
| --- | --- |
| 6 | Skipped editing and published five checked claims. |
| 7 | With just one fallback 503 before success, call seven completed the edit. The verifier failed with `provider_error / budget`. |
| 8 | The fifth editor request succeeded on call eight. The verifier failed with `provider_error / budget`. |
| 9 | Call nine rechecked the edit and five checked claims were published. |

**Fix.** Have the session expose the maximum attempts for one standard call using the same retry limits and remaining providers as the request loop. Reserve that many calls plus one for verification, or skip editing and finalize the checked subset. Test both sides of the boundary with fallbacks and retain the existing single-provider case.

## Should fix

### 3 · P2 · Timeout persistence can lose the switch

`src/veribrief/rag/pipeline.py:397–405`, `src/veribrief/services/workbench.py:255–265,338–347`, `src/veribrief/services/_sse.py:148–152`

The pipeline copies the active provider into the run only as the graph exits. If a fallback request outlasts the deadline and cleanup grace, the reader saves the original snapshot. With a 0.35 s test deadline, a Gemini 401 and a Groq transport that took 1.6 s, the stream correctly ended in `timeout` without a result. The cancelled record still named Gemini and omitted `llm_failovers`, obscuring which provider timed out.

**Fix.** Record the safe host, model and switch count for the cancellation snapshot at switch time. Test an overrun past the one-second cleanup grace without extending the deadline or saving partial content.

### 4 · P2 · Provider priority is defined twice

`src/veribrief/services/workbench.py:110–112` repeats the order already supplied by `src/veribrief/core/config.py:17–21,110–125`. A change to the configuration order would update automatic selection and health reporting while leaving failover behind. Use `tuple(c for name, c in providers.items() if name != provider)`. The branch otherwise reuses credential parsing, secret extraction and the HTTP retry loop. No dependencies changed.

## Checks that passed

- Only automatic remote runs receive fallbacks. BYOK, forced provider or model, local mode, schema failures, secret echoes, exhausted budgets and cancellation did not trigger a switch. The configured default leads, then Gemini, Groq and OpenAI in order, skipping missing or used providers. Later stages stayed on the healthy provider. Exhaustion produced the failing stage's `provider_error` and final error kind without a result or demo fallback.
- HTTP 429, 401, 403 and 404 switched immediately. HTTP 503 and transport timeouts received one 0.3 s retry with a fallback available. The last provider retained the three-attempt ceiling and bounded `Retry-After`. Requests share the original call cap, cancellation event and 55 s default deadline. Deployed requests repeat public DNS checks and pin the address with the correct host and SNI.
- The workbench redactor, session echo check and pipeline error masking cover the chain. Synthetic keys, URLs and encoded and decoded private paths stayed out of tested SSE frames, results, trace, stored snapshots, logs and errors. An unused third provider's decoded path in a response stopped the run without a second switch. Normal completion and provider exhaustion saved the final host, model and switch count. Successful recovery added no warning.
- The targeted verifier retry made one request on the active provider. Its rate-limit handling remains intact. Evidence validation, source scope, suspicious-text checks and publication rules are unchanged. Finding 2 affects completion and did not publish unchecked claims.

## Local verification

`uv run ruff check .`, `uv run pytest -v` (1,044 passed in 66.38 s) and `git diff --check dev...HEAD` passed. The additional probes used synthetic credentials, HTTPX MockTransport and simulated DNS. Live provider behavior was outside this review.

**Verdict · Fix 1 and 2 before merging.**
