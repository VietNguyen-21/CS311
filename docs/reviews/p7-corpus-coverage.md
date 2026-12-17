# P7-04 · Corpus coverage review

**Request changes · High confidence.** Reviewed `git diff dev...HEAD` at `977befa...d25419c` on `VietNguyen-21/fix/p7-corpus-coverage`. All five automated gates passed. Three reproduced issues block merge.

## Merge blockers

### B1 · P1 · Storage diagnostics can display database credentials

`src/veribrief/services/runtime.py:149-154,187-194` parses the database connection string with `urlsplit`. Psycopg interprets some strings differently. With a synthetic password starting with four digits followed by `#` or `?`, `conninfo_to_dict` recognized the full password, host `db.example` and port 6543. The dev status endpoint instead returned the username as `supabase_host` and the four password digits as `pooler_port`. The panel displays both fields at `frontend/src/components/StorageStatusPanel.tsx:471-480`.

FastAPI TestClient reproduced this on both a successful mocked read and a simulated connection failure. Both returned HTTP 200. The public stats response and captured logs contained no synthetic username.

**Fix.** Share the driver's connection parsing with `src/veribrief/storage/postgres.py:27-31`. Project only a validated single hostname and numeric port. Return nulls for ambiguous or invalid inputs and discard parser diagnostics. Add success and failure tests for both separators, checking the actual fields as well as response and log redaction.

### B2 · P1 · A locator conflict deletes a personal subscription

`supabase/migrations/0003_fix_default_sources.sql:16-24` deletes the old Python Insider row when the same owner already has the new URL. In the replay, the owner's disabled 48-hour subscription disappeared, leaving only their enabled 72-hour subscription. Another owner with only the old URL retained their settings. The unique constraint permits both distinct URLs. `tests/test_seed_sources.py:59` currently requires two deletes by counting SQL strings.

**Fix.** Remove the owned-row delete. Keep the same-owner `NOT EXISTS` guard at lines 37–44 so a conflict leaves both rows untouched. Replace the delete-count assertion with a migration test that checks IDs, names, retention and enabled flags after two applications.

### B3 · P1 · Shared locator conflicts detach live articles from coverage

`supabase/migrations/0003_fix_default_sources.sql:5-14` removes the old shared source without updating its articles. Schema 0001 stores the association in `articles.metadata` with no source foreign key. With both shared URLs present, the reader could still select the one live article, but the coverage query at `src/veribrief/storage/_sql_corpus.py:19-29` reported zero for the surviving source. The same ID lookup in `src/veribrief/services/_ingest.py:76-84` excludes the article from shared briefs. With only the old URL, the in-place rename preserved the count of one.

**Fix.** Before deleting a shared duplicate, remap only shared articles whose JSON `source_id` matches the old shared ID to the surviving ID with `jsonb_set`. Preserve all other metadata and owned rows. Run both operations atomically. Test coverage and shared brief selection after applying 0003 twice with old-only and duplicate fixtures.

## Checklist

| Area | Result | Evidence |
|---|---|---|
| SSRF and robots | Pass | `core/net.py:19-34` checks every address before preferring IPv4. `ingestion/fetcher.py:143-195` pins each hop before the optional robots check. With robots off, mocked redirects to private-only and mixed public/loopback answers all stopped after one pinned request with the original Host and SNI. Robots transport and 5xx failures produce `fetch_failed`. A fetched denial produces `robots_disallowed`. |
| Secrets and dev routes | B1 | Dev routes check dev mode and return 404 when off. Driver errors are sanitized. Provider, cron, service-role and client key values stay out of the panels. No `dangerouslySetInnerHTML` in frontend source. |
| SQL and reader scope | B2, B3 | Reapplying 0003 succeeded without unique violations. The reader saw 12 shared sources, one shared article and zero owned rows. The six-count `SECURITY DEFINER` function fixes `search_path` to `public` and qualifies its tables. Of the tested application roles, only `veribrief_reader` had execute permission. |
| Evidence Gate | Pass | `ingestion/sources.py:144-155,286-298` strips arXiv boilerplate before constructing the stored article. Unchanged `rag/decisions.py:59-75` verifies the exact zero-based sentence, URL and suspicious text. `rag/pipeline.py:836` retains supported claims with safe evidence. |
| Warnings and fallback | Pass | `services/workbench.py:392-437` counts short and future skips and successful corpus fallbacks in the trace. Zero survivors retain applicable warnings. The API tests cover failed direct fetches, `no_articles` and storage errors. No silent switch to demo found. |
| Bundle | Pass | No dependency or lockfile changes. Core excludes torch, transformers and sentence-transformers. The models extra remains optional. |
| Ponytail | Minor duplication | Thin handlers reuse the refresh service, shared SQL and coverage policy. `frontend/src/api/client.ts:155-209` repeats the JSON request and error handling four times. One small typed helper could serve these routes. B1 also removes a second interpretation of the DSN. |

**Additional UI finding · P2.** `frontend/src/components/SourcesView.tsx:120,140,295` and `frontend/src/App.tsx:55` still promise robots compliance for all sources. RSS, arXiv and GitHub now skip that check. Limit the badge to web pages and explain the feed exception in the source copy.

## Local verification

| Directory | Command | Result |
|---|---|---|
| Root | `uv run ruff check .` | Passed |
| Root | `uv run pytest -v` | 964 passed |
| `frontend/` | `npx tsc --noEmit` | Passed |
| `frontend/` | `npm run test` | 143 passed in 13 files |
| `frontend/` | `npm run build` | Passed |

The SQL replay used disposable in-memory PGlite 0.6.3 with pgcrypto, local stand-ins for Supabase roles and auth, migrations 0001 and 0002 from `dev`, then the branch's 0003 twice. HTTP and credential checks used synthetic data and mocked transports. No live Supabase deployment or production bundle size was tested.

## Re-review

**Approve · High confidence.** Reviewed only `27d3d09..96bba9d`. All three blockers are resolved. No new merge blocker surfaced.

| Check | Evidence |
|---|---|
| B1 · Diagnostics | Both `#` and `?` in synthetic passwords now yield `db.example` and port `6543` on mocked success and failure. Neither response nor captured logs contained the credentials. Invalid ports, multiple hosts, sockets and conflicting host addresses yielded two nulls. |
| B2 · Personal subscriptions | Both conflicting rows retained their IDs, locators and names. The old subscription stayed disabled with 48-hour retention and the new one stayed enabled with 72-hour retention. The second owner's single subscription changed only its locator. |
| B3 · Shared articles | The old-only fixture kept the source ID. With both URLs present, 0003 updated the shared article's `source_id` before deleting the old source in the same transaction. All other metadata, the unrelated article and the owned article referencing the old ID stayed intact. |
| P2 · Sources | Only web cards show the robots.txt badge. The copy explains the RSS, arXiv and GitHub exceptions, and the header no longer promises universal checks. |
| Client helper | Mocked fetches for all four routes preserved the URL, method, JSON Accept header and abort signal. Success, structured 503 errors and non-JSON 502 errors retained their expected behavior. |

**Migration verification.** Applied `dev` (`977befa`) migrations 0001 and 0002 in two fresh PGlite 0.6.3 databases with pgcrypto and local auth and role stand-ins. Ran 0003 twice per fixture and compared source and article rows after each pass. Across all four checks, `veribrief_reader` saw 12 sources and no owned rows. The repository coverage query counted one live Python Insider article and `read_brief_corpus` selected that same article. This was a local replay. The committed pytest migration test still checks SQL text only.

**DSN boundary.** A literal `/` ends the authority in both parsers. If included unescaped in an intended password after digits, the preceding text can still appear as host and port. Psycopg sees no credentials in that input. This behavior predates the fix. Encoding the slash as `%2F` preserved the intended endpoint.

**Local gates.** Ruff and TypeScript passed. Pytest passed 979 tests, Vitest passed 143 tests across 13 files, and the production build succeeded.
