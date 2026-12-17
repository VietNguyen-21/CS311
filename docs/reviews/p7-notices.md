# P7-10 · Standing notices review

**Approve · High confidence.** Reviewed `git diff dev...HEAD` at `5cc56fe...6643ef9` on `VietNguyen-21/fix/p7-notices`. No merge blockers. The three disclaimers remain visible and all other messages retain warning treatment.

## Nonblocking findings

| Priority | Location | Finding and recommendation |
|---|---|---|
| P2 | `frontend/src/index.css:1847–1870` | The code badge cannot shrink, leaving very little room for the message on phones. At the existing 480 px breakpoint, allow the row to wrap and give the message a full line below the icon and code. |
| P2 | `frontend/src/components/PipelineStepper.tsx:205–222` | Chromium exposes a list with direct `note` children and no `listitem` children because the role overrides the native `li`. Keep the `li` and put `role="note"` on a child, or use a labeled group of notes without the list. Put the accessible label on the list or group instead of the generic outer `div`. |
| P3 | `frontend/src/index.css:1807–1870` | The two lists repeat the same layout rules. Group the shared selectors and keep the colors separate so a mobile layout fix can cover both. |

At a 320 px viewport in Chromium, the `supplementary_translation` message measured 11 px wide and 1,129 px tall. The text remained visible but wrapped almost one character per line. Applying `flex-wrap: wrap` to the row and `flex-basis: 100%` to the message in memory gave it 208 px of width and reduced its height to 56 px. No source files were changed.

## Behavior checked

- **Classification.** `frontend/src/lib/messages.ts:162–166` lists exactly `supplementary_translation`, `local_verification` and `translation_requires_byok`. The two complementary filters in `PipelineStepper.tsx:62–64` run after the existing localization and deduplication. A mixed SSE and result replay produced three notes and five warnings. The warnings included `fetch_failed`, `verification_disabled`, `synthetic_data`, an unknown code and a message about omitted translations.
- **Visibility and accessibility.** Both blocks sit outside the expandable steps grid. All three notes remained visible with the grid open and closed at 320, 360, 390 and 1,440 px. The headings “Lưu ý” and “Cảnh báo” include separate counts. Chromium exposed `note` and `status` roles, and all eight decorative icons had `aria-hidden="true"`. The distinction survives without color.
- **Rendering and contract.** React renders the code and message as text. An unknown warning containing `<img src=x>` appeared literally and created no image. No `dangerouslySetInnerHTML` was found in frontend source. The only change outside the frontend is explanatory prose in `docs/API_CONTRACT.md:212–213`. Backend code, SSE frames, result fields and dependencies are unchanged.

## Local verification

| Directory | Checks | Result |
|---|---|---|
| `frontend/` | `npx tsc --noEmit`, `npm run test`, `npm run build` | Passed, 146 tests across 13 files |
| `frontend/` | Changed language fallback case in `tests/e2e/server-ai.spec.ts:112` | Passed on both desktop and mobile |
| Repository root | `uv run ruff check .`, `uv run pytest -v`, `git diff --check dev...HEAD` | Passed, 1,006 Python tests |

Browser checks used mocked responses and Chromium's accessibility tree. Screen reader speech and live provider runs were outside this review.

## Re-review

**Approve · High confidence.** Reviewed `e783d61..4893502`. All three findings are resolved. No new blockers or regressions surfaced.

- **Mobile layout.** At 320 px, Chromium measured the `supplementary_translation` message at 208 × 56 px in the production build, compared with 11 × 1,129 px before the fix. Warning and notice messages filled a separate line below the badge through 480 px and returned beside it at 481 px.
- **Accessibility.** Chromium exposed the list “Lưu ý trong quá trình chạy” with three native list items, each containing one `note`. The `aria-label` is on the `ul` and the child `div` carries the note role. All eight decorative icons remained hidden from assistive technology.
- **Shared CSS and visibility.** `frontend/src/index.css:1807–1859` groups list, row and badge layout while keeping separate colors. With mocked SSE and result data, all five yellow warnings retained `status` and all three neutral notices stayed visible. I checked both themes with the stepper expanded and collapsed at 320, 360, 390, 480, 481 and 1,440 px.

**Local checks passed.** In `frontend/`, `npx tsc --noEmit`, `npm run test` (146 tests) and `npm run build` passed. At the repository root, `uv run ruff check .`, `uv run pytest -v` (1,006 tests) and `git diff --check e783d61..4893502` passed.
