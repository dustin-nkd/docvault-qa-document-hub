# Test Run Case Pre-conditions & Test Data Plan

**Design:** [DESIGN.md](DESIGN.md)
**Context key:** `testrun-case-precond-data`
**Base:** `refs/plans/testrun-case-precond-data/base` (`e1b6bd1b6ca07740a35e7d0019f477d9dee986c1`)
**Commit:** `feat(testrun): display and snapshot case preconditions and test data`

## Outcome & Scope
Display each test case's Pre-conditions and Test Data directly inside Test Run execution cards (supporting both `testcases` and `apitest`, plus `state.sharedView`), backed by `runData.metaSnapshot[tcId]` for run-time snapshot accuracy and smart drift sync without breaking the `runData.snapshot[tcId]` step-array contract.

**Invariants:**
- `runData.snapshot[tcId]` remains an Array of `{ action, expected }` step objects.
- Legacy Test Runs without `metaSnapshot` fall back to live test case fields for rendering and do not show false `TC changed` drift warnings.
- Syncing metadata-only changes (`steps` unchanged) never resets recorded `results[tcId]`.
- `scripts/quality-check.mjs` syntax, asset, i18n, and maintainability budgets remain green.

**Out of Scope:**
- Adding Pre-conditions / Test Data columns to `exportTestRunCsv`.
- Inline editing of Pre-conditions / Test Data from inside the Test Run viewer.

## Baseline Evidence
- `npm run check` (`node scripts/quality-check.mjs && npm test`):
  - Quality gate passed (`38` JS files, `30` HTML asset refs, `54` app shell assets, `368` English static UI keys).
  - Test suite passed: `334` passed, `0` failed, `0` skipped.

### Phase 1: Snapshot Metadata, Smart Sync, and Test Run Viewer Display

**Phase Request:** Implement `runData.metaSnapshot` capture/auto-sync/smart-sync/orphan-cleanup, render the Pre-conditions & Test Data block (with Test Data copy button, `apitest` request summary, empty-field hiding, and `sharedView` support) in the Test Run viewer, and cover all behaviors with unit tests in `tests/testrun-view.test.mjs`.
**Goal:** Test Run cards display snapshotted Pre-conditions and Test Data accurately with smart drift detection and full test coverage.
**Depends on:** none
**Invariants & Boundaries:**
- Keep `runData.snapshot[tcId]` strictly as a step array `[{ action, expected }]`.
- Escape all rendered text and `data-copy-value` attributes with `escHtml`.
- Do not modify `exportTestRunCsv` columns.
- Respect `scripts/quality-check.mjs` maintainability line budgets (raise budgets with rationale only if needed).
**Files:**
- Modify: `js/render-viewer-categories.js`
- Modify: `js/actions-documents.js`
- Modify: `storage.js`
- Modify: `tests/testrun-view.test.mjs`
- Modify (if line budgets need adjustment): `scripts/quality-check.mjs`
**Tasks:**
1. Add `_liveCaseMeta(tc)` and `_formatApiTestMetaData(apiTc)` helpers in `js/render-viewer-categories.js` (loaded before `js/actions-documents.js`), normalizing `{ precond, data }` for `testcases` and `apitest`.
2. Add `_buildRunMetaSnapshot(targetIds)` in `js/actions-documents.js` and capture `metaSnapshot` in `saveDocument` (`cat === 'testrun'`), `confirmQuickAddTestCases`, and `rerunTestRun`; update `saveDocument` (`cat === 'testcases' || cat === 'apitest'`) to auto-sync `metaSnapshot` on unexecuted runs; update `syncTestRunCaseSnapshot` and `syncAllTestRunCaseSnapshots` so metadata-only drift updates `metaSnapshot` without resetting `results`, while step drift keeps the reset confirmation and updates both `snapshot` and `metaSnapshot`.
3. Include `'metaSnapshot'` in `cleanOrphanedDocReferences` in `storage.js`.
4. Render the Pre-conditions and Test Data block (when non-empty) above steps inside each test case `<details>` body in `js/render-viewer-categories.js` (with `_copyProp` copy button on Test Data and `sharedView` compatibility), and update `isDrifted` to detect `metaDrifted` when `doc.runData?.metaSnapshot?.[tc.id]` exists.
5. Add unit tests in `tests/testrun-view.test.mjs` covering `testcases` & `apitest` rendering, empty hiding, legacy run fallback, `sharedView`, copy attribute escaping, drift detection, and smart sync (metadata-only vs steps-changed).
**Acceptance Criteria:**
- Opening a Test Run with `testcases` having `precond` and/or `data` renders them above steps, with a copy button on `data`; empty fields are omitted.
- Opening a Test Run with `apitest` renders `precond` and non-empty request summary (`method`/`endpoint`, `pathParams`, `query`, `headers`, `body`).
- `state.sharedView = true` displays the same Pre-conditions and Test Data block.
- Legacy runs without `metaSnapshot` render live metadata and do not show `TC changed`.
- Editing a test case's `precond` or `data` after run execution flags `TC changed`, and syncing updates `metaSnapshot` without clearing recorded step pass/fail results.
- Editing a test case's `steps` still prompts/resets recorded results and updates both `snapshot` and `metaSnapshot`.
- `cleanOrphanedDocReferences` strips deleted test case IDs from `runData.metaSnapshot`.
**Reviewer Checklist:**
- Verify `runData.snapshot[tcId]` remains a plain array everywhere.
- Verify XSS escaping on `precond`, `data`, and `data-copy-value`.
- Verify `isDrifted` logic in `js/render-viewer-categories.js` matches `syncAllTestRunCaseSnapshots` in `js/actions-documents.js`.
- Verify `scripts/quality-check.mjs` passes without violating maintainability budgets.
**Verification Checks:**
- `npm run check`
- `node --test tests/testrun-view.test.mjs`
