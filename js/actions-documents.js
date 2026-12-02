// ========================
// DOCUMENT CRUD
// ========================
function _captureEditorFormState() {
    const root = document.getElementById('content');
    if (!root) return '';
    const parts = [];
    root.querySelectorAll('input, textarea, select').forEach(el => {
        if (el.id === 'ed-content-hidden') return; // superseded by tuiEditor content below
        parts.push(el.type === 'checkbox' ? (el.checked ? '1' : '0') : el.value);
    });
    parts.push('tags:' + (state.editorTags || []).join(','));
    parts.push('content:' + getEditorMarkdown());
    return parts.join('|');
}

function createDoc(cat) {
    closeModal();
    pushHistory();
    state.view = 'editor';
    state.editingDoc = null;
    state.editorTags = [];
    state.editorMode = 'edit';
    state._newCat = cat || 'runbook';
    state._newTitle = '';
    state._newSubfolder = '';
    state._newStatus = 'draft';
    state._newBugData = null;
    state._newTaskAssignee = '';
    state._newTaskAssigneeUid = '';
    state._newTaskKanban = 'todo';
    state._newTcData = null;
    state._newApiData = null;
    state._newApiTcData = null;
    state._newRunData = null;
    state._newTcPlanData = null;
    state._newReleaseData = null;
    state._newContent = cat && TEMPLATES[cat] ? TEMPLATES[cat] : '# New Document\n\nStart writing here...';
    render();
    state._editorSnapshot = _captureEditorFormState();
    setTimeout(() => document.getElementById('ed-title')?.focus(), 100);
}

function editDoc(id) {
    const doc = documents.find(d => d.id === id);
    if (!doc) return;
    pushHistory();
    state.view = 'editor';
    state.editingDoc = { ...doc };
    state.editorTags = [...doc.tags];
    state.editorMode = 'edit';
    render();
    state._editorSnapshot = _captureEditorFormState();
}

function viewDoc(id) {
    const doc = documents.find(d => d.id === id);
    if (!doc) return;
    pushHistory();
    state.view = 'viewer';
    state.editingDoc = { ...doc };
    state.batchMode = false;
    state.selectedIds = new Set();
    state.lastSelectedId = null;
    history.replaceState({}, '', _appUrl(id));
    render();
    _migrateDocImages(doc);
}

// ========================
// REPORT BUG FROM A FAILED TEST-RUN STEP (B1)
// ========================
window.reportBugFromStep = function(runId, tcId, stepIdx) {
    const run = documents.find(d => d.id === runId);
    const tc = documents.find(d => d.id === tcId);
    if (!run || !tc) { toast('Test run or test case not found.', 'error'); return; }
    const liveSteps = tc.category === 'apitest' ? tc.apiTcData?.steps : tc.tcData?.steps;
    const steps = (run.runData?.snapshot?.[tcId]) || liveSteps || [];
    const step = steps[stepIdx];
    if (!step) { toast('Step not found.', 'error'); return; }

    pushHistory();
    state.view = 'editor';
    state.editingDoc = null;
    state.editorTags = [];
    state.editorMode = 'edit';
    state._newCat = 'bug';
    state._newTitle = `[BUG] ${tc.title} — Step ${stepIdx + 1} failed`;
    state._newSubfolder = '';
    state._newStatus = 'draft';
    state._newTcData = null; state._newApiData = null; state._newApiTcData = null; state._newRunData = null; state._newTcPlanData = null;
    state._newBugData = {
        severity: 'Major', priority: 'P2', env: run.runData?.environment || '', browser: '', precond: '',
        // Repro steps = the test case's actions up to and including the failed step.
        steps: steps.slice(0, stepIdx + 1).map(s => s.action).filter(Boolean),
        expected: step.expected || '',
        actual: ''
    };
    if (runId) state._newBugData.foundInRun = runId;
    if (tcId) state._newBugData.foundInTc = tcId;
    if (stepIdx !== undefined && stepIdx !== null) state._newBugData.foundInStep = stepIdx;
    state._newContent = `> Reported from test run **${escHtml(run.title)}** — ${escHtml(tc.title)}, step ${stepIdx + 1}.`;
    render();
    setTimeout(() => document.getElementById('ed-bug-actual')?.focus(), 120);
};

// ========================
// BUG LIFECYCLE ACTIONS
// ========================
window.resolveBug = async function(id, resolution, targetStatus) {
    const idx = documents.findIndex(d => d.id === id);
    if (idx === -1) return;
    document.getElementById('doc-menu')?.remove();
    const doc = documents[idx];
    // A fixed bug still has to be verified, so it lands in Resolved and carries
    // on through Retest → Verified. The four "not going to fix" outcomes have
    // nothing to verify and close directly. A bug that is already out of play
    // only gains the reason it was missing — it is never dragged backwards.
    const nextStatus = BUG_TERMINAL_STATUSES.has(normalizeBugStatusValue(doc.bugStatus))
        ? doc.bugStatus
        : (targetStatus || 'closed');
    recordBugStatusChange(doc, nextStatus);
    if (!doc.bugData) doc.bugData = {};
    doc.bugData.resolution = resolution;
    doc.bugData.triagedAt = doc.bugData.triagedAt || Date.now();
    await persist();
    renderContent();
    const label = { fixed: 'Fixed', 'wont-fix': "Won't Fix", duplicate: 'Duplicate', rejected: 'Rejected', deferred: 'Deferred' }[resolution] || resolution;
    toast(`${normalizeBugStatusValue(doc.bugStatus) === 'closed' ? 'Bug closed' : 'Bug resolved'}: ${label}`, 'info');
};

// Bug-duplicate picker: store referenced document id for clickable link.
window.promptDuplicateBug = function(id) {
    document.getElementById('doc-menu')?.remove();
    const doc = documents.find(d => d.id === id);
    if (!doc) return;
    const otherBugs = documents.filter(d => d.category === 'bug' && d.status !== 'deleted' && d.id !== id)
        .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    window._pendingDuplicateBugId = id;
    showModal(`
        <div class="text-left">
            <h3 class="font-heading font-bold text-lg mb-1" style="color:var(--tx);">Mark as Duplicate</h3>
            <p class="text-sm mb-4" style="color:var(--tx-m);">Select the original bug this is a duplicate of.</p>
            ${otherBugs.length === 0 ? `<p class="text-sm text-center py-6" style="color:var(--tx-d);">No other bugs to link to.</p>` : `
            <input type="text" id="dup-bug-search" class="form-input w-full mb-3 text-sm" placeholder="Search bugs by title…" data-oninput="_filterDuplicateBugList(this.value)" autocomplete="off">
            <div id="dup-bug-list" style="max-height:280px;overflow-y:auto;">
                ${otherBugs.map(b => `
                    <div class="dup-bug-row flex items-center gap-3 p-2.5 rounded-lg cursor-pointer ui-hover-card-h" data-filter-key="${escHtml(b.title.toLowerCase())}" style="border:1px solid var(--brd);margin-bottom:6px;transition:background .15s;" data-onclick="_selectDuplicateOfBug('${b.id}')">
                        <span class="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded shrink-0" style="background:var(--card);color:var(--c-bug);">${bugRef(b)}</span>
                        <span class="text-sm flex-1 truncate" style="color:var(--tx);">${escHtml(b.title)}</span>
                        <span class="st-badge st-${b.status} shrink-0">${b.status}</span>
                    </div>
                `).join('')}
                <div id="dup-bug-empty" class="hidden text-center text-sm py-4" style="color:var(--tx-d);">No matching bugs.</div>
            </div>`}
            <div class="flex justify-end mt-3"><button class="btn-s" data-onclick="closeModal()">Cancel</button></div>
        </div>
    `);
    setTimeout(() => document.getElementById('dup-bug-search')?.focus(), 50);
};

window._filterDuplicateBugList = function(query) {
    const q = (query || '').trim().toLowerCase();
    let visible = 0;
    document.querySelectorAll('.dup-bug-row').forEach(row => {
        const match = (row.getAttribute('data-filter-key') || '').includes(q);
        row.style.display = match ? '' : 'none';
        if (match) visible++;
    });
    const empty = document.getElementById('dup-bug-empty');
    if (empty) empty.classList.toggle('hidden', !(q && visible === 0));
};

window._selectDuplicateOfBug = async function(originalBugId) {
    const id = window._pendingDuplicateBugId;
    window._pendingDuplicateBugId = null;
    closeModal();
    if (!id) return;
    const idx = documents.findIndex(d => d.id === id);
    if (idx === -1) return;
    const doc = documents[idx];
    const rejection = _duplicateLinkProblem(id, originalBugId);
    if (rejection) { toast(rejection, 'error'); return; }
    recordBugStatusChange(doc, 'closed');
    if (!doc.bugData) doc.bugData = {};
    doc.bugData.resolution = 'duplicate';
    doc.bugData.duplicateOf = originalBugId;
    doc.bugData.triagedAt = doc.bugData.triagedAt || Date.now();
    await persist();
    renderContent();
    toast('Marked as Duplicate', 'info');
};

// Validate duplicateOf reference and check for loops or self-links.
function _duplicateLinkProblem(bugId, originalId) {
    if (!originalId) return 'Select the original bug first.';
    if (bugId === originalId) return 'A bug cannot be a duplicate of itself.';
    const original = documents.find(d => d.id === originalId);
    if (!original || original.status === 'deleted') return 'That bug no longer exists.';
    if (original.category !== 'bug') return 'A bug can only duplicate another bug.';
    // Walk the chain from the proposed original; reaching this bug closes a loop.
    const seen = new Set([bugId]);
    let node = original;
    while (node) {
        if (seen.has(node.id)) return 'That would create a circular duplicate link.';
        seen.add(node.id);
        const next = node.bugData?.resolution === 'duplicate' ? node.bugData.duplicateOf : '';
        node = next ? documents.find(d => d.id === next && d.status !== 'deleted') : null;
    }
    return '';
}

window.reopenBug = async function(id) {
    const idx = documents.findIndex(d => d.id === id);
    if (idx === -1) return;
    document.getElementById('doc-menu')?.remove();
    const doc = documents[idx];
    if (!doc.bugData) doc.bugData = {};
    // Same withdrawal the drag path performs, via one helper so the two routes
    // out of Closed cannot drift again. The count is derived, so nothing is +1'd.
    archiveBugResolution(doc);
    recordBugStatusChange(doc, 'open');
    await persist();
    renderContent();
    toast('Bug reopened', 'info');
};

window.cancelEdit = function() {
    if (state._editorSnapshot !== undefined && _captureEditorFormState() !== state._editorSnapshot) {
        showModal(`
            <div class="p-2 text-center">
                <i class="fa-solid fa-triangle-exclamation text-3xl mb-4" style="color:#f59e0b;"></i>
                <h3 class="font-heading font-bold text-lg mb-2">Discard unsaved changes?</h3>
                <p class="text-sm mb-6" style="color:var(--tx-m);">You have unsaved edits. Leaving now will lose them.</p>
                <div class="flex gap-3 justify-center">
                    <button class="btn-s" data-onclick="closeModal()">Keep Editing</button>
                    <button class="btn-d" data-onclick="_forceCancelEdit()">Discard</button>
                </div>
            </div>
        `);
        return;
    }
    _forceCancelEdit();
};

window._forceCancelEdit = function() {
    closeModal();
    if (window.tuiEditor) { try { window.tuiEditor.destroy(); } catch(e) {} }
    window.tuiEditor = null;
    state.editorTags = [];
    state.editorMode = 'edit';
    state._editorSnapshot = undefined;
    pendingImageReplacements.clear();
    navigateBack();
};

// Filter test-case picker by title/module without resetting checkbox state.
window._filterTestRunTcList = function(query) {
    const q = (query || '').trim().toLowerCase();
    let visible = 0;
    document.querySelectorAll('.testrun-tc-row').forEach(row => {
        const match = (row.getAttribute('data-filter-key') || '').includes(q);
        row.style.display = match ? '' : 'none';
        if (match) visible++;
    });
    const empty = document.getElementById('ed-run-tc-empty');
    if (empty) empty.classList.toggle('hidden', !(q && visible === 0));
};

window._updateTestRunTcCount = function() {
    const el = document.getElementById('ed-run-tc-count');
    if (!el) return;
    const checked = document.querySelectorAll('.testrun-tc-cb:checked').length;
    el.textContent = checked > 0 ? `${checked} selected` : '';
};

window._filterQuickAddTcList = function(query) {
    const q = (query || '').toLowerCase().trim();
    let visible = 0;
    document.querySelectorAll('.quick-add-tc-row').forEach(row => {
        const match = (row.getAttribute('data-filter-key') || '').includes(q);
        row.style.display = match ? '' : 'none';
        if (match) visible++;
    });
    const empty = document.getElementById('quick-add-tc-empty');
    if (empty) empty.classList.toggle('hidden', !(q && visible === 0));
};

window._updateQuickAddCount = function() {
    const checked = document.querySelectorAll('.quick-add-tc-cb:checked').length;
    const btn = document.getElementById('btn-confirm-quick-add');
    const label = document.getElementById('quick-add-tc-count');
    if (label) label.textContent = `${checked} selected`;
    if (btn) {
        btn.disabled = checked === 0;
        btn.textContent = checked > 0 ? `Add (${checked}) to Run` : 'Add to Run';
    }
};

window.openQuickAddTestRunCaseModal = function(runDocId) {
    if (state.sharedView) return;
    const runDoc = documents.find(d => d.id === runDocId);
    if (!runDoc || runDoc.category !== 'testrun') return;
    const targetSet = new Set(runDoc.runData?.targetIds || []);
    const available = documents.filter(d => (d.category === 'testcases' || d.category === 'apitest') && d.status !== 'deleted' && !targetSet.has(d.id));

    showModal(`
        <div class="p-1">
            <div class="flex items-center justify-between mb-3 pb-2 border-b" style="border-color:var(--brd);">
                <div class="flex items-center gap-2">
                    <i class="fa-solid fa-play-circle text-base" style="color:var(--c-testrun);"></i>
                    <h3 class="font-heading font-bold text-base" style="color:var(--tx);">Quick Add Test Cases</h3>
                </div>
                <span class="text-xs" style="color:var(--tx-m);">${available.length} available</span>
            </div>
            ${available.length === 0 ? `
                <div class="text-center py-8" style="color:var(--tx-d);">
                    <i class="fa-solid fa-check-double text-2xl mb-2 opacity-40"></i>
                    <p class="text-sm">All available test cases are already included in this run.</p>
                </div>
                <div class="flex justify-end mt-4"><button class="btn-s" data-onclick="closeModal()">Close</button></div>
            ` : `
                <div class="search-w mb-2">
                    <i class="fa-solid fa-search"></i>
                    <input type="text" id="quick-add-tc-search" class="form-input text-sm" placeholder="Filter by title, module, or tags…" data-oninput="_filterQuickAddTcList(this.value)">
                </div>
                <div id="quick-add-tc-list" class="space-y-1 max-h-72 overflow-y-auto p-1.5 mb-3 rounded-xl" style="background:var(--bg2); border:1px solid var(--brd);">
                    ${available.map(tc => {
                        const steps = tc?.category === 'apitest' ? (tc.apiTcData?.steps || []) : (tc?.tcData?.steps || []);
                        const mod = tc.tcData?.module || tc.apiTcData?.module || '';
                        const filterKey = `${tc.title} ${mod} ${(tc.tags || []).join(' ')}`.toLowerCase();
                        return `
                        <label class="quick-add-tc-row flex items-center gap-3 p-2 rounded-lg cursor-pointer ui-hover-card" data-filter-key="${escHtml(filterKey)}" style="border-bottom:1px solid var(--brd);transition:background .15s;">
                            <input type="checkbox" class="form-checkbox quick-add-tc-cb" value="${escHtml(tc.id)}" data-onchange="_updateQuickAddCount()">
                            <div class="flex-1 min-w-0">
                                <div class="text-sm font-medium truncate" style="color:var(--tx);">${escHtml(tc.title)}</div>
                                <div class="text-[11px] flex items-center gap-2 mt-0.5" style="color:var(--tx-d);">
                                    ${mod ? `<span class="truncate">${escHtml(mod)}</span> &middot; ` : ''}
                                    <span>${steps.length} ${steps.length === 1 ? 'step' : 'steps'}</span>
                                    <span class="st-badge st-${escHtml(tc.status)}">${escHtml(tc.status)}</span>
                                </div>
                            </div>
                        </label>`;
                    }).join('')}
                    <div id="quick-add-tc-empty" class="hidden text-center text-sm py-4" style="color:var(--tx-d);">No test cases match your filter.</div>
                </div>
                <div class="flex items-center justify-between pt-2">
                    <span id="quick-add-tc-count" class="text-xs font-medium" style="color:var(--tx-m);">0 selected</span>
                    <div class="flex items-center gap-2">
                        <button type="button" class="btn-s" data-onclick="closeModal()">Cancel</button>
                        <button type="button" id="btn-confirm-quick-add" class="btn-p" data-onclick="${actionAttr('confirmQuickAddTestCases', runDocId)}" disabled>Add to Run</button>
                    </div>
                </div>
            `}
        </div>
    `);
    setTimeout(() => document.getElementById('quick-add-tc-search')?.focus(), 50);
};

window.confirmQuickAddTestCases = async function(runDocId) {
    if (state.sharedView) return;
    const selected = Array.from(document.querySelectorAll('.quick-add-tc-cb:checked')).map(cb => cb.value);
    if (!selected.length) return;
    const runDoc = documents.find(d => d.id === runDocId);
    if (!runDoc || runDoc.category !== 'testrun') return;
    if (!runDoc.runData) runDoc.runData = { targetIds: [] };
    if (!Array.isArray(runDoc.runData.targetIds)) runDoc.runData.targetIds = [];
    if (!runDoc.runData.snapshot) runDoc.runData.snapshot = {};
    if (!runDoc.runData.metaSnapshot) runDoc.runData.metaSnapshot = {};
    let addedCount = 0;
    selected.forEach(tcId => {
        if (!runDoc.runData.targetIds.includes(tcId)) {
            const tc = documents.find(d => d.id === tcId && (d.category === 'testcases' || d.category === 'apitest') && d.status !== 'deleted');
            if (tc) {
                runDoc.runData.targetIds.push(tcId);
                const steps = tc?.category === 'apitest' ? (tc.apiTcData?.steps || []) : (tc?.tcData?.steps || []);
                runDoc.runData.snapshot[tcId] = steps.map(s => ({ action: s.action || '', expected: s.expected || '' }));
                runDoc.runData.metaSnapshot[tcId] = _liveCaseMeta(tc);
                addedCount++;
            }
        }
    });
    if (!addedCount) return;
    runDoc.updatedAt = Date.now();
    if (state.editingDoc?.id === runDocId) state.editingDoc = { ...runDoc };
    closeModal();
    await persist();
    renderContent();
    toast(`Added ${addedCount} test case${addedCount > 1 ? 's' : ''} to run.`, 'success');
};

window.syncTestRunCaseSnapshot = async function(runDocId, tcId) {
    if (state.sharedView) return;
    const run = documents.find(d => d.id === runDocId);
    const tc = documents.find(d => d.id === tcId && (d.category === 'testcases' || d.category === 'apitest') && d.status !== 'deleted');
    if (!run?.runData || !tc) return;

    const res = run.runData.results?.[tcId] || {};
    const hasRecorded = Object.keys(res).length > 0;
    const drift = _caseDriftStatus(run, tc);
    const resetResults = hasRecorded && drift.stepsDrifted;

    const doSync = async () => {
        if (!run.runData.snapshot) run.runData.snapshot = {};
        if (!run.runData.metaSnapshot) run.runData.metaSnapshot = {};
        if (drift.stepsDrifted || !run.runData.snapshot[tcId]) {
            const steps = tc?.category === 'apitest' ? (tc.apiTcData?.steps || []) : (tc?.tcData?.steps || []);
            run.runData.snapshot[tcId] = steps.map(s => ({ action: s.action || '', expected: s.expected || '' }));
        }
        run.runData.metaSnapshot[tcId] = _liveCaseMeta(tc);
        if (resetResults && run.runData.results) delete run.runData.results[tcId];
        run.updatedAt = Date.now();
        if (state.editingDoc?.id === runDocId) state.editingDoc = { ...run };
        if (resetResults) closeModal();
        await persist();
        renderContent();
        const detail = resetResults ? 'steps (recorded results reset)' : (drift.stepsDrifted ? 'steps' : 'pre-conditions & test data');
        toast(`Synced "${tc.title}" with latest ${detail}.`, 'success');
    };

    if (resetResults) {
        showModal(`
            <div class="p-2 space-y-4">
                <div class="flex items-center gap-2 text-amber-500 font-heading font-bold text-base">
                    <i class="fa-solid fa-triangle-exclamation"></i>
                    <span>Reset Results and Sync Steps?</span>
                </div>
                <p class="text-sm leading-relaxed" style="color:var(--tx-m);">
                    This test case has recorded results in this run. Updating the step definitions to the latest version will reset previous results for <strong>${escHtml(tc.title)}</strong> so step evidence remains strictly aligned with new step text.
                </p>
                <div class="flex justify-end gap-2 pt-2">
                    <button type="button" class="btn-s" data-onclick="closeModal()">Cancel</button>
                    <button type="button" class="btn-p bg-amber-600 hover:bg-amber-700 text-white" id="btn-confirm-sync-single">Reset &amp; Sync</button>
                </div>
            </div>
        `);
        const confirmBtn = document.getElementById('btn-confirm-sync-single');
        if (confirmBtn) confirmBtn.onclick = () => doSync();
    } else {
        await doSync();
    }
};

window.syncAllTestRunCaseSnapshots = async function(runDocId) {
    if (state.sharedView) return;
    const run = documents.find(d => d.id === runDocId);
    if (!run?.runData) return;
    if (!run.runData.snapshot) run.runData.snapshot = {};

    const targetIds = run.runData.targetIds || [];
    const targets = documents.filter(d => targetIds.includes(d.id) && (d.category === 'testcases' || d.category === 'apitest') && d.status !== 'deleted');
    const driftedEntries = targets.map(tc => ({ tc, drift: _caseDriftStatus(run, tc) })).filter(x => x.drift.anyDrifted);

    if (driftedEntries.length === 0) {
        toast('All test cases in this run are already up to date.', 'info');
        return;
    }

    const resetTargets = driftedEntries.filter(x => x.drift.stepsDrifted && Object.keys(run.runData.results?.[x.tc.id] || {}).length > 0);
    const anyReset = resetTargets.length > 0;

    const doSyncAll = async () => {
        if (!run.runData.metaSnapshot) run.runData.metaSnapshot = {};
        let count = 0;
        driftedEntries.forEach(({ tc, drift }) => {
            if (drift.stepsDrifted || !run.runData.snapshot[tc.id]) {
                const steps = tc?.category === 'apitest' ? (tc.apiTcData?.steps || []) : (tc?.tcData?.steps || []);
                run.runData.snapshot[tc.id] = steps.map(s => ({ action: s.action || '', expected: s.expected || '' }));
                if (drift.stepsDrifted && run.runData.results?.[tc.id]) delete run.runData.results[tc.id];
            }
            run.runData.metaSnapshot[tc.id] = _liveCaseMeta(tc);
            count++;
        });
        run.updatedAt = Date.now();
        if (state.editingDoc?.id === runDocId) state.editingDoc = { ...run };
        if (anyReset) closeModal();
        await persist();
        renderContent();
        toast(`Synced ${count} changed test case${count !== 1 ? 's' : ''} with latest definitions.`, 'success');
    };

    if (anyReset) {
        showModal(`
            <div class="p-2 space-y-4">
                <div class="flex items-center gap-2 text-amber-500 font-heading font-bold text-base">
                    <i class="fa-solid fa-triangle-exclamation"></i>
                    <span>Reset Results and Sync All Changed Cases?</span>
                </div>
                <p class="text-sm leading-relaxed" style="color:var(--tx-m);">
                    ${resetTargets.length} test case${resetTargets.length !== 1 ? 's have' : ' has'} modified step definitions outside this run. Syncing will reset recorded results for those cases to prevent result misalignment.
                </p>
                <div class="flex justify-end gap-2 pt-2">
                    <button type="button" class="btn-s" data-onclick="closeModal()">Cancel</button>
                    <button type="button" class="btn-p bg-amber-600 hover:bg-amber-700 text-white" id="btn-confirm-sync-all">Reset &amp; Sync All (${driftedEntries.length})</button>
                </div>
            </div>
        `);
        const confirmBtn = document.getElementById('btn-confirm-sync-all');
        if (confirmBtn) confirmBtn.onclick = () => doSyncAll();
    } else {
        await doSyncAll();
    }
};

// Snapshot test case step definitions and metadata so run context stays accurate.
function _buildRunSnapshot(targetIds) {
    const snapshot = {};
    targetIds.forEach(id => {
        const tc = documents.find(d => d.id === id);
        const steps = tc?.category === 'apitest' ? tc.apiTcData?.steps : tc?.tcData?.steps;
        if (tc && Array.isArray(steps)) {
            snapshot[id] = steps.map(s => ({ action: s.action || '', expected: s.expected || '' }));
        }
    });
    return snapshot;
}

function _buildRunMetaSnapshot(targetIds) {
    const metaSnapshot = {};
    if (typeof _liveCaseMeta !== 'function') return metaSnapshot;
    targetIds.forEach(id => {
        const tc = documents.find(d => d.id === id);
        if (tc) metaSnapshot[id] = _liveCaseMeta(tc);
    });
    return metaSnapshot;
}

// Start a fresh cycle execution of test run with latest step snapshots.
window.rerunTestRun = async function(runId) {
    const orig = documents.find(d => d.id === runId);
    if (!orig || orig.category !== 'testrun') return;
    const targetIds = orig.runData?.targetIds || [];
    if (!targetIds.length) { toast('This run has no test cases to re-execute.', 'warning'); return; }

    const cycleId = orig.runData.cycleId || orig.id;
    if (!orig.runData.cycleId) { orig.runData.cycleId = cycleId; orig.updatedAt = Date.now(); }

    const baseTitle = (orig.title || 'Test Run').replace(/\s*\(Run \d+\)\s*$/, '');
    const cycleRunCount = documents.filter(d => d.category === 'testrun' && d.status !== 'deleted'
        && (d.runData?.cycleId || d.id) === cycleId).length;

    const newRun = {
        id: uid(), title: `${baseTitle} (Run ${cycleRunCount + 1})`, category: 'testrun',
        subfolder: orig.subfolder || '', status: 'draft', content: '',
        tags: [...(orig.tags || [])], favorite: false,
        // Carry the decision forward only when the original made one -- otherwise
        // leave it unset so the copied title still drives the legacy heuristic.
        runData: { targetIds, results: {}, snapshot: _buildRunSnapshot(targetIds), metaSnapshot: _buildRunMetaSnapshot(targetIds), environment: orig.runData?.environment || '', cycleId,
            ...(typeof orig.runData?.isRegression === 'boolean' ? { isRegression: orig.runData.isRegression } : {}) },
        createdAt: Date.now(), updatedAt: Date.now()
    };
    documents.unshift(newRun);
    await persist();
    toast('New execution started — same test cases, fresh results.', 'success');
    viewDoc(newRun.id);
};

// ========================
// RELEASE NOTES GENERATOR (Sprint 17, 17-2)
// ========================
// Generate Markdown changelog from checked runs, bugs, and environments.
window.generateReleaseNotes = function() {
    const hasLinks = document.querySelectorAll('.ed-rel-run:checked, .ed-rel-bug:checked, .ed-rel-env:checked').length > 0;
    if (!hasLinks) {
        toast('Link some test runs, bugs, or environments first.', 'warning');
        return;
    }
    // Check after hasLinks so new release docs are not prompted when empty.
    const currentMd = getEditorMarkdown();
    if (currentMd.trim()) {
        showModal(`
            <div class="text-center">
                <i class="fa-solid fa-triangle-exclamation text-2xl mb-3" style="color:#f59e0b;"></i>
                <h3 class="font-heading font-bold text-lg mb-2">Replace existing notes?</h3>
                <p class="text-sm mb-5" style="color:var(--tx-m);">This will overwrite the current Release Notes content.</p>
                <div class="flex gap-3 justify-center">
                    <button class="btn-s" data-onclick="closeModal()">Cancel</button>
                    <button class="btn-d" data-onclick="closeModal();_doGenerateReleaseNotes()">Replace</button>
                </div>
            </div>`);
        return;
    }
    _doGenerateReleaseNotes();
};

window._doGenerateReleaseNotes = function() {
    const version = document.getElementById('ed-rel-version')?.value.trim() || 'Unreleased';
    const releaseDate = document.getElementById('ed-rel-date')?.value || '';
    const runs = Array.from(document.querySelectorAll('.ed-rel-run:checked')).map(cb => documents.find(d => d.id === cb.value)).filter(Boolean);
    const bugs = Array.from(document.querySelectorAll('.ed-rel-bug:checked')).map(cb => documents.find(d => d.id === cb.value)).filter(Boolean);
    const envs = Array.from(document.querySelectorAll('.ed-rel-env:checked')).map(cb => documents.find(d => d.id === cb.value)).filter(Boolean);

    if (!runs.length && !bugs.length && !envs.length) {
        toast('Link some test runs, bugs, or environments first.', 'warning');
        return;
    }

    let md = `# Release ${version}\n`;
    if (releaseDate) md += `**Date:** ${releaseDate}\n`;

    if (bugs.length) {
        md += `\n## Fixed\n`;
        bugs.forEach(b => {
            const ref = bugRef(b);
            md += `- ${ref ? ref + ' — ' : ''}${escHtml(b.title)}${b.bugData?.severity ? ` (${escHtml(b.bugData.severity)})` : ''}\n`;
        });
    }

    if (runs.length) {
        md += `\n## Tested\n`;
        runs.forEach(r => {
            const results = r.runData?.results || {};
            const targetIds = r.runData?.targetIds || [];
            let total = 0, pass = 0;
            targetIds.forEach(tcId => {
                const steps = r.runData?.snapshot?.[tcId] || [];
                total += steps.length;
                steps.forEach((_, i) => { if (results[tcId]?.[i] === 'pass') pass++; });
            });
            const pct = total ? Math.round(pass / total * 100) : null;
            md += `- ${escHtml(r.title)}${pct !== null ? ` (${pct}% pass)` : ' (no results recorded)'}\n`;
        });
    }

    if (envs.length) {
        md += `\n## Environments\n`;
        envs.forEach(e => { md += `- ${escHtml(e.title)}${e.envData?.status ? ` — ${escHtml(e.envData.status)}` : ''}\n`; });
    }

    setEditorMarkdown(md);
    toast('Release notes generated — review before saving.', 'success');
};

async function _nextBugNumber() {
    if (window.COLLAB_MODE && window.CollabStore?.allocateBugNumber) return await window.CollabStore.allocateBugNumber();
    let max = 0;
    documents.forEach(d => { if (d.category === 'bug' && typeof d.bugNumber === 'number' && d.bugNumber > max) max = d.bugNumber; });
    return (typeof DocStorage !== 'undefined' && DocStorage.allocateBugNumber) ? DocStorage.allocateBugNumber(max) : max + 1;
}

async function saveDoc() {
    if (window.COLLAB_MODE && window.CollabBootstrap?.getCurrentMember?.()?.role === 'viewer') {
        toast('You have view access', 'error');
        return;
    }
    const title = document.getElementById('ed-title')?.value.trim();
    const subfolder = document.getElementById('ed-subfolder')?.value.trim() || '';
    const cat = document.getElementById('ed-cat')?.value;
    const status = document.getElementById('ed-status')?.value;

    let content = getEditorMarkdown();
    let finalContent = content;
    let bugData = null;
    let tcData = null;
    let apiData = null;
    let apiTcData = null;
    let runData = null;
    let envData = null;
    let releaseData = null;
    let tcPlanData = null;

    if (cat === 'bug') {
        const env = document.getElementById('ed-bug-env')?.value || '';
        const browser = document.getElementById('ed-bug-browser')?.value || '';
        const severity = document.getElementById('ed-bug-severity')?.value || 'Minor';
        const precond = document.getElementById('ed-bug-precond')?.value || '';
        const stepInputs = document.querySelectorAll('.bug-step-input');
        const steps = Array.from(stepInputs).map(inp => inp.value.trim()).filter(v => v);
        const rawAssignee = document.getElementById('ed-bug-assignee')?.value || '';
        const { assignee, assigneeUid } = window.CollabAssign?.resolveMember?.(rawAssignee) || { assignee: rawAssignee, assigneeUid: '' };
        const priority = document.getElementById('ed-bug-priority')?.value || 'P3';
        const classification = document.getElementById('ed-bug-classification')?.value || 'unclassified';
        const slaHours = Number(document.getElementById('ed-bug-sla')?.value) || ({ Critical: 4, Major: 24, Minor: 72, Trivial: 168 }[severity] || 72);
        const linkedTc = document.getElementById('ed-bug-linked-tc')?.value || '';
        const expected = document.getElementById('ed-bug-expected')?.value || '';
        const actual = document.getElementById('ed-bug-actual')?.value || '';
        // For a new bug prefilled from a failed test step (B1), the link fields live
        // on state._newBugData; for an edit they live on the existing doc.
        const existing = state.editingDoc?.bugData || state._newBugData || {};
        const triagedAt = existing.resolution
            ? (existing.triagedAt || Date.now())
            : (classification !== 'unclassified' && assignee.trim()
                ? (existing.triagedAt || Date.now()) : null);

        bugData = { env, browser, severity, priority, assignee, assigneeUid, classification, slaHours, triagedAt, precond, steps, expected, actual, linkedTc,
            resolution: existing.resolution || '',
            duplicateOf: existing.duplicateOf || '',
            resolutionHistory: existing.resolutionHistory || [] };
        if (existing.foundInRun) bugData.foundInRun = existing.foundInRun;
        if (existing.foundInTc) bugData.foundInTc = existing.foundInTc;
        if (existing.foundInStep !== undefined && existing.foundInStep !== null && existing.foundInStep !== '') {
            bugData.foundInStep = existing.foundInStep;
        }

        finalContent = `# ${title}

## ${t('bugEnv')}
- **Environment:** ${env || '-'}
- **Device/Browser:** ${browser || '-'}
- **Severity:** ${severity}

${precond ? `## ${t('bugPrecond')}\n${precond}\n` : ''}
## ${t('bugSteps')}\n${steps.length ? steps.map((s, i) => (i + 1) + '. ' + s).join('\n') : '-'}

## ${t('bugExpected')}
${expected || '-'}

## ${t('bugActual')}
${actual || '-'}`;
    } else if (cat === 'testcases') {
        const module = document.getElementById('ed-tc-module')?.value || '';
        const precond = document.getElementById('ed-tc-precond')?.value || '';
        const testData = document.getElementById('ed-tc-data')?.value || '';
        const stepRows = document.querySelectorAll('.tc-step-row');
        const steps = Array.from(stepRows).map(row => ({
            action: row.querySelector('.tc-step-action')?.value.trim() || '',
            expected: row.querySelector('.tc-step-expected')?.value.trim() || ''
        })).filter(s => s.action || s.expected);

        tcData = { module, precond, data: testData, steps };

        finalContent = `# ${title}

${module ? `**Module:** ${module}` : ''}

${precond ? `## ${t('tcPrecond')}\n${precond}\n` : ''}
${testData ? `## ${t('tcData')}\n${testData}\n` : ''}

## ${t('tcSteps')}
| Step | ${t('tcAction')} | ${t('tcExpected')} |
|---|---|---|
${steps.length ? steps.map((s, i) => `| ${i+1} | ${mdCell(s.action)} | ${mdCell(s.expected)} |`).join('\n') : '| - | - | - |'}
`;
    } else if (cat === 'api') {
        const method = document.getElementById('ed-api-method')?.value || 'GET';
        const endpoint = document.getElementById('ed-api-endpoint')?.value || '';
        const module = document.getElementById('ed-api-module')?.value.trim() || '';
        const changeImpact = document.getElementById('ed-api-impact')?.value || 'none';

        const hRows = document.querySelectorAll('.api-header-row');
        const headers = Array.from(hRows).map(row => ({
            key: row.querySelector('.api-key')?.value.trim() || '',
            value: row.querySelector('.api-value')?.value.trim() || '',
            req: row.querySelector('.api-req')?.checked || false
        })).filter(s => s.key || s.value);

        const pRows = document.querySelectorAll('.api-param-row');
        const params = Array.from(pRows).map(row => ({
            key: row.querySelector('.api-key')?.value.trim() || '',
            value: row.querySelector('.api-value')?.value.trim() || '',
            req: row.querySelector('.api-req')?.checked || false
        })).filter(s => s.key || s.value);

        const body = document.getElementById('ed-api-body')?.value || '';
        const rawResponses = Array.from(document.querySelectorAll('.api-response-row')).map(row => ({
            code: row.querySelector('.api-status-select-wrap input[type="hidden"]')?.value || row.querySelector('input[type="hidden"]')?.value || '200',
            body: row.querySelector('.api-response-body')?.value || ''
        }));
        const responses = (window._normalizeApiResponses || _normalizeApiResponses)({ responses: rawResponses });
        const primary = (window._primaryApiExample || _primaryApiExample)(responses);
        const statusCode = primary.code, response = primary.body;

        const previousApi = state.editingDoc?.apiData || {};
        const fpFn = window._apiChangeFingerprint || _apiChangeFingerprint;
        const changeFingerprint = fpFn({ method, endpoint, module, headers, params, body, statusCode, response, responses });
        const previousFingerprint = fpFn(previousApi);
        const markChanged = document.getElementById('ed-api-mark-changed')?.checked || false;
        const tracked = ['low', 'medium', 'high'].includes(changeImpact);
        const changedAt = tracked
            ? (markChanged || !previousApi.changedAt || previousApi.changeImpact !== changeImpact || previousFingerprint !== changeFingerprint ? Date.now() : previousApi.changedAt)
            : null;

        apiData = { method, endpoint, module, changeImpact, changedAt, changeFingerprint, headers, params, body, statusCode, response, responses };

        const respMd = [primary, ...responses.filter(r => r !== primary)].filter(r => r && r.body && r.body.trim())
            .map(r => `## ${t('apiResponse')} (${r.code})\n\`\`\`json\n${r.body}\n\`\`\`\n`).join('\n');

        finalContent = `# ${title}

**Method:** \`${method}\` | **Endpoint:** \`${endpoint}\`

${headers.length ? `## ${t('apiHeaders')}\n| ${t('apiKey')} | ${t('apiValue')} | ${t('apiRequired')} |\n|---|---|---|\n${headers.map(h => `| ${mdCell(h.key) || '-'} | ${mdCell(h.value) || '-'} | ${h.req ? 'Yes' : 'No'} |`).join('\n')}\n` : ''}
${params.length ? `## ${t('apiParams')}\n| ${t('apiKey')} | ${t('apiValue')} | ${t('apiRequired')} |\n|---|---|---|\n${params.map(p => `| ${mdCell(p.key) || '-'} | ${mdCell(p.value) || '-'} | ${p.req ? 'Yes' : 'No'} |`).join('\n')}\n` : ''}
${body ? `## ${t('apiBody')}\n\`\`\`json\n${body}\n\`\`\`\n` : ''}
${respMd ? respMd : ''}`;
    } else if (cat === 'apitest') {
        apiTcData = readApiTestCaseForm();
        apiTcData.steps = buildApiTestSteps(apiTcData);
        finalContent = apiTestCaseMarkdown(title, apiTcData);
    } else if (cat === 'testrun') {
        const checkboxes = document.querySelectorAll('.testrun-tc-cb:checked');
        const targetIds = Array.from(checkboxes).map(cb => cb.value);
        const environment = document.getElementById('ed-run-env')?.value.trim() || '';
        const existingResults = (state.editingDoc && state.editingDoc.runData && state.editingDoc.runData.results) ? state.editingDoc.runData.results : {};
        // Re-saving the run refreshes snapshots to the test cases' current definitions.
        const snapshot = _buildRunSnapshot(targetIds);
        const metaSnapshot = _buildRunMetaSnapshot(targetIds);
        // Preserve cycle membership (B2) across edits of an existing run.
        const cycleId = state.editingDoc?.runData?.cycleId;
        // Explicit from here on: saving a run records the decision instead of
        // leaving Coverage & Impact to infer it from the title.
        const isRegression = !!document.getElementById('ed-run-regression')?.checked;
        runData = { targetIds, results: existingResults, snapshot, metaSnapshot, environment, cycleId, isRegression };
    } else if (cat === 'testplan') {
        const linkedTCs = Array.from(document.querySelectorAll('.tp-tc-cb:checked')).map(cb => cb.value);
        const linkedRuns = Array.from(document.querySelectorAll('.tp-run-cb:checked')).map(cb => cb.value);
        tcPlanData = { linkedTCs, linkedRuns };
    } else if (cat === 'release') {
        const version = document.getElementById('ed-rel-version')?.value || '';
        const releaseDate = document.getElementById('ed-rel-date')?.value || '';
        const relStatus = document.getElementById('ed-rel-status')?.value || 'planning';
        const linkedRuns = Array.from(document.querySelectorAll('.ed-rel-run:checked')).map(cb => cb.value);
        const linkedBugs = Array.from(document.querySelectorAll('.ed-rel-bug:checked')).map(cb => cb.value);
        const linkedEnvs = Array.from(document.querySelectorAll('.ed-rel-env:checked')).map(cb => cb.value);
        const readinessPolicy = normalizeReleasePolicy({
            minPassRate: document.getElementById('ed-rel-min-pass')?.value,
            blockCritical: document.getElementById('ed-rel-block-critical')?.checked,
            blockMajor: document.getElementById('ed-rel-block-major')?.checked,
            requireCompleteExecution: document.getElementById('ed-rel-complete-execution')?.checked,
            requireHealthyEnvironments: document.getElementById('ed-rel-healthy-env')?.checked
        });
        const manualDecision = document.getElementById('ed-rel-decision')?.value || 'auto';
        const decisionReason = (document.getElementById('ed-rel-decision-reason')?.value || '').trim().slice(0, 500);
        if (manualDecision !== 'auto' && !decisionReason) {
            toast('Add a reason before overriding the automatic release decision.', 'warning');
            document.getElementById('ed-rel-decision-reason')?.focus();
            return;
        }
        const savedDecisionReason = manualDecision === 'auto' ? '' : decisionReason;
        const previousData = state.editingDoc?.releaseData || {};
        const decisionLog = Array.isArray(previousData.decisionLog) ? previousData.decisionLog.slice(0, 49) : [];
        const decisionChanged = manualDecision !== (previousData.manualDecision || 'auto')
            || savedDecisionReason !== (previousData.decisionReason || '');
        if (decisionChanged) {
            decisionLog.unshift({
                id: uid(), decision: manualDecision,
                reason: savedDecisionReason || 'Returned to automatic policy', ts: Date.now()
            });
        }
        const releaseDraft = { version, releaseDate, status: relStatus, linkedRuns, linkedBugs, linkedEnvs, readinessPolicy, manualDecision, decisionReason: savedDecisionReason, decisionLog };
        let qualitySnapshot = previousData.qualitySnapshot || null;
        if (relStatus === 'released' && !qualitySnapshot) {
            const measured = calculateReleaseQuality({ ...(state.editingDoc || {}), releaseData: releaseDraft }, documents);
            qualitySnapshot = {
                score: measured.score, passRate: measured.passRate, execution: measured.execution,
                coverage: measured.coverage, defectPoints: measured.defectPoints, openBugs: measured.openBugs,
                hasEvidence: measured.hasEvidence, targetedCases: measured.targetedCases, totalCases: measured.totalCases,
                unmappedBugs: measured.unmappedBugs, modules: measured.modules, capturedAt: Date.now()
            };
        }
        releaseData = { ...releaseDraft, qualitySnapshot };
    } else if (cat === 'environment') {
        const envStatus = document.getElementById('ed-env-status')?.value || 'healthy';
        const propRows = document.querySelectorAll('.env-prop-row');
        const properties = Array.from(propRows).map(row => ({
            label: row.querySelector('.env-prop-label')?.value.trim() || '',
            value: row.querySelector('.env-prop-value')?.value.trim() || '',
            secret: row.querySelector('.env-prop-secret')?.checked || false
        })).filter(p => p.label || p.value);
        const linkedCreds = Array.from(document.querySelectorAll('.ed-env-cred:checked')).map(cb => cb.value);
        const notes = document.getElementById('ed-env-notes')?.value || '';

        envData = { status: envStatus, properties, linkedCreds, notes };
        finalContent = `# Environment Notes\n${notes}`;
    }

    const tags = [...state.editorTags];
    const username = document.getElementById('ed-username')?.value || '';
    const password = document.getElementById('ed-password')?.value || '';
    const rotatedAt = document.getElementById('ed-cred-rotated')?.value || '';

    let taskAssignee = '', taskAssigneeUid = '', taskKanban = '';
    if (cat === 'task') {
        const rawTaskAssignee = document.getElementById('ed-task-assignee')?.value || '';
        const res = window.CollabAssign?.resolveMember?.(rawTaskAssignee) || { assignee: rawTaskAssignee, assigneeUid: '' };
        taskAssignee = res.assignee;
        taskAssigneeUid = res.assigneeUid;
        taskKanban = document.getElementById('ed-task-kanban')?.value || '';
    }

    if (!title) { toast(t('titleRequired'), 'error'); document.getElementById('ed-title')?.focus(); return; }
    const editingIdx = (state.editingDoc && state.editingDoc.id) ? documents.findIndex(d => d.id === state.editingDoc.id) : -1;
    const prevBugUid = (editingIdx !== -1 && documents[editingIdx].category === 'bug') ? (documents[editingIdx].bugData?.assigneeUid || '') : '';
    const prevTaskUid = (editingIdx !== -1 && documents[editingIdx].category === 'task') ? (documents[editingIdx].assigneeUid || documents[editingIdx].taskData?.assigneeUid || '') : '';
    let wasRevived = false;
    if (editingIdx !== -1) {
        const idx = editingIdx;
        DocHistory.save(documents[idx]);
        const taskFields = cat === 'task' ? { assignee: taskAssignee, assigneeUid: taskAssigneeUid, ...(taskKanban ? { kanbanStatus: taskKanban } : {}) } : {};
        documents[idx] = { ...documents[idx], title, category: cat, subfolder, status, content: finalContent, tags, username, password, rotatedAt, bugData: cat === 'bug' ? (bugData !== null ? bugData : documents[idx].bugData) : undefined, tcData: cat === 'testcases' ? (tcData !== null ? tcData : documents[idx].tcData) : undefined, apiData: cat === 'api' ? (apiData !== null ? apiData : documents[idx].apiData) : undefined, apiTcData: cat === 'apitest' ? (apiTcData !== null ? apiTcData : documents[idx].apiTcData) : undefined, runData: cat === 'testrun' ? (runData !== null ? runData : documents[idx].runData) : undefined, envData: cat === 'environment' ? (envData !== null ? envData : documents[idx].envData) : undefined, releaseData: cat === 'release' ? (releaseData !== null ? releaseData : documents[idx].releaseData) : undefined, tcPlanData: cat === 'testplan' ? (tcPlanData !== null ? tcPlanData : documents[idx].tcPlanData) : undefined, ...taskFields, updatedAt: Date.now() };
        if (cat !== 'bug') { delete documents[idx].bugData; delete documents[idx].bugNumber; delete documents[idx].bugStatus; delete documents[idx].bugStatusEvents; }
        if (cat !== 'task') { delete documents[idx].taskData; delete documents[idx].kanbanStatus; delete documents[idx].assignee; delete documents[idx].assigneeUid; }
        if (cat !== 'credential') { delete documents[idx].username; delete documents[idx].password; delete documents[idx].rotatedAt; }
        if (cat !== 'apitest') delete documents[idx].apiTcData; if (cat !== 'environment') delete documents[idx].envData;
        if (cat !== 'testplan') delete documents[idx].tcPlanData; if (cat !== 'testcases') delete documents[idx].tcData;
        if (cat !== 'api') delete documents[idx].apiData; if (cat !== 'testrun') delete documents[idx].runData; if (cat !== 'release') delete documents[idx].releaseData;
        state.editingDoc = { ...documents[idx] };
        if (cat === 'testcases' || cat === 'apitest') {
            const savedDocId = documents[idx].id;
            const liveSteps = (cat === 'apitest' ? apiTcData?.steps : tcData?.steps) || [];
            const normalizedNewSnap = liveSteps.map(s => ({ action: s.action || '', expected: s.expected || '' }));
            const hasMetaHelpers = typeof _liveCaseMeta === 'function' && typeof _normCaseMeta === 'function';
            const normalizedNewMeta = hasMetaHelpers ? _liveCaseMeta(documents[idx]) : null;
            documents.forEach(d => {
                if (d.category === 'testrun' && d.status !== 'deleted' && d.runData?.targetIds?.includes(savedDocId)) {
                    const res = d.runData.results?.[savedDocId] || {};
                    if (Object.keys(res).length === 0) {
                        const currentSnap = d.runData.snapshot?.[savedDocId] || [];
                        const currentMeta = d.runData.metaSnapshot?.[savedDocId];
                        let runChanged = false;
                        if (JSON.stringify(currentSnap) !== JSON.stringify(normalizedNewSnap)) {
                            if (!d.runData.snapshot) d.runData.snapshot = {};
                            d.runData.snapshot[savedDocId] = normalizedNewSnap.map(s => ({ ...s }));
                            runChanged = true;
                        }
                        if (hasMetaHelpers && currentMeta && JSON.stringify(_normCaseMeta(currentMeta)) !== JSON.stringify(normalizedNewMeta)) {
                            d.runData.metaSnapshot[savedDocId] = { ...normalizedNewMeta };
                            runChanged = true;
                        }
                        if (runChanged) d.updatedAt = Date.now();
                    }
                }
            });
        }
    } else if (state.editingDoc && state.editingDoc.id) {
        wasRevived = true;
        const revivedAt = Date.now();
        const revivedBugStatus = cat === 'bug' ? normalizeBugStatusValue(state.editingDoc.bugStatus) : undefined;
        const revivedKanban = cat === 'task' ? (taskKanban || state.editingDoc.kanbanStatus || 'todo') : undefined;
        const revived = { id: uid(), title, category: cat, subfolder, status, content: finalContent, tags, username, password, rotatedAt, bugData, tcData, apiData, apiTcData, runData, envData, releaseData, tcPlanData, assignee: cat === 'task' ? taskAssignee : '', assigneeUid: cat === 'task' ? taskAssigneeUid : '', kanbanStatus: revivedKanban, bugStatus: revivedBugStatus, bugStatusEvents: cat === 'bug' ? [{ type: 'status_changed', from: null, to: revivedBugStatus, ts: revivedAt }] : undefined, bugNumber: cat === 'bug' ? (state.editingDoc.bugNumber || (await _nextBugNumber())) : undefined, favorite: false, createdAt: revivedAt, updatedAt: revivedAt };
        documents.unshift(revived);
        state.editingDoc = { ...revived };
        state.category = cat;
    } else {
        const createdAt = Date.now();
        const newKanban = cat === 'task' ? (taskKanban || 'todo') : undefined;
        const newDoc = { id: uid(), title, category: cat, subfolder, status, content: finalContent, tags, username, password, rotatedAt, bugData, tcData, apiData, apiTcData, runData, envData, releaseData, tcPlanData, assignee: cat === 'task' ? taskAssignee : '', assigneeUid: cat === 'task' ? taskAssigneeUid : '', kanbanStatus: newKanban, bugStatus: cat === 'bug' ? 'new' : undefined, bugStatusEvents: cat === 'bug' ? [{ type: 'status_changed', from: null, to: 'new', ts: createdAt }] : undefined, bugNumber: cat === 'bug' ? (await _nextBugNumber()) : undefined, favorite: false, createdAt, updatedAt: createdAt };
        documents.unshift(newDoc);
        state.editingDoc = { ...newDoc };
        state.category = cat;
    }
    const saveNotice = editingIdx !== -1 ? { msg: t('docUpdated'), type: 'success' } : (wasRevived ? { msg: 'Original document was removed elsewhere — saved as a new copy.', type: 'info' } : { msg: t('docCreated'), type: 'success' });
    window.CollabStore?.clearLastConflict?.();
    try { await persist(); } catch (err) { toast(err?.message || 'Failed to save document', 'error'); return; }
    if (window.CollabStore?.getLastConflict?.()) return;
    if (editingIdx !== -1) ActivityLog.record('updated', state.editingDoc);
    else ActivityLog.record('created', state.editingDoc);
    toast(saveNotice.msg, saveNotice.type);
    state.view = 'viewer';
    if (window.tuiEditor) { try { window.tuiEditor.destroy(); } catch(e) {} }
    if (window.tuiViewer) { try { window.tuiViewer.destroy(); } catch(e) {} window.tuiViewer = null; }
    window.currentViewerDocId = null;
    window.tuiEditor = null;
    state._editorSnapshot = undefined;
    history.replaceState({}, '', _appUrl(state.editingDoc.id));
    if (cat === 'bug') window.CollabAssign?.notifyAssignment?.({ doc: state.editingDoc, kind: 'bug', signalKey: '', oldUid: prevBugUid, newUid: bugData?.assigneeUid || '' });
    if (cat === 'task') window.CollabAssign?.notifyAssignment?.({ doc: state.editingDoc, kind: 'task', signalKey: '', oldUid: prevTaskUid, newUid: taskAssigneeUid });
    await new Promise(r => setTimeout(() => requestAnimationFrame(r), 60));
    render();
}

async function toggleFav(id) {
    if (state.sharedView) return;
    const doc = documents.find(d => d.id === id);
    if (doc) {
        doc.favorite = !doc.favorite;
        await persist();
        render();
    }
}

// Credential rotation reminder quick action (Sprint 18, 18-2).
window.markCredentialRotated = async function(id) {
    if (state.sharedView) return;
    const doc = documents.find(d => d.id === id && d.category === 'credential');
    if (!doc) return;
    doc.rotatedAt = new Date().toISOString().slice(0, 10);
    doc.updatedAt = Date.now();
    if (state.editingDoc?.id === id) state.editingDoc = { ...doc };
    await persist();
    render();
    toast('Marked as rotated today.', 'success');
};

async function duplicateDoc(id) {
    const doc = documents.find(d => d.id === id);
    if (!doc) return;
    // Deep-clone so nested objects are not shared by reference (US-402).
    const dup = (typeof structuredClone === 'function') ? structuredClone(doc) : JSON.parse(JSON.stringify(doc));
    dup.id = uid();
    dup.title = doc.title + ' (Copy)';
    dup.favorite = false;
    dup.createdAt = Date.now();
    dup.updatedAt = Date.now();
    // A duplicated bug is a distinct report — give it its own BUG-### (US-202).
    if (dup.category === 'bug') {
        dup.bugNumber = await _nextBugNumber();
        // Duplicated bug resets to new status.
        dup.bugStatus = 'new';
        dup.bugStatusEvents = [{
            type: 'status_changed',
            from: null,
            to: 'new',
            ts: dup.createdAt
        }];
        dup.bugData = { ...(dup.bugData || {}), resolution: '', duplicateOf: '', resolutionHistory: [], triagedAt: null };
        delete dup.bugData.reopenCount;
    }
    documents.unshift(dup);
    ActivityLog.record('created', dup, { note: 'duplicated' });
    await persist();
    toast(t('docDuplicated'), 'success');
    render();
}
