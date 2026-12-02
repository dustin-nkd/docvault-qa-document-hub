# Test Run Case Pre-conditions & Test Data Design

**Status:** Confirmed 2026-12-02
**Consultation:** skipped - Refract MCP tools unavailable in this session

## Purpose
Display each test case's Pre-conditions and Test Data directly inside the Test Run execution view so QA engineers can execute steps without opening every linked Test Case document separately, while preserving run-time snapshot accuracy.

## Users and Success Criteria
- **Users:** QA engineers executing Test Runs (authenticated workspace & shared read-only view).
- **Success Criteria:**
  1. Each `testcases` item in a Test Run displays its `Pre-conditions` and/or `Test Data` (when non-empty) in a compact block above its steps, with a one-click Copy button on `Test Data`.
  2. Each `apitest` item in a Test Run displays its `precond` and summarized request data (`method`/`endpoint`, `pathParams`, `query`, `headers`, `body` when non-empty) in the same block.
  3. Empty fields are hidden cleanly; if both `precond` and `data` are empty, no extra block renders.
  4. Both fields are snapshotted at run creation/save/quick-add/re-run time (`runData.metaSnapshot[tcId]`), participate in `TC changed` drift detection and `Sync latest` / `Sync All`, and sync without resetting recorded step results when steps themselves have not changed.
  5. Shared view (`state.sharedView`) renders the same block using the existing share payload.

## Constraints, Invariants, and Non-Goals
- **Preserved Invariants:**
  - `runData.snapshot[tcId]` remains an Array of step objects `[{ action, expected }]` so `render-core.js`, `state.js`, `exportTestRunCsv`, demo fixtures in `js/constants.js`, and existing tests continue working unchanged.
  - Legacy Test Runs without `runData.metaSnapshot` fall back to live `tcData` / `apiTcData` for display and are **not** falsely flagged as drifted (`TC changed`) solely for lacking `metaSnapshot`.
  - All user-provided strings (`precond`, `data`, `data-copy-value`) are HTML-escaped via `escHtml`.
- **Non-Goals:**
  - Adding `Pre-conditions` or `Test Data` columns to `exportTestRunCsv`.
  - Making `Pre-conditions` or `Test Data` inline-editable inside the Test Run viewer.
  - Persisting collapse state for the metadata block (it stays visible above steps whenever the test case `<details>` is open).

## Chosen Approach
- **Chosen:** Store `runData.metaSnapshot[tcId] = { precond, data }` alongside `runData.snapshot[tcId]`, normalized by a shared `_liveCaseMeta(tc)` helper.
- **Rejected alternative:** Converting `runData.snapshot[tcId]` from an Array into `{ steps, precond, data }` — breaks `Array.isArray` consumers across `render-viewer-categories.js`, `state.js`, `actions-imports.js`, `constants.js`, and existing tests.

## Architecture and Data Flow
1. **Shared Metadata Normalization (`_liveCaseMeta(tc)`):**
   - For `testcases`: returns `{ precond: String(tc.tcData?.precond || '').trim(), data: String(tc.tcData?.data || '').trim() }`.
   - For `apitest`: returns `{ precond: String(tc.apiTcData?.precond || '').trim(), data: <formatted non-empty request summary from method/endpoint, pathParams, query, headers, body> }`.
   - Returns `{ precond: '', data: '' }` if `tc` is missing.
2. **Snapshot Creation & Maintenance (`js/actions-documents.js`):**
   - `_buildRunMetaSnapshot(targetIds)` builds `metaSnapshot` using `_liveCaseMeta(tc)`.
   - Populated alongside `snapshot` in `saveDocument` (`cat === 'testrun'`), `confirmQuickAddTestCases`, and `rerunTestRun`.
   - When saving an edited `testcases` or `apitest` doc in `saveDocument`, unexecuted Test Runs (`results[savedDocId]` has no recorded keys) auto-update both `snapshot[savedDocId]` and `metaSnapshot[savedDocId]` if either changed.
   - `storage.js` orphan cleanup (`snapshot`, `results`, `metaSnapshot`) removes deleted `tcId` keys from `metaSnapshot`.
3. **Drift Detection & Smart Sync (`js/render-viewer-categories.js`, `js/actions-documents.js`):**
   - `stepsDrifted`: `!!doc.runData?.snapshot?.[tc.id]` and normalized steps differ from `_liveCaseSteps(tc)`.
   - `metaDrifted`: `!!doc.runData?.metaSnapshot?.[tc.id]` and normalized `metaSnapshot[tc.id]` differs from `_liveCaseMeta(tc)`.
   - `isDrifted`: `stepsDrifted || metaDrifted`.
   - In `syncTestRunCaseSnapshot` and `syncAllTestRunCaseSnapshots`:
     - Recorded step results (`results[tcId]`) are reset **only** when `stepsDrifted` is true (and confirmed via modal if results exist).
     - When only `metaDrifted` is true, `metaSnapshot[tcId]` is updated immediately without prompting or wiping `results[tcId]`.
4. **Viewer Rendering (`js/render-viewer-categories.js`):**
   - Inside each test case `<details>` body, above the steps list:
     - Resolve `meta = doc.runData?.metaSnapshot?.[tc.id] ?? _liveCaseMeta(tc)`.
     - If `meta.precond` or `meta.data` is non-empty, render a compact sub-card (`Pre-conditions` using `t('tcPrecond')` with `white-space:pre-wrap`, and `Test Data` using `t('tcData')` in monospace with a copy button `data-copy-value="${escHtml(meta.data)}" data-onclick="_copyProp(this)"`).

## Errors and Edge Cases
- **Empty metadata:** When both `precond` and `data` are empty/whitespace, render nothing (no empty boxes or placeholder dashes).
- **Deleted or missing linked TC:** `targets` already filters `status !== 'deleted'`; orphan cleanup in `storage.js` cleans `metaSnapshot` alongside `snapshot` and `results`.
- **Legacy Test Runs (pre-feature):** Missing `runData.metaSnapshot?.[tc.id]` falls back to `_liveCaseMeta(tc)` for rendering and does not trigger `metaDrifted`.
- **Special characters / multiline values:** `escHtml` escapes `<`, `>`, `&`, `"` in both rendered text and `data-copy-value`; `white-space:pre-wrap; word-break:break-word` preserves line breaks safely.
- **Shared view (`state.sharedView`):** `_buildSharePayload` already copies full `doc.runData` and `_linkedDocs`; rendering stays read-only and displays the metadata block + copy button without edit/sync controls.

## Migration
n/a — `runData.metaSnapshot` is an optional additive property; existing runs render via live fallback without migration.

## Testing
- Add unit tests in `tests/testrun-view.test.mjs` covering:
  - Rendering `Pre-conditions` and `Test Data` (plus copy attribute) for `testcases` in both normal and `sharedView` modes.
  - Rendering `precond` and summarized request data for `apitest` cases.
  - Hiding the metadata block/fields when empty.
  - Legacy Test Run fallback (renders live `tcData`, does not show `TC changed` banner).
  - Snapshot capture on create/quick-add/re-run, drift detection when `precond` or `data` changes, and smart sync (updating `metaSnapshot` without resetting `results` when steps are unchanged vs resetting `results` when steps changed).
- Run `npm run check` (`node scripts/quality-check.mjs && npm test`) after implementation.

## Risks and Open Questions
- **Risk:** `js/render-viewer-categories.js` and `js/actions-documents.js` share normalization helpers (`_liveCaseSteps` / `_liveCaseMeta` / drift check). Keep the helper shared (single source of truth in loaded script order) to avoid drift between viewer and sync logic.
- **Open Questions:** None.
