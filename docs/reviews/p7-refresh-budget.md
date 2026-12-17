# P7-07 · Refresh budget review

**Request changes · High confidence.** Reviewed `git diff dev...HEAD` at `53a8143...2f8e152` on `VietNguyen-21/fix/p7-refresh-budget`. P7-06 batches article writes, sets PostgreSQL timeouts once per transaction and reads crawl history in bulk to rotate shared sources. Two regressions block merge.

## B1 · P1 · Queued writes can start after the deadline and consume the cleanup reserve

`src/veribrief/storage/postgres.py:199-211,282-300` checks the clock while supplying parameters to [Psycopg's pipeline](https://www.psycopg.org/psycopg3/docs/advanced/pipeline.html#pipeline-mode-usage). The driver can send later rows while the first is still waiting for a lock. [PostgreSQL applies the statement timeout separately to each execution and the lock timeout to each lock attempt](https://www.postgresql.org/docs/current/runtime-config-client.html#GUC-STATEMENT-TIMEOUT). Every row inherits the full initial allowance. The final clock check can trigger rollback only after the driver returns.

I simulated a queued batch with the repository's fake connection and a monotonic clock. At second 1 the work deadline was 43 and both timeouts were 42,000 ms. Three 22-second operations started at seconds 1, 23 and 45. All fit the individual timeout. Refresh returned `partial` at second 67, past Vercel's 60-second limit, without starting cleanup. The same bug affects ordinary statements. Starting cleanup at 43 with two 1.8-second deletes in `src/veribrief/storage/_sql.py:213-216` left the second delete a 2-second timeout at 44.8. The repository raised at 46.6, after the 45-second deadline.

**Fix.** Restore shrinking statement and lock limits before each budgeted command, including the second delete and commit, and check the clock again after timeout setup. For budgeted writes, use one server statement per batch that preserves input order and duplicate handling, or use the existing sequential writer with fresh limits until that is available. Keep unrestricted batching for calls without a deadline. Replace the call-count-only checks in `tests/test_storage_postgres.py:125-178` with cases that also delay execution after parameters are queued and between deletes. Assert no late starts, rollback of incomplete writes and time left for cleanup.

## B2 · P1 · One invalid crawl record stops every source and skips expiry cleanup

`src/veribrief/services/refresh.py:59-62,83-95` moves cache decoding outside the per-source error handler. At `src/veribrief/storage/_sql.py:380` a single invalid row aborts construction of the entire dictionary. Only a timeout is caught before the fetch loop.

I seeded two shared feeds and one expired article in SQLite, then set one cached `fetched_at` to `2026-10-14 00:00:00`. SQLite accepts this text, but `CrawlEntry` requires a timezone. The normal model rejects this input on write, so the reproduction used a direct database update. With the same fixture, the `dev` refresh service returned one sanitized `fetch_failed`, inserted one article from the healthy feed and purged one. This branch raised `ValidationError` before fetching either feed and left the expired article in place.

**Fix.** Keep the bulk read on success. On cache validation failure, retry individual lookups under the same work deadline, record a sanitized error for each invalid source and sort the remaining sources normally. Keep database failures and deadline expiry on their existing paths. Add the two-feed SQLite case and assert the healthy insert and purge counts.

## Other checks

| Area | Result |
|---|---|
| Identity and parity | Memory and SQLite contract tests passed for mixed origins, alias reuse, pinned updates and atomic rejection of conflicting IDs. In a local PostgreSQL replay, each scope inserted a web row, updated it by URL while keeping its ID and pin, inserted a paste and reused the alias for another URL. Assigning the first ID to that second URL returned no row as required. |
| Ownership and SQL | Replayed migration 0001 and the generated SQL with cron and two authenticated owners. Each could use the same ID independently and read only its own validator for the same URL. The reader saw three shared articles and zero owned articles. The adapter rejects reader writes and crawl reads before SQL. The article guard uses the bound owner or `IS NULL`, equivalent to `_OWNED` here. Crawl reads retain `_OWNED`. Only fixed query fragments and placeholder counts enter SQL. Values, including a title containing quotes and SQL, stayed bound. |
| Rotation and retention | Two simulated partial runs covered the 12 default feeds from both empty and populated caches. Enabled shared sources run uncached first, then oldest first. Fetch failures stay isolated and 304 responses preserve expiry. The service reserves seconds 43–45 for cleanup, subject to B1 and B2. The feed cap is 50 articles. |
| Evidence Gate and dependencies | No changes to evidence validation at `src/veribrief/rag/decisions.py:65-75`, publication filtering at `src/veribrief/rag/pipeline.py:836`, dependency manifests or lockfiles. The shared SQL builder keeps the identity rule in one place. |

## Local verification

`uv run ruff check .` passed. `uv run pytest -v` passed all 988 tests in 61.72 seconds. `git diff --check dev...HEAD` passed.

The SQL replay used in-memory PGlite 0.6.3 with pgcrypto, local auth stand-ins and bound parameters. The timing probes used a simulated driver queue. Live Supabase pooler latency, lock contention and Vercel execution were not measured.
