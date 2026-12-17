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

## Re-review

**Request changes · High confidence.** Reviewed `f16aaa8..80f7788` (`268962b`, `ad8ee14`, `80f7788`). B2 is resolved. The queued writes are gone, but B1 still has a timing gap. B3 is a new blocker in RSS enrichment.

### B1 · P1 · Timeout setup can still consume the cleanup reserve

`src/veribrief/storage/postgres.py:189-196,349-363` computes both limits before a round trip to set them. The second clock check rejects an expired deadline but discards the remaining time. A slow setup that finishes just before the deadline leaves the next command with the full pre-setup allowance.

I ran `refresh_corpus` with the new `TimedConnection`, stubbed source and cache reads, and a mocked feed. At second 40 the work deadline was 43. With `settings_delay = 2.25` and a 10-second batch, the batch started at 42.25 with a 3-second limit and only 0.75 seconds left. It rolled back at 45.25. Refresh returned `partial` without issuing either delete. In a separate purge starting at 43 with 0.75 seconds per setup, the second delete started at 44.5 with a 1.25-second limit and timed out at 45.75.

**Fix.** Reserve time for setup when choosing the server limits. After setup, compare the installed limit with the remaining budget and abort before dispatch if it no longer fits. Apply this to commit as well. Add the two delayed-setup cases above alongside the tests where setup itself reaches the deadline.

### B3 · P1 · One malformed linked page aborts cron refresh

At `src/veribrief/ingestion/sources.py:303-304` an extracted page can contain a literal NUL. I used a valid feed with one short item and one healthy summary. The linked HTML contained a NUL between two sentences inside `<article>`. Both items reached the writer. Replaying its bound payload against the migration's article table in PGlite produced SQLSTATE `22P05` at the JSONB cast in `src/veribrief/storage/postgres.py:70`. Neither row was stored. `src/veribrief/services/refresh.py:152-153` propagates database errors, so later sources and expiry cleanup are skipped. Before enrichment the short item was skipped and the healthy summary could be stored.

**Fix.** Reject extracted text containing NUL before constructing the article and use the existing short-item warning. Add a regression test with a healthy sibling, another source and an expired row. Keep database errors on their existing path.

### Checks that passed

| Area | Result |
|---|---|
| Batch semantics | Budgeted writes use one statement. Replaying the generated SQL with shared and owner-bound parameters in PGlite preserved the first ID, latest fields and pin, allowed alias reuse, counted mixed web and paste inserts correctly and rejected both existing and within-batch ID conflicts atomically. |
| B2 | The bulk read falls back only on model validation errors. Each retry uses the work deadline. The SQLite regression returned one sanitized error, one healthy insert and one purge. |
| RSS limits and fetch policy | Tests covered the ten-attempt cap, a one-article limit, failed attempts and deadline cancellation. Additional mocked redirects confirmed that destination robots rules apply even with caller opt-out. Mixed public/private DNS answers prevented both page and robots redirect requests from reaching the target. |
| Evidence | A redirected two-paragraph page retained its original feed URL and exact extracted content through SQLite. All three sentence quotes generated before storage passed `validate_evidence` against the reloaded article. |

`uv run ruff check .` and `git diff --check f16aaa8..80f7788` passed. `uv run pytest -v` passed all 1,000 tests in 56.40 seconds. Timing and HTTP probes were simulated. The SQL replay used local PGlite, without a live Supabase pooler or Vercel deployment.

## Re-review 2

**Approve · High confidence.** Reviewed `1498175..eacba3d`. Both remaining blockers are resolved. The B2 regression still passes. I found no new blocker.

**B1 resolved in `bc0816f`.** At `src/veribrief/storage/postgres.py:190-199,354,366`, the writer reserves up to 750 ms for timeout setup and checks that the installed limit still fits before each command and commit. I repeated the delayed-setup probes with `TimedConnection`.

| Simulated delay | Observed result |
|---|---|
| Batch setup takes 2.25 seconds starting at second 40 | The batch never started. With normal latency afterward, both deletes and commit completed at 42.25. With the same delay on every setup, cleanup also stopped before dispatch and refresh returned `partial` at 44.5. |
| Each purge setup takes 0.75 seconds starting at second 43 | The first delete started at 43.75. The second was withheld at 44.5 and the transaction rolled back. |
| Commit setup alone takes 0.875 seconds with 2 seconds remaining | Both deletes rolled back before commit. At the 0.75-second boundary, commit proceeded with exactly 1.25 seconds left. |

**B3 resolved in `eacba3d`.** I replayed the two-item feed against the migration's article table in PGlite. The previous extraction behavior reproduced SQLSTATE `22P05`. With `src/veribrief/ingestion/extract.py:219-225`, the malformed page produced one `content_too_short` warning and the healthy summary was the only row sent and stored. NULs in extracted titles, language, plain text and Markdown also triggered the skip. A NUL confined to an ignored script left the valid article's three sentences and paragraph break intact through storage. The SQLite regression confirmed two healthy inserts across two feeds and one purge.

`uv run ruff check .` and `git diff --check 1498175..eacba3d` passed. `uv run pytest -v` passed all 1,006 tests in 54.33 seconds. The timing and HTTP probes used local fakes. Live Supabase and Vercel latency remain unmeasured.
