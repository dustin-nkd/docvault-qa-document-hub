// RENDER VIEWER
function renderBugTriage(doc) {
    const info = bugTriageInfo(doc);
    const data = doc.bugData || {};
    const statusLabel = {
        pending: t('triageStatusPending'), soon: t('triageStatusSoon'), breached: t('triageStatusBreached'),
        done: t('triageStatusDone'), missed: t('triageStatusMissed'), duplicate: t('triageStatusDuplicate')
    }[info.stateName];
    const slaDetail = info.triagedAt
        ? `${t('triageDecidedAt', { time: fmtDate(info.triagedAt) })} &middot; ${info.outsideSla ? t('triageMissedSla') : t('triageMetSla')}`
        : info.remaining <= 0
    ? t('triageOverdueBy', { time: bugTriageDuration(info.remaining) })
    : t('triageDueIn', { time: bugTriageDuration(info.remaining) });
    const original = info.duplicate
        ? documents.find(candidate => candidate.id === data.duplicateOf && candidate.status !== 'deleted')
        : null;
    const decision = info.duplicate ? t('triageDecisionDuplicate')
        : info.triagedAt ? t('triageDecisionFix')
        : statusLabel;

    return `<section class="bug-triage-card is-${info.stateName}">
        <div class="bug-triage-head">
    <div><h3>${t('triageTitle')}</h3><p>${t('triageCardSub')}</p></div>
    <span class="bug-triage-status is-${info.stateName}">${statusLabel}</span>
        </div>
        <div class="bug-triage-grid">
    <div><span>${t('triageClassification')}</span><b>${escHtml(info.classificationLabel)}</b></div>
    <div><span>${t('triageOwner')}</span><b>${escHtml(data.assignee || t('triageNoOwner'))}</b></div>
    <div><span>${t('triageDeadline')}</span><b>${info.slaHours}h &middot; ${slaDetail}</b></div>
    <div><span>${t('triageDecision')}</span><b>${decision}</b></div>
        </div>
        ${info.missing.length && !info.duplicate ? `<div class="bug-triage-missing">${info.missing.map(item => `<span><i class="fa-solid fa-circle-exclamation"></i>${item}</span>`).join('')}</div>` : ''}
        ${info.duplicate ? `<div class="bug-triage-original">
    <i class="fa-solid fa-copy"></i>
    ${original && !state.sharedView
        ? `<button data-onclick="viewDoc('${original.id}')">${bugRef(original)} &middot; ${escHtml(original.title)}</button>`
        : `<span>${original ? `${bugRef(original)} &middot; ${escHtml(original.title)}` : t('triageDecisionDuplicate')}</span>`}
        </div>` : ''}
        ${state.sharedView ? '' : `<div class="bug-triage-actions">
    <button class="btn-s text-xs" data-onclick="editDoc('${doc.id}')"><i class="fa-solid fa-user-check"></i>${t('triageEdit')}</button>
    ${info.duplicate ? '' : `<button class="btn-s text-xs" data-onclick="promptDuplicateBug('${doc.id}')"><i class="fa-solid fa-copy"></i>${t('triageMarkDuplicate')}</button>`}
        </div>`}
    </section>`;
}

function renderReleaseQualityScorecard(release) {
    const quality = getReleaseQuality(release, documents);
    const previousRelease = documents
        .filter(item => item.category === 'release' && item.status !== 'deleted' && item.id !== release.id && (item.createdAt || 0) < (release.createdAt || 0))
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))[0] || null;
    const baseline = previousRelease ? getReleaseQuality(previousRelease, documents) : null;
    const deltaScore = baseline ? quality.score - baseline.score : null;
    const band = !quality.hasEvidence ? 'unknown' : quality.score >= 85 ? 'strong' : quality.score >= 70 ? 'watch' : 'risk';
    const bandLabel = {
        strong: t('scoreBandStrong'), watch: t('scoreBandWatch'),
        risk: t('scoreBandRisk'), unknown: t('scoreBandUnknown')
    }[band];
    const deltaHtml = value => value == null
        ? `<span class="score-delta is-flat">${t('scoreNoBaseline')}</span>`
        : `<span class="score-delta ${value > 0 ? 'is-up' : value < 0 ? 'is-down' : 'is-flat'}">${value > 0 ? '+' : ''}${value}</span>`;
    const dimensions = [
        { key: 'passRate', label: t('scorePassRate'), value: quality.passRate, max: 100, weight: QUALITY_SCORE_WEIGHTS.passRate },
        { key: 'execution', label: t('scoreExecution'), value: quality.execution, max: 100, weight: QUALITY_SCORE_WEIGHTS.execution },
        { key: 'coverage', label: t('scoreCoverage'), value: quality.coverage, max: 100, weight: QUALITY_SCORE_WEIGHTS.coverage },
        { key: 'defectPoints', label: t('scoreDefects'), value: quality.defectPoints, max: QUALITY_SCORE_WEIGHTS.defects, weight: QUALITY_SCORE_WEIGHTS.defects }
    ];
    const driverCandidates = baseline ? dimensions.map(item => {
        const previous = Number(baseline[item.key]) || 0;
        const current = Number(quality[item.key]) || 0;
        const contribution = item.key === 'defectPoints'
    ? current - previous
    : (current - previous) * item.weight / 100;
        return { ...item, previous, current, contribution };
    }).filter(item => Math.abs(item.contribution) >= .5).sort((a, b) => Math.abs(b.contribution) - Math.abs(a.contribution)).slice(0, 2) : [];
    const baselineModules = new Map((baseline?.modules || []).map(item => [_qualityModuleKey(item.name), item]));

    return `<details class="quality-scorecard">
        <summary>
            <div class="quality-score-head">
    <div>
        <h3>${t('scoreTitle')}</h3>
        <p>${t('scoreSub')}</p>
    </div>
    <span class="quality-baseline">
        <b>${t('scoreBaseline')}</b>
        ${previousRelease ? escHtml(previousRelease.releaseData?.version || previousRelease.title) : t('scoreFirstRelease')}
    </span>
            </div>
            <div class="quality-score-overview">
    <div class="quality-score-value is-${band}">
        <strong>${quality.score}</strong><span>/100</span>
        <em>${bandLabel}</em>
    </div>
    <div class="quality-score-summary">
        <span>${t('scoreVsBaseline')}</span>
        <div>${deltaHtml(deltaScore)}<b>${baseline ? `${baseline.score}/100` : t('scoreNoBaseline')}</b></div>
        <small>${quality.source === 'snapshot' && quality.capturedAt ? t('scoreFrozen', { time: fmtDate(quality.capturedAt) }) : t('scoreLive')}</small>
    </div>
    <div class="quality-drivers">
        <span>${t('scoreDrivers')}</span>
        ${driverCandidates.length ? driverCandidates.map(item => `<b class="${item.contribution > 0 ? 'is-up' : 'is-down'}">
        <i class="fa-solid ${item.contribution > 0 ? 'fa-arrow-trend-up' : 'fa-arrow-trend-down'}"></i>
        ${item.label} ${item.contribution > 0 ? '+' : ''}${Math.round(item.contribution)}
        </b>`).join('') : `<small>${baseline ? t('scoreStable') : t('scoreNeedsBaseline')}</small>`}
    </div>
            </div>
        </summary>
        <div class="quality-dimensions">
    ${dimensions.map(item => {
        const pct = Math.max(0, Math.min(100, item.value / item.max * 100));
        const display = item.key === 'defectPoints' ? `${item.value}/${item.max}` : `${item.value}%`;
        return `<div>
        <span>${item.label}<em>${t('scoreWeight', { value: item.weight })}</em></span>
        <b>${display}</b>
        <i><u style="width:${pct}%"></u></i>
        </div>`;
    }).join('')}
        </div>
        <div class="quality-modules">
    <div class="quality-modules-head"><b>${t('scoreModules')}</b><span>${t('scoreModulesSub')}</span></div>
    ${quality.modules.length ? quality.modules.map(module => {
        const previous = baselineModules.get(_qualityModuleKey(module.name));
        const moduleDelta = previous ? module.score - previous.score : null;
        return `<div class="quality-module-row">
        <strong>${escHtml(module.name)}</strong>
        <span class="quality-module-score">${module.score}<small>/100</small>${deltaHtml(moduleDelta)}</span>
        <span><b>${module.passRate}%</b><small>${t('scorePassRate')}</small></span>
        <span><b>${module.execution}%</b><small>${t('scoreExecution')}</small></span>
        <span><b>${module.coverage}%</b><small>${t('scoreCoverage')}</small></span>
        <span><b>${module.openBugs}</b><small>${t('scoreOpenBugs')}</small></span>
        </div>`;
    }).join('') : `<div class="quality-empty">${t('scoreNoModules')}</div>`}
        </div>
    </details>`;
}

function _liveCaseSteps(tc) {
    const steps = tc?.category === 'apitest' ? tc.apiTcData?.steps : tc?.tcData?.steps;
    return Array.isArray(steps) ? steps : [];
}

function _runCaseOutcome(steps, row) {
    const values = (Array.isArray(steps) ? steps : []).map((_, i) => (row && row[i]) || 'untested');
    if (values.includes('fail')) return 'fail';
    if (values.includes('blocked')) return 'blocked';
    if (values.length > 0 && values.every(value => value === 'pass')) return 'pass';
    return 'untested';
}

function toggleAllTestRunCases() {
    const root = document.getElementById('testrun-cases');
    const label = document.getElementById('testrun-toggle-all-label');
    if (!root || !label) return;
    const expand = label.textContent === 'Expand all';
    const runId = root.getAttribute ? root.getAttribute('data-run-id') : null;
    const st = typeof state !== 'undefined' ? state : null;
    if (st && runId) {
        if (!st._testRunOpen) st._testRunOpen = {};
        st._testRunOpen[runId] = {};
    }
    Array.from(root.children).forEach(node => {
        if (node.tagName === 'DETAILS') {
            node.open = expand;
            const tcId = node.getAttribute ? node.getAttribute('data-tc-id') : null;
            if (st && runId && tcId) st._testRunOpen[runId][tcId] = expand;
        }
    });
    label.textContent = expand ? 'Collapse all' : 'Expand all';
    const icon = document.getElementById('testrun-toggle-all-icon');
    if (icon) icon.className = expand ? 'fa-solid fa-chevron-up' : 'fa-solid fa-chevron-down';
}
window.toggleAllTestRunCases = toggleAllTestRunCases;

function setTestRunSort(runIdOrSort, maybeSort) {
    let runId = null;
    let sort = runIdOrSort;
    if (maybeSort !== undefined) {
        runId = runIdOrSort;
        sort = maybeSort;
    }
    const allowed = ['added', 'name-asc', 'name-desc', 'time'];
    const validSort = allowed.includes(sort) ? sort : 'added';
    if (typeof state !== 'undefined') {
        if (!state._testRunSort || typeof state._testRunSort !== 'object') state._testRunSort = {};
        if (runId) {
            state._testRunSort[runId] = validSort;
        } else {
            if (state.editingDoc?.id) state._testRunSort[state.editingDoc.id] = validSort;
            state._testRunSortDefault = validSort;
        }
    }
    if (typeof renderContent === 'function') renderContent();
}
window.setTestRunSort = setTestRunSort;

if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('toggle', (e) => {
        const target = e.target;
        if (!target || target.tagName !== 'DETAILS') return;
        const root = target.closest ? target.closest('#testrun-cases') : null;
        const runId = root?.getAttribute ? root.getAttribute('data-run-id') : null;
        const tcId = target.getAttribute ? target.getAttribute('data-tc-id') : null;
        if (runId && tcId && typeof state !== 'undefined') {
            if (!state._testRunOpen) state._testRunOpen = {};
            if (!state._testRunOpen[runId]) state._testRunOpen[runId] = {};
            state._testRunOpen[runId][tcId] = target.open;
            const allCases = Array.from(root.children || []).filter(n => n.tagName === 'DETAILS');
            const allCollapsed = allCases.length > 0 && allCases.every(n => !n.open);
            const label = document.getElementById('testrun-toggle-all-label');
            const icon = document.getElementById('testrun-toggle-all-icon');
            if (label) label.textContent = allCollapsed ? 'Expand all' : 'Collapse all';
            if (icon) icon.className = allCollapsed ? 'fa-solid fa-chevron-down' : 'fa-solid fa-chevron-up';
        }
    }, true);
}

function renderApiTestViewer(doc) {
    const tc = doc.apiTcData || {};
    const method = tc.method || 'GET';
    const methodColor = { GET: '#10b981', POST: '#6366f1', PUT: '#f97316', PATCH: '#f59e0b', DELETE: '#ef4444' }[method] || '#60a5fa';
    const statusCode = String(tc.expectedStatus || '');
    const statusNum = parseInt(statusCode, 10);
    const statusColor = statusNum < 300 ? '#10b981' : statusNum < 400 ? '#60a5fa' : statusNum < 500 ? '#f97316' : '#ef4444';
    const scenarioLabels = { positive: t('apiTcPositive'), negative: t('apiTcNegative'), auth: t('apiTcAuth'), boundary: t('apiTcBoundary'), contract: t('apiTcContract') };
    const spec = tc.linkedApiId ? documents.find(item => item.id === tc.linkedApiId && item.status !== 'deleted') : null;
    const filled = list => (list || []).filter(row => row && String(row.key || '').trim());
    const table = (title, list) => {
        const rows = filled(list);
        if (!rows.length) return '';
        return `<div><p class="text-[11px] font-medium mb-2" style="color:var(--tx-m);">${title}</p><div class="rounded-lg overflow-hidden" style="border:1px solid var(--brd);">${rows.map((row, index) => `<div class="flex items-baseline gap-3 px-3 py-2 font-mono text-xs" style="background:${index % 2 ? 'transparent' : 'var(--card)'};"><span class="shrink-0 font-medium" style="color:var(--tx-d);min-width:96px;word-break:break-all;">${escHtml(row.key)}</span><span style="color:var(--tx);word-break:break-all;">${escHtml(row.value || '—')}</span></div>`).join('')}</div></div>`;
    };
    const checks = (tc.checks || []).filter(check => check && String(check.path || '').trim()).map(check => ({
        key: check.path,
        value: String(check.expected || '').trim() ? check.expected : 'present'
    }));
    const blocks = [table(t('apiTcPath'), tc.pathParams), table(t('apiParams'), tc.query), table(t('apiHeaders'), tc.headers), table(t('apiTcChecks'), checks)].filter(Boolean);
    const step = (tc.steps || [])[0] || {};
    const pre = value => `<pre class="text-xs p-3 rounded-lg overflow-x-auto" style="background:var(--card);border:1px solid var(--brd);color:var(--tx);white-space:pre-wrap;word-break:break-all;margin:0;">${escHtml(value)}</pre>`;
    return `<div class="api-viewer-card mb-6 rounded-xl overflow-hidden" style="border:1px solid var(--brd);">
        <div class="flex items-center gap-3 px-4 py-3" style="background:var(--card);border-bottom:1px solid var(--brd);">
    <span class="text-xs font-bold px-2.5 py-1 rounded font-mono shrink-0" style="background:${methodColor}22;color:${methodColor};">${escHtml(method)}</span>
    <span class="font-mono text-sm flex-1 truncate" style="color:var(--tx);">${escHtml(tc.endpoint || '/')}</span>
    ${statusCode ? `<span class="text-xs font-bold px-2 py-0.5 rounded font-mono shrink-0" style="background:${statusColor}22;color:${statusColor};">${escHtml(statusCode)}</span>` : ''}
        </div>
        <div class="px-4 py-3 flex flex-wrap items-center gap-2 text-[11px]" style="color:var(--tx-m);background:var(--bg2);border-bottom:1px solid var(--brd);">
    <span class="font-semibold" style="color:var(--tx);">${escHtml(scenarioLabels[tc.scenario] || tc.scenario || t('apiTcPositive'))}</span>
    <span>${escHtml(tc.priority || 'P2')}</span>
    ${tc.module ? `<span>${escHtml(tc.module)}</span>` : ''}
    ${spec ? `<button class="underline" data-onclick="viewDoc('${spec.id}')">${escHtml(spec.title)}</button>` : ''}
        </div>
        <div class="p-5">
    ${tc.precond ? `<p class="text-sm mb-4" style="color:var(--tx);"><b style="color:var(--tx-m);">${t('tcPrecond')}</b> ${escHtml(tc.precond)}</p>` : ''}
    ${blocks.length ? `<div class="grid sm:grid-cols-2 gap-4 mb-4">${blocks.join('')}</div>` : ''}
    ${tc.body ? `<div class="mb-4"><p class="text-[11px] font-medium mb-2" style="color:var(--tx-m);">${t('apiBody')}</p>${pre(tc.body)}</div>` : ''}
    ${tc.expectedBody ? `<div class="mb-4"><p class="text-[11px] font-medium mb-2" style="color:var(--tx-m);">${t('apiTcExpectedBody')}</p>${pre(tc.expectedBody)}</div>` : ''}
    ${step.action ? `<div class="text-sm" style="color:var(--tx);"><p class="text-[11px] font-medium mb-1" style="color:var(--tx-m);">${t('tcSteps')}</p><p>${escHtml(step.action)}</p>${step.expected ? `<p class="mt-1" style="color:var(--tx-m);">${escHtml(step.expected)}</p>` : ''}</div>` : ''}
        </div>
    </div>`;
}

function renderTaskViewer(doc) {
    const [label, color] = { todo: [t('todo'), '#64748b'], 'in-progress': [t('inProgress'), '#3b82f6'], review: [t('review'), '#f59e0b'], done: [t('done'), '#10b981'] }[doc?.kanbanStatus] || [t('todo'), '#64748b'];
    const notes = doc?.content?.trim();
    const assignee = doc?.assignee || doc?.taskData?.assignee || '';
    return `<div class="task-viewer-card mb-6 p-5 rounded-xl" style="background:var(--card);border:1px solid var(--brd);"><div class="grid sm:grid-cols-2 gap-4"><div><p class="text-[11px] font-medium tracking-wide uppercase mb-2" style="color:var(--tx-d);">${t('status')}</p><div class="flex items-center gap-2"><span class="text-xs px-2.5 py-1 rounded font-semibold" style="background:${color}20;color:${color};">${escHtml(label)}</span></div></div><div><p class="text-[11px] font-medium tracking-wide uppercase mb-2" style="color:var(--tx-d);">${t('bugAssignee')}</p><div class="flex items-center gap-2">${assignee ? `<span class="text-xs font-semibold flex items-center gap-1.5" style="color:var(--tx);"><i class="fa-solid fa-user text-[11px]" style="color:var(--acc);"></i>${escHtml(assignee)}</span>` : `<span class="text-xs" style="color:var(--tx-d);">${t('triageNoOwner')}</span>`}</div></div></div></div>${notes ? `<div class="mt-6"><p class="text-[11px] font-medium tracking-wide uppercase mb-3" style="color:var(--tx-d);">${t('notes')}</p><div id="viewer-container" class="p-6 rounded-xl toastui-editor-dark" style="background:var(--card);border:1px solid var(--brd);min-height:100px;"></div></div>` : ''}`;
}

function renderViewerCategory(doc) {
    return `
        ${doc.category === 'task' ? renderTaskViewer(doc) : ''}
        ${doc.category === 'bug' ? renderBugReportViewer(doc) : ''}
        ${doc.category === 'bug' ? renderBugTriage(doc) : ''}

        ${doc.category === 'credential' ? `
        <div class="credential-viewer-card mb-6 p-5 rounded-xl" style="background:var(--bg2);border:1px solid var(--brd);">
    ${(() => {
        const info = credRotationInfo(doc);
        if (!info.stale) return '';
        return `<div class="cred-stale-banner flex items-center justify-between gap-3 mb-4 p-3 rounded-lg" style="background:rgba(245,158,11,0.1);border:1px solid rgba(245,158,11,0.3);">
        <div class="flex items-center gap-2 min-w-0">
        <i class="fa-solid fa-triangle-exclamation shrink-0" style="color:#f59e0b;"></i>
        <span class="text-xs" style="color:var(--tx);">Not rotated in <strong>${info.ageDays} days</strong> — consider updating this credential.</span>
        </div>
        ${state.sharedView ? '' : `<button class="btn-s text-xs py-1 px-2.5 shrink-0" data-onclick="markCredentialRotated('${doc.id}')"><i class="fa-solid fa-rotate mr-1"></i>Mark as Rotated</button>`}
        </div>`;
    })()}
    <div class="mb-4">
        <p class="cred-field-label text-[11px] font-medium tracking-wide uppercase mb-2" style="color:var(--tx-d);">Username / Email</p>
        <div class="flex items-center gap-3">
        <div class="cred-avatar ${credAvatarColor(doc.title)} shrink-0">
        <!-- Must not be lazy: the icon starts hidden, so a lazy image is never
        fetched and never gets the load event that would reveal it. -->
        <img class="cred-favicon" src="https://icons.duckduckgo.com/ip3/${encodeURIComponent(guessDomain(doc.title))}.ico" alt="" width="20" height="20">
        <span>${escHtml(doc.title.charAt(0).toUpperCase())}</span>
        </div>
        <div class="flex-1 flex items-center gap-2 min-w-0">
        <div class="cred-field-box flex-1 flex items-center px-3 py-2 rounded-lg min-w-0" style="background:var(--bg);border:1px solid var(--brd);">
        <span class="cred-field-val text-sm font-mono truncate" style="color:var(--tx);">${escHtml(doc.username || 'N/A')}</span>
        </div>
        ${doc.username ? `<button class="btn-s py-2 px-4 shrink-0" data-onclick="copyUsername('${doc.id}', this)"><i class="fa-solid fa-copy mr-1.5"></i>${t('copy')}</button>` : ''}
        </div>
        </div>
    </div>
    <div>
        <p class="cred-field-label text-[11px] font-medium tracking-wide uppercase mb-1.5" style="color:var(--tx-d);">Password</p>
        ${state.sharedView ? `
        <div class="cred-field-box flex items-center gap-2 px-3 py-2 rounded-lg" style="background:var(--bg);border:1px solid var(--brd);color:var(--tx-m);">
        <i class="fa-solid fa-lock text-sm"></i>
        <span class="cred-field-val text-sm">Password hidden in shared view</span>
        </div>` : `
        <div class="flex items-center gap-2">
        <div class="cred-field-box flex-1 flex items-center gap-2 px-3 py-2 rounded-lg" style="background:var(--bg);border:1px solid var(--brd);">
        <input type="password" id="view-pw" value="${escHtml(doc.password || '')}" class="cred-field-input bg-transparent border-none outline-none text-sm w-full font-mono tracking-wider" style="color:var(--tx);" readonly>
        <button id="view-pw-btn" class="cred-eye-btn text-xs p-1 ui-hover-text" style="color:var(--tx-m);transition:color .2s;" aria-label="Show password" title="Show password" data-onclick="togglePasswordVisibility('view-pw', this)"><i class="fa-solid fa-eye" aria-hidden="true"></i></button>
        </div>
        <button class="btn-p py-2 px-4" data-onclick="copyPassword('${doc.id}', this)"><i class="fa-solid fa-copy mr-1.5"></i>Copy</button>
        </div>`}
    </div>
        </div>
        ` : ''}

        ${doc.category === 'environment' ? (() => {
        const envSt = ({
            healthy: ['Healthy', '#10b981'],
            maintenance: ['Maintenance', '#f59e0b'],
            degraded: ['Degraded', '#f59e0b'],
            down: ['Down', '#ef4444']
        })[doc.envData?.status] || ['Unknown', 'var(--tx-d)'];
        const envLabel = envSt[0], envColor = envSt[1];
        const envBg = envColor.startsWith('#') ? `${envColor}22` : 'rgba(122,139,168,0.1)';
        const envBorder = envColor.startsWith('#') ? `${envColor}55` : 'var(--brd)';
        const props = doc.envData?.properties || [];
        const legacyProps = [];
        if (!props.length) {
            const ed = doc.envData || {};
            if (ed.frontendUrl) legacyProps.push({label: 'Frontend URL', value: ed.frontendUrl, secret: false});
            if (ed.backendUrl) legacyProps.push({label: 'Backend API URL', value: ed.backendUrl, secret: false});
            if (ed.dbInfo) legacyProps.push({label: 'Database Connection', value: ed.dbInfo, secret: true});
        }
        const allProps = props.length ? props : legacyProps;
        const hasCreds = !!(doc.envData?.linkedCreds?.length);
        const hasNotes = !!String(doc.envData?.notes || '').trim();

        return `<div class="env-viewer-card mb-6 p-5 rounded-xl" style="background:var(--bg2);border:1px solid var(--brd);">
<div class="flex items-center justify-between mb-5">
<h3 class="env-viewer-title font-heading font-semibold text-lg" style="color:var(--tx);">Environment Details</h3>
<span class="env-viewer-status px-3 py-1 rounded-full text-[11px] font-bold tracking-wide" style="background:${envBg}; color:${envColor}; border:1px solid ${envBorder};">
<i class="fa-solid fa-circle text-[8px] mr-1.5"></i>${envLabel}
</span>
</div>
${allProps.length ? `<div class="grid sm:grid-cols-2 gap-4 mb-5">
${allProps.map(prop => `<div class="env-prop-card p-4 rounded-lg" style="background:var(--card);border:1px solid var(--brd);">
<p class="env-prop-label text-[11px] font-medium tracking-wide uppercase mb-2" style="color:var(--tx-d);">${escHtml(prop.label)}</p>
<div class="flex items-center gap-2">
${prop.secret ? `<div class="env-secret-box flex-1 flex items-center gap-2 px-3 py-1.5 rounded-lg" style="background:var(--bg);border:1px solid var(--brd);">
<input type="password" id="view-env-prop-${escHtml(prop.label).replace(/\s+/g,'-').toLowerCase()}" value="${escHtml(prop.value)}" class="bg-transparent border-none outline-none text-sm w-full font-mono tracking-wider flex-1" style="color:var(--tx);" readonly>
<button class="btn-s px-2 py-1 text-xs" aria-label="Show ${escHtml(prop.label)}" title="Show ${escHtml(prop.label)}" data-onclick="togglePasswordVisibility('view-env-prop-${escHtml(prop.label).replace(/\s+/g,'-').toLowerCase()}', this)"><i class="fa-solid fa-eye" aria-hidden="true"></i></button>
</div>` : `${prop.value.startsWith('http') ? `<a href="${escHtml(prop.value)}" target="_blank" class="env-viewer-link text-sm font-mono text-emerald-400 hover:underline truncate flex-1">${escHtml(prop.value)}</a>` : `<span class="env-viewer-prop-val text-sm font-mono flex-1 truncate" style="color:var(--tx);">${escHtml(prop.value)}</span>`}`}
<button class="btn-s px-2 py-1 text-xs" aria-label="Copy ${escHtml(prop.label)}" title="Copy ${escHtml(prop.label)}" data-copy-value="${escHtml(prop.value)}" data-onclick="_copyProp(this)"><i class="fa-solid fa-copy" aria-hidden="true"></i></button>
</div>
</div>`).join('')}
</div>` : ''}
${hasCreds ? `<div>
<p class="env-creds-heading text-[11px] font-medium tracking-wide uppercase mb-2" style="color:var(--tx-d);">Linked Credentials</p>
<div class="flex flex-wrap gap-2">
${doc.envData.linkedCreds.map(id => {
const cred = documents.find(d => d.id === id && d.status !== 'deleted');
if (!cred) return '';
return `<div class="env-linked-cred-item flex items-center gap-2 py-1.5 px-3 rounded-lg ${state.sharedView ? '' : 'cursor-pointer '}border ui-hover-card" style="background:var(--bg);border-color:var(--brd);transition:background .15s;" ${state.sharedView ? '' : `data-onclick="viewDoc('${cred.id}')"`}>
<i class="fa-solid fa-key text-xs" style="color:var(--c-cred);"></i>
<span class="text-xs font-medium" style="color:var(--tx);">${escHtml(cred.title)}</span>
</div>`;
}).join('')}
</div>
</div>` : ''}
${hasNotes ? `<div class="${(allProps.length || hasCreds) ? 'mt-5' : ''}">
<p class="text-[11px] font-medium tracking-wide uppercase mb-2" style="color:var(--tx-d);">${t('notes')}</p>
<div class="text-sm leading-relaxed" style="color:var(--tx);white-space:pre-wrap;">${escHtml(doc.envData.notes)}</div>
</div>` : ''}
</div>`;
        })() : ''}

        ${doc.category === 'api' ? `
        ${(() => {
    const api = doc.apiData || {};
    const method = api.method || 'GET';
    const methodColor = { GET: '#10b981', POST: '#6366f1', PUT: '#f97316', PATCH: '#f59e0b', DELETE: '#ef4444' }[method] || '#60a5fa';
    const statusCode = api.statusCode || '200';
    const statusNum = parseInt(statusCode);
    const statusColor = statusNum < 300 ? '#10b981' : statusNum < 400 ? '#60a5fa' : statusNum < 500 ? '#f97316' : '#ef4444';
    const headers = (api.headers || []).filter(h => h.key);
    const params = (api.params || []).filter(p => p.key);
    return `
    <div class="api-viewer-card mb-6 rounded-xl overflow-hidden" style="border:1px solid var(--brd);">

        <!-- Method + Endpoint + Status header bar -->
        <div class="api-viewer-head flex items-center gap-3 px-4 py-3" style="background:var(--card);border-bottom:1px solid var(--brd);">
        <span class="api-viewer-method text-xs font-bold px-2.5 py-1 rounded font-mono shrink-0" style="background:${methodColor}22;color:${methodColor};letter-spacing:.03em;">${escHtml(method)}</span>
        <span class="api-viewer-endpoint font-mono text-sm flex-1 truncate" style="color:var(--tx);">${escHtml(api.endpoint || '/')}</span>
        <span class="api-viewer-status text-xs font-bold px-2 py-0.5 rounded font-mono shrink-0" style="background:${statusColor}22;color:${statusColor};">${escHtml(statusCode)}</span>
        </div>
        ${(api.module || ['low', 'medium', 'high'].includes(api.changeImpact)) ? `
        <div class="api-impact-view">
        ${api.module ? `<span><b>${t('impactModule')}:</b> ${escHtml(api.module)}</span>` : ''}
        ${['low', 'medium', 'high'].includes(api.changeImpact) ? `<span class="impact-level is-${api.changeImpact}">${t(`apiImpact${api.changeImpact[0].toUpperCase()}${api.changeImpact.slice(1)}`)}</span>` : ''}
        ${api.changedAt ? `<span><b>${t('impactChanged')}:</b> ${fmtDate(api.changedAt)}</span>` : ''}
        </div>` : ''}

        <div class="api-viewer-body p-5">
        ${(headers.length || params.length) ? `
        <!-- REQUEST section label -->
        <div class="api-section-divider flex items-center gap-3 mb-3">
        <span class="api-section-title text-[10px] font-bold uppercase tracking-widest shrink-0" style="color:var(--tx-d);">Request</span>
        <div class="api-section-line flex-1" style="height:1px;background:var(--brd);"></div>
        </div>

        <!-- Headers + Params -->
        <div class="grid ${headers.length && params.length ? 'sm:grid-cols-2' : 'grid-cols-1'} gap-4 mb-5">
        ${headers.length ? `
        <div>
        <p class="api-table-title text-[11px] font-medium mb-2" style="color:var(--tx-m);">Headers</p>
        <div class="api-table-box rounded-lg overflow-hidden" style="border:1px solid var(--brd);">
        ${headers.map((h, i) => `
        <div class="api-param-row-view flex items-baseline gap-3 px-3 py-2 font-mono text-xs" style="background:${i % 2 === 0 ? 'var(--card)' : 'transparent'};">
        <span class="api-param-key shrink-0 font-medium" style="color:var(--tx-d);min-width:100px;word-break:break-all;">${escHtml(h.key)}${h.req ? '<span class="api-param-req" style="color:#f97316;margin-left:2px;">*</span>' : ''}</span>
        <span class="api-param-val" style="color:var(--tx);word-break:break-all;">${escHtml(h.value || '—')}</span>
        </div>`).join('')}
        </div>
        </div>` : ''}
        ${params.length ? `
        <div>
        <p class="api-table-title text-[11px] font-medium mb-2" style="color:var(--tx-m);">Query Parameters</p>
        <div class="api-table-box rounded-lg overflow-hidden" style="border:1px solid var(--brd);">
        ${params.map((p, i) => `
        <div class="api-param-row-view flex items-baseline gap-3 px-3 py-2 font-mono text-xs" style="background:${i % 2 === 0 ? 'var(--card)' : 'transparent'};">
        <span class="api-param-key shrink-0 font-medium" style="color:var(--tx-d);min-width:100px;word-break:break-all;">${escHtml(p.key)}${p.req ? '<span class="api-param-req" style="color:#f97316;margin-left:2px;">*</span>' : ''}</span>
        <span class="api-param-val" style="color:var(--tx);word-break:break-all;">${escHtml(p.value || '—')}</span>
        </div>`).join('')}
        </div>
        </div>` : ''}
        </div>` : ''}

        ${api.body ? `
        ${!(headers.length || params.length) ? `
        <div class="api-section-divider flex items-center gap-3 mb-3">
        <span class="api-section-title text-[10px] font-bold uppercase tracking-widest shrink-0" style="color:var(--tx-d);">Request</span>
        <div class="api-section-line flex-1" style="height:1px;background:var(--brd);"></div>
        </div>` : ''}
        <div class="mb-5">
        <p class="api-table-title text-[11px] font-medium mb-2" style="color:var(--tx-m);">Body</p>
        <pre id="viewer-api-body" class="text-xs p-3 rounded-lg overflow-x-auto custom-scrollbar" style="position:relative;background:var(--card);border:1px solid var(--brd);color:var(--tx);font-family:monospace;white-space:pre-wrap;word-break:break-all;margin:0;"><button class="code-copy-btn" data-onclick="_copyPre('viewer-api-body', this)" title="Copy"><i class="fa-regular fa-copy"></i></button>${escHtml(api.body)}</pre>
        </div>` : ''}

        ${typeof renderApiResponseExamples === 'function' ? renderApiResponseExamples(api, doc.id) : ''}
        </div>
    </div>`;
        })()}
        ` : ''}

        ${doc.category === 'apitest' ? renderApiTestViewer(doc) : ''}
        ${doc.category === 'testcases' && typeof renderTestCaseViewer === 'function' ? renderTestCaseViewer(doc) : ''}

        ${doc.category === 'testrun' ? `
        <!-- Test Run Execution UI -->
        ${(() => {
    const results = doc.runData?.results || {};
    const targetIds = doc.runData?.targetIds || [];
    let targets = documents.filter(d => targetIds.includes(d.id) && d.status !== 'deleted');
    const sortMap = (typeof state !== 'undefined' && typeof state._testRunSort === 'object' && state._testRunSort !== null) ? state._testRunSort : {};
    const currentSort = ['added', 'name-asc', 'name-desc', 'time'].includes(sortMap[doc.id])
        ? sortMap[doc.id]
        : (['added', 'name-asc', 'name-desc', 'time'].includes(state?._testRunSortDefault) ? state._testRunSortDefault : 'added');
    if (currentSort === 'name-asc') {
        targets.sort((a, b) => (a.title || '').localeCompare(b.title || ''));
    } else if (currentSort === 'name-desc') {
        targets.sort((a, b) => (b.title || '').localeCompare(a.title || ''));
    } else if (currentSort === 'time') {
        targets.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    } else {
        targets.sort((a, b) => targetIds.indexOf(a.id) - targetIds.indexOf(b.id));
    }
    // Render against snapshot captured when run was saved (US-103).
    const stepsOf = tc => (doc.runData?.snapshot?.[tc.id] || _liveCaseSteps(tc));
    const driftOf = tc => _caseDriftStatus(doc, tc, _liveCaseSteps(tc));
    const driftedCount = targets.filter(tc => driftOf(tc).anyDrifted).length;

    let passCount = 0, failCount = 0, blockedCount = 0, untestedCount = 0;

    targets.forEach(tc => {
        const outcome = _runCaseOutcome(stepsOf(tc), results[tc.id]);
        if (outcome === 'pass') passCount++;
        else if (outcome === 'fail') failCount++;
        else if (outcome === 'blocked') blockedCount++;
        else untestedCount++;
    });

    const totalCases = targets.length;
    const passPct = totalCases ? (passCount / totalCases * 100) : 0, failPct = totalCases ? (failCount / totalCases * 100) : 0;
    const blockedPct = totalCases ? (blockedCount / totalCases * 100) : 0, untestedPct = totalCases ? (untestedCount / totalCases * 100) : 100;

    // Test Cycle & Trend (B2): runs sharing a cycle sorted chronologically.
    const cycleId = doc.runData?.cycleId || doc.id;
    const cycleRuns = documents.filter(d => d.category === 'testrun' && d.status !== 'deleted' && (d.runData?.cycleId || d.id) === cycleId)
        .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));

    // Explicit flag wins, title heuristic fallback.
    const runIsRegression = typeof doc.runData?.isRegression === 'boolean'
        ? doc.runData.isRegression
        : `${doc.title || ''} ${(doc.tags || []).join(' ')}`.toLocaleLowerCase().includes('regression');

    let html = `
    ${(doc.runData?.environment || runIsRegression || !state.sharedView) ? `<div class="flex items-center justify-between mb-3 gap-2 flex-wrap">
        <span class="flex items-center gap-2 flex-wrap">
        ${doc.runData?.environment ? `<span class="text-xs flex items-center gap-1.5 px-2 py-1 rounded" style="background:rgba(99,102,241,0.1);color:#818cf8;" title="Environment / Build"><i class="fa-solid fa-server" style="font-size:10px;"></i>${escHtml(doc.runData.environment)}</span>` : ''}
        ${runIsRegression ? `<span class="text-xs flex items-center gap-1.5 px-2 py-1 rounded" style="background:rgba(52,211,153,0.12);color:#34d399;" title="${escHtml(t('runRegressionHint'))}"><i class="fa-solid fa-shield-halved" style="font-size:10px;"></i>${t('runRegressionBadge')}</span>` : ''}
        </span>
        ${state.sharedView ? '' : `<div class="flex items-center gap-2 ml-auto">
        <button class="btn-s text-xs flex items-center gap-1.5" data-onclick="rerunTestRun('${doc.id}')" title="Start a fresh execution of the same test cases"><i class="fa-solid fa-rotate" style="font-size:11px;"></i> Re-run</button>
        <button class="btn-s text-xs flex items-center gap-1.5" data-onclick="exportTestRunCsv('${doc.id}')" title="Export results to CSV"><i class="fa-solid fa-file-csv" style="font-size:11px;"></i> Export CSV</button>
        </div>`}
    </div>` : ''}
    ${cycleRuns.length > 1 ? `
    <div class="mb-5 p-4 rounded-xl" style="background:var(--bg2);border:1px solid var(--brd);">
        <p class="text-[11px] font-bold uppercase tracking-wider mb-3" style="color:var(--tx-d);"><i class="fa-solid fa-chart-line mr-1.5" style="color:#818cf8;"></i>Pass Rate Trend — ${cycleRuns.length} executions</p>
        <div class="flex items-end gap-2" style="height:64px;">
        ${cycleRuns.map(r => {
        const isCurrent = r.id === doc.id;
        const rResults = r.runData?.results || {}, rTargets = r.runData?.targetIds || [], rSnapshot = r.runData?.snapshot || {};
        const rPass = rTargets.filter(id => _runCaseOutcome(Array.isArray(rSnapshot[id]) ? rSnapshot[id] : [], rResults[id]) === 'pass').length;
        const hasTargets = rTargets.length > 0;
        const pct = hasTargets ? Math.round(rPass / rTargets.length * 100) : 0;
        const color = !hasTargets ? 'var(--brd-l)' : pct >= 80 ? '#10b981' : pct >= 50 ? '#f59e0b' : '#ef4444';
        return `<div class="flex-1 flex flex-col items-center justify-end gap-1 cursor-pointer" title="${escHtml(r.title)} — ${hasTargets ? pct + '%' : 'no results'}" data-onclick="viewDoc('${r.id}')">
        <span class="text-[10px] font-bold" style="color:${color};">${hasTargets ? pct + '%' : '—'}</span>
        <div style="width:100%;max-width:28px;height:${Math.max(4, pct * 0.4)}px;background:${color};border-radius:3px 3px 0 0;${isCurrent ? 'outline:2px solid #fff3;outline-offset:1px;' : ''}"></div>
        </div>`;
        }).join('')}
        </div>
    </div>` : ''}
    <div class="mb-6 grid grid-cols-2 sm:grid-cols-4 gap-4">
        ${[
        { l: t('pass'), c: passCount, col: '#10b981' },
        { l: t('fail'), c: failCount, col: '#ef4444' },
        { l: t('blocked'), c: blockedCount, col: '#f59e0b' },
        { l: t('untested'), c: untestedCount, col: 'var(--tx-m)' }
        ].map(b => `<div class="p-4 rounded-xl flex flex-col justify-center items-center" style="background:var(--bg2); border:1px solid var(--brd); box-shadow: 0 4px 6px rgba(0,0,0,0.05);">
        <div class="text-[11px] uppercase tracking-wider font-semibold mb-1" style="color:var(--tx-m);">${b.l}</div>
        <div class="text-3xl font-bold" style="color:${b.col};">${b.c}</div>
        </div>`).join('')}
    </div>

    <div class="mb-8">
        <div class="flex items-center justify-between mb-2">
        <span class="text-xs font-semibold uppercase tracking-wider" style="color:var(--tx-m);">${t('testRunProgress')} (${totalCases} ${totalCases === 1 ? 'case' : 'cases'})</span>
        <span class="text-xs font-medium" style="color:var(--tx);">${Math.round(passPct)}% Passed</span>
        </div>
        <div class="w-full h-1.5 rounded-full overflow-hidden flex" style="background:var(--bg2); border:1px solid var(--brd);">
        ${[{ w: passPct, c: '#10b981' }, { w: failPct, c: '#ef4444' }, { w: blockedPct, c: '#f59e0b' }, { w: untestedPct, c: 'transparent' }].map(s => `<div style="width:${s.w}%;background:${s.c};${s.c !== 'transparent' ? 'transition:width .4s ease;' : ''}"></div>`).join('')}
        </div>
    </div>
    `;

    const quickAddBtn = !state.sharedView
        ? `<button type="button" id="btn-quick-add-tc" class="btn-s text-xs flex items-center gap-1.5" data-onclick="${actionAttr('openQuickAddTestRunCaseModal', doc.id)}" title="Quickly add test cases without editing document"><i class="fa-solid fa-plus" style="font-size:11px;"></i> Add Test Case</button>`
        : '';
    if (targets.length === 0) {
        html += `<div class="space-y-4">${quickAddBtn ? `<div class="flex justify-end mb-3">${quickAddBtn}</div>` : ''}<div class="text-center text-sm py-4" style="color:var(--tx-d);">No test cases selected.</div></div>`;
    } else {
        const stepBtnDefs = [
            ['pass', 'bg-emerald-500 text-white', 'fa-check', 'Pass', true],
            ['fail', 'bg-rose-500 text-white', 'fa-xmark', 'Fail', true],
            ['blocked', 'bg-amber-500 text-white', 'fa-ban', 'Block', false]
        ];
        const existingCases = typeof document !== 'undefined' && typeof document.getElementById === 'function' ? document.getElementById('testrun-cases') : null;
        const isSameRun = existingCases && (typeof existingCases.getAttribute === 'function' ? existingCases.getAttribute('data-run-id') : null) === doc.id;
        const openMap = (typeof state !== 'undefined' && state._testRunOpen?.[doc.id]) ? { ...state._testRunOpen[doc.id] } : {};
        if (isSameRun) {
            Array.from(existingCases.children || []).forEach(n => {
                const tcId = n.tagName === 'DETAILS' && typeof n.getAttribute === 'function' ? n.getAttribute('data-tc-id') : null;
                if (tcId) openMap[tcId] = Boolean(n.open);
            });
        }
        const hasPrior = isSameRun || (typeof state !== 'undefined' && Boolean(state._testRunOpen?.[doc.id]));
        const allCollapsed = hasPrior && targets.length > 0 && targets.every(tc => openMap[tc.id] === false);
        const sortOptions = [
            { value: 'added', label: 'Order Added' },
            { value: 'name-asc', label: 'Name (A-Z)' },
            { value: 'name-desc', label: 'Name (Z-A)' },
            { value: 'time', label: 'Date Created' }
        ];
        const selectFn = typeof renderSelect === 'function' ? renderSelect : (typeof window !== 'undefined' ? window.renderSelect : null);
        const sortSelectHtml = typeof selectFn === 'function'
            ? selectFn('testrun-sort-select', sortOptions, currentSort, '!pl-7 text-xs !w-auto min-w-[145px] py-1.5', `setTestRunSort('${doc.id}', this.value)`, 'Sort test cases in run')
            : `<select id="testrun-sort-select" class="form-input text-xs py-1 px-2 rounded-lg" data-onchange="setTestRunSort(${escHtml(JSON.stringify(doc.id))}, this.value)">${sortOptions.map(o => `<option value="${o.value}"${currentSort === o.value ? ' selected' : ''}>${o.label}</option>`).join('')}</select>`;
        html += `<div class="flex items-center justify-between mb-3 gap-2 flex-wrap">
<div class="flex items-center gap-2">
<div class="relative flex items-center" title="Sort test cases in run">
<i class="fa-solid fa-arrow-down-short-wide absolute left-2.5 z-10 pointer-events-none text-[11px]" style="color:var(--tx-m);" aria-hidden="true"></i>
${sortSelectHtml}
</div>
${!state.sharedView && driftedCount > 0 ? `<button type="button" id="btn-sync-all-tc" class="btn-s text-xs flex items-center gap-1.5 text-amber-500 hover:text-amber-400" data-onclick="${actionAttr('syncAllTestRunCaseSnapshots', doc.id)}" title="Sync all changed test case steps with latest definitions"><i class="fa-solid fa-arrows-rotate" style="font-size:11px;"></i> Sync All (${driftedCount})</button>` : ''}
</div>
<div class="flex items-center gap-2 ml-auto">
${quickAddBtn}
<button type="button" id="testrun-toggle-all" class="btn-s text-xs flex items-center gap-1.5" data-onclick="toggleAllTestRunCases()">
<i id="testrun-toggle-all-icon" class="fa-solid ${allCollapsed ? 'fa-chevron-down' : 'fa-chevron-up'}" style="font-size:11px;" aria-hidden="true"></i>
<span id="testrun-toggle-all-label">${allCollapsed ? 'Expand all' : 'Collapse all'}</span>
</button>
</div>
</div>
<div class="space-y-4" id="testrun-cases" data-run-id="${escHtml(doc.id)}">`;
        const outcomeColors = { pass: '#10b981', fail: '#ef4444', blocked: '#f59e0b', untested: 'var(--tx-d)' };
        const outcomeBgs = { pass: 'rgba(16,185,129,0.12)', fail: 'rgba(239,68,68,0.12)', blocked: 'rgba(245,158,11,0.12)', untested: 'rgba(122,139,168,0.1)' };
        const statusLabels = { pass: '<i class="fa-solid fa-check mr-1"></i>Pass', fail: '<i class="fa-solid fa-xmark mr-1"></i>Fail', blocked: '<i class="fa-solid fa-ban mr-1"></i>Blocked', untested: 'Untested' };
        targets.forEach(tc => {
        const steps = stepsOf(tc);
        const drift = driftOf(tc);
        const drifted = drift.anyDrifted;
        const rawMeta = doc.runData?.metaSnapshot?.[tc.id] ?? _liveCaseMeta(tc);
        const tcPrecond = String(rawMeta?.precond || '').trim();
        const tcTestData = String(rawMeta?.data || '').trim();
        const tcNote = results[tc.id]?.note || '';
        const caseOutcome = _runCaseOutcome(steps, results[tc.id]);
        const isOpen = hasPrior && openMap[tc.id] !== undefined ? openMap[tc.id] : true;
        html += `<details ${isOpen ? 'open ' : ''}class="rounded-xl overflow-hidden" style="border:1px solid var(--brd);" data-tc-id="${escHtml(tc.id)}" id="testrun-tc-${escHtml(tc.id)}">
<summary class="px-4 py-3" style="background:var(--bg2);border-bottom:1px solid var(--brd);">
<div class="flex items-center gap-3">
<span class="w-2 h-2 rounded-full shrink-0" style="background:var(--c-tc);"></span>
<span class="font-medium text-sm" style="color:var(--tx);">${escHtml(tc.title)}</span>
${drifted ? `<span class="text-[10px] font-semibold px-2 py-0.5 rounded-full shrink-0 flex items-center gap-1.5" style="background:rgba(245,158,11,0.12);color:#f59e0b;" title="This test case was edited after this run was recorded. Results reflect the snapshot at run time."><i class="fa-solid fa-triangle-exclamation" style="font-size:8px;"></i> TC changed</span>` : ''}
<span class="text-[10px] font-semibold px-2 py-0.5 rounded-full shrink-0 ml-auto" style="background:${outcomeBgs[caseOutcome]};color:${outcomeColors[caseOutcome]};">${t(caseOutcome)}</span>
${state.sharedView ? '' : `<button class="btn-s text-xs" data-onclick="${actionAttr('viewDoc', tc.id)}" title="View Test Case"><i class="fa-solid fa-arrow-up-right-from-square"></i></button>`}
</div>
</summary>
<div class="bg-transparent p-4">
${drifted ? `<div class="mb-3 p-3 rounded-lg flex items-center justify-between gap-3 text-xs" style="background:rgba(245,158,11,0.08);border:1px solid rgba(245,158,11,0.25);color:var(--tx);">
<div class="flex items-center gap-2">
<i class="fa-solid fa-triangle-exclamation text-amber-500 shrink-0"></i>
<span>${drift.stepsDrifted ? 'Step definitions changed outside this run. Recorded results reflect the snapshot at run time.' : 'Pre-conditions or test data changed outside this run. Syncing updates them without resetting results.'}</span>
</div>
${!state.sharedView ? `<button type="button" class="btn-s text-xs shrink-0 flex items-center gap-1 font-semibold text-amber-500 hover:text-amber-400" data-onclick="${actionAttr('syncTestRunCaseSnapshot', doc.id, tc.id)}"><i class="fa-solid fa-arrows-rotate" style="font-size:10px;"></i> Sync latest</button>` : ''}
</div>` : ''}
${(tcPrecond || tcTestData) ? `<div class="testrun-tc-meta mb-3 p-3 rounded-lg space-y-2.5" style="background:var(--bg2);border:1px solid var(--brd);">
${tcPrecond ? `<div><p class="text-[10px] font-semibold uppercase tracking-wider mb-1" style="color:var(--tx-m);">${t('tcPrecond')}</p><div class="text-xs leading-relaxed" style="color:var(--tx);white-space:pre-wrap;word-break:break-word;">${escHtml(tcPrecond)}</div></div>` : ''}
${tcTestData ? `<div><div class="flex items-center justify-between gap-2 mb-1"><p class="text-[10px] font-semibold uppercase tracking-wider" style="color:var(--tx-m);">${t('tcData')}</p><button type="button" class="btn-s px-2 py-0.5 text-[10px]" aria-label="Copy ${t('tcData')}" title="Copy ${t('tcData')}" data-copy-value="${escHtml(tcTestData)}" data-onclick="_copyProp(this)"><i class="fa-regular fa-copy" aria-hidden="true"></i></button></div><pre class="text-xs font-mono leading-relaxed p-2 rounded overflow-x-auto custom-scrollbar m-0" style="background:var(--bg);border:1px solid var(--brd);color:var(--tx);white-space:pre-wrap;word-break:break-word;">${escHtml(tcTestData)}</pre></div>` : ''}
</div>` : ''}
${steps.length === 0 ? `<div class="text-xs" style="color:var(--tx-m);">No steps defined.</div>` :
steps.map((step, idx) => {
const status = results[tc.id]?.[idx] || 'untested';
// B1: a bug already reported from this exact step, if any
const linkedBug = documents.find(b => b.category === 'bug' && b.status !== 'deleted' && b.bugData?.foundInRun === doc.id && b.bugData?.foundInTc === tc.id && b.bugData?.foundInStep === idx);
return `<div class="py-4 ${idx !== steps.length - 1 ? 'border-b' : ''}" style="border-color:var(--brd);">
<div class="flex items-center gap-2 mb-2">
<span class="text-[10px] font-bold px-2 py-0.5 rounded bg-white/5" style="color:var(--tx-m);">Step ${idx + 1}</span>
</div>
<div class="flex flex-col md:flex-row gap-4">
<div class="flex-1 space-y-2">
<div class="text-sm leading-relaxed" style="color:var(--tx);">${escHtml(step.action).replace(/\n/g, '<br>')}</div>
${step.expected ? `<div class="text-[13px] leading-relaxed" style="color:var(--tx-m);"><span class="font-semibold opacity-60 uppercase text-[10px] tracking-wider mr-1">Expected:</span> ${escHtml(step.expected).replace(/\n/g, '<br>')}</div>` : ''}
</div>
<div class="shrink-0 flex flex-col items-end gap-1.5">
${state.sharedView ? `<span class="px-3 py-1.5 text-[11px] font-medium rounded-lg" style="background:${status !== 'untested' ? outcomeColors[status] + '22' : 'var(--bg2)'}; color:${outcomeColors[status]}; border:1px solid ${status !== 'untested' ? outcomeColors[status] + '55' : 'var(--brd)'};">
${statusLabels[status]}
</span>` : `<div class="flex rounded-lg overflow-hidden border" style="border-color:var(--brd); background:var(--bg2); box-shadow: 0 1px 2px rgba(0,0,0,0.1);">
${stepBtnDefs.map(([k, c, i, l, r]) => `<button class="px-3 py-1.5 text-[11px] font-medium transition-colors ${status === k ? c : 'hover:bg-white/5'}" style="${status !== k ? 'color:var(--tx-m);' : ''}${r ? ' border-right:1px solid var(--brd);' : ''}" data-onclick="updateTestRunStep('${doc.id}', '${tc.id}', ${idx}, '${k}')" title="${t(k)}"><i class="fa-solid ${i} mr-1.5"></i>${l}</button>`).join('')}
</div>`}
${!state.sharedView && status === 'fail' ? (linkedBug
? `<button class="text-[10px] font-semibold px-2 py-0.5 rounded-full" style="background:rgba(239,68,68,0.12);color:#f87171;" data-onclick="viewDoc('${linkedBug.id}')" title="View linked bug"><i class="fa-solid fa-bug mr-1" style="font-size:9px;"></i>${bugRef(linkedBug)}</button>`
: `<button class="text-[10px] font-semibold px-2 py-1 rounded" style="background:rgba(239,68,68,0.1);color:#f87171;border:1px solid rgba(239,68,68,0.2);" data-onclick="reportBugFromStep('${doc.id}','${tc.id}',${idx})"><i class="fa-solid fa-bug mr-1" style="font-size:9px;"></i>Report bug</button>`
) : ''}
</div>
</div>
</div>`;
}).join('')}

${state.sharedView && !tcNote ? '' : `<div class="mt-4 pt-4 border-t" style="border-color:var(--brd);">
<p class="text-xs font-semibold uppercase tracking-wider mb-2" style="color:var(--tx-m);">Execution Note</p>
${state.sharedView ? `<p class="text-sm" style="color:var(--tx);">${escHtml(tcNote)}</p>` : `<textarea id="tr-note-${tc.id}" class="form-input w-full text-sm bg-black/20" style="height:60px;" placeholder="Add any notes about this test case execution…" data-onchange="updateTestRunNote('${doc.id}', '${tc.id}', this.value)">${escHtml(tcNote)}</textarea>`}
</div>`}
</div>
</details>`;
        });
        html += `</div>`;
    }
    return html;
        })()}
        ` : doc.category === 'testplan' ? `
        ${(() => {
    const linkedTCs = (doc.tcPlanData?.linkedTCs || []).map(id => documents.find(d => d.id === id && d.status !== 'deleted')).filter(Boolean);
    const linkedRuns = (doc.tcPlanData?.linkedRuns || []).map(id => documents.find(d => d.id === id && d.status !== 'deleted')).filter(Boolean);

    const coveredTCIds = new Set();
    linkedRuns.forEach(run => (run.runData?.targetIds || []).forEach(id => coveredTCIds.add(id)));

    let totalSteps = 0, passSteps = 0;
    linkedRuns.forEach(run => {
        const results = run.runData?.results || {};
        linkedTCs.forEach(tc => {
        const steps = _liveCaseSteps(tc);
        totalSteps += steps.length;
        steps.forEach((_, i) => { if (results[tc.id]?.[i] === 'pass') passSteps++; });
        });
    });
    const passPct = totalSteps > 0 ? Math.round(passSteps / totalSteps * 100) : null;
    const coveredCount = linkedTCs.filter(tc => coveredTCIds.has(tc.id)).length;
    const coveragePct = linkedTCs.length > 0 ? Math.round(coveredCount / linkedTCs.length * 100) : null;

    return `
    <div class="mb-6 p-5 rounded-xl" style="background:var(--bg2);border:1px solid var(--brd);">
        <div class="flex items-center gap-3 mb-4">
        <div class="w-10 h-10 rounded-xl flex items-center justify-center shrink-0" style="background:rgba(245,158,11,0.12);">
        <i class="fa-solid fa-clipboard-list" style="color:var(--c-tp);"></i>
        </div>
        <div class="flex-1">
        <div class="text-sm font-semibold" style="color:var(--tx);">Test Coverage</div>
        <div class="text-xs mt-0.5" style="color:var(--tx-d);">${linkedTCs.length} test cases · ${linkedRuns.length} runs linked</div>
        </div>
        </div>
        <div class="grid grid-cols-3 gap-3 mb-4">
        <div class="p-3 rounded-lg text-center" style="background:var(--card);border:1px solid var(--brd);">
        <div class="text-[11px] uppercase tracking-wider mb-1" style="color:var(--tx-m);">Test Cases</div>
        <div class="text-2xl font-bold" style="color:var(--c-tp);">${linkedTCs.length}</div>
        </div>
        <div class="p-3 rounded-lg text-center" style="background:var(--card);border:1px solid var(--brd);">
        <div class="text-[11px] uppercase tracking-wider mb-1" style="color:var(--tx-m);">Coverage</div>
        <div class="text-2xl font-bold" style="color:${coveragePct === null ? 'var(--tx-d)' : coveragePct === 100 ? '#10b981' : coveragePct >= 70 ? '#f59e0b' : '#ef4444'};">${coveragePct !== null ? coveragePct + '%' : '—'}</div>
        </div>
        <div class="p-3 rounded-lg text-center" style="background:var(--card);border:1px solid var(--brd);">
        <div class="text-[11px] uppercase tracking-wider mb-1" style="color:var(--tx-m);">Pass Rate</div>
        <div class="text-2xl font-bold" style="color:${passPct === null ? 'var(--tx-d)' : passPct >= 80 ? '#10b981' : passPct >= 50 ? '#f59e0b' : '#ef4444'};">${passPct !== null ? passPct + '%' : '—'}</div>
        </div>
        </div>
        ${linkedTCs.length > 0 ? `
        <div class="mb-1">
        <div class="flex items-center justify-between mb-1.5">
        <span class="text-[11px] uppercase tracking-wider font-medium" style="color:var(--tx-d);">Coverage Progress</span>
        <span class="text-[11px]" style="color:var(--tx-m);">${coveredCount} / ${linkedTCs.length} in a run</span>
        </div>
        <div class="w-full h-1.5 rounded-full overflow-hidden" style="background:var(--card);border:1px solid var(--brd);">
        <div style="width:${coveragePct || 0}%;height:100%;background:linear-gradient(90deg,#10b981,#34d399);transition:width .4s ease;border-radius:9999px;"></div>
        </div>
        </div>` : ''}
    </div>
    ${linkedTCs.length ? `
    <div class="mb-4">
        <p class="text-[11px] font-medium tracking-wide uppercase mb-2" style="color:var(--tx-d);">Test Cases (${linkedTCs.length})</p>
        <div class="space-y-2">
        ${linkedTCs.map(tc => {
        const runs = linkedRuns.filter(r => (r.runData?.targetIds || []).includes(tc.id));
        const latest = runs.length <= 1 ? runs[0] : runs.slice().sort((a, b) => (new Date(b.updatedAt || 0).getTime() || 0) - (new Date(a.updatedAt || 0).getTime() || 0))[0];
        const out = latest && typeof _traceRunOutcome === 'function' ? _traceRunOutcome(latest, tc.id) : 'missing';
        const badge = out === 'pass' ? { l: 'Passed', c: '#10b981', b: '#10b98120' }
        : (out === 'fail' || out === 'blocked') ? { l: 'Needs attention', c: '#ef4444', b: '#ef444420' }
        : { l: 'Incomplete', c: 'var(--tx-d)', b: 'rgba(122,139,168,0.1)' };
        return `<div class="flex items-center gap-3 p-3 rounded-lg border ui-hover-card" style="background:var(--bg);border-color:var(--brd);transition:background .15s;${state.sharedView ? '' : 'cursor:pointer;'}" ${state.sharedView ? '' : `data-onclick="viewDoc('${tc.id}')"`}>
        <i class="fa-solid fa-flask-vial text-xs shrink-0" style="color:var(--c-tc);"></i>
        <span class="text-sm font-medium flex-1" style="color:var(--tx);">${escHtml(tc.title)}</span>
        <span class="text-[10px] px-2 py-0.5 rounded-full font-semibold" style="background:${badge.b}; color:${badge.c};">${badge.l}</span>
        </div>`;
        }).join('')}
        </div>
    </div>` : ''}
    ${linkedRuns.length ? `
    <div class="mb-4">
        <p class="text-[11px] font-medium tracking-wide uppercase mb-2" style="color:var(--tx-d);">Test Runs (${linkedRuns.length})</p>
        <div class="space-y-2">
        ${linkedRuns.map(run => {
        const results = run.runData?.results || {};
        let rTotal = 0, rPass = 0;
        linkedTCs.forEach(tc => {
        const steps = _liveCaseSteps(tc);
        rTotal += steps.length;
        steps.forEach((_, i) => { if (results[tc.id]?.[i] === 'pass') rPass++; });
        });
        const pct = rTotal ? Math.round(rPass / rTotal * 100) : null;
        return `<div class="flex items-center gap-3 p-3 rounded-lg border ui-hover-card" style="background:var(--bg);border-color:var(--brd);transition:background .15s;${state.sharedView ? '' : 'cursor:pointer;'}" ${state.sharedView ? '' : `data-onclick="viewDoc('${run.id}')"`}>
        <i class="fa-solid fa-play-circle text-sm shrink-0" style="color:var(--c-testrun);"></i>
        <span class="text-sm font-medium flex-1" style="color:var(--tx);">${escHtml(run.title)}</span>
        <span class="text-xs font-mono font-semibold" style="color:${pct === null ? 'var(--tx-d)' : pct >= 80 ? '#10b981' : pct >= 50 ? '#f59e0b' : '#ef4444'};">${pct !== null ? pct + '%' : '—'}</span>
        </div>`;
        }).join('')}
        </div>
    </div>` : ''}
    `;
        })()}
        ${doc.content && doc.content.trim() ? `
        <div class="mt-6">
    <p class="text-[11px] font-medium tracking-wide uppercase mb-3" style="color:var(--tx-d);">Notes</p>
    <div id="viewer-container" class="p-6 rounded-xl toastui-editor-dark" style="background:var(--card);border:1px solid var(--brd);min-height:100px;"></div>
        </div>` : ''}
        ` : doc.category === 'release' ? `
        ${(() => {
    const readiness = evaluateReleaseReadiness(doc, documents); const linkedRuns = readiness.linkedRuns;
    const linkedBugs = readiness.linkedBugs;
    const linkedEnvs = readiness.linkedEnvs;

    const sevColor = s => s === 'Critical' ? '#ef4444' : s === 'Major' ? '#f97316' : s === 'Minor' ? '#f59e0b' : '#7a8ba8';

    const statusStyle = s => ({
        released: { bg: '#10b98122', color: '#10b981', border: '#10b98155', label: '🚀 Released' },
        'in-progress': { bg: '#6366f122', color: '#6366f1', border: '#6366f155', label: '🔨 In Progress' },
        cancelled: { bg: '#ef444422', color: '#ef4444', border: '#ef444455', label: '❌ Cancelled' },
        planning: { bg: 'rgba(122,139,168,0.12)', color: 'var(--tx-m)', border: 'var(--brd)', label: '📋 Planning' }
    }[s] || { bg: 'rgba(122,139,168,0.12)', color: 'var(--tx-m)', border: 'var(--brd)', label: '📋 Planning' });

    const st = statusStyle(doc.releaseData?.status);

    const cockpitGate = ({
        go: { label: 'GO', color: '#10b981', bg: 'rgba(16,185,129,0.12)', border: 'rgba(16,185,129,0.4)', icon: 'fa-circle-check', detail: 'All required release evidence passes policy.' },
        'go-with-risk': { label: 'GO WITH RISK', color: '#f59e0b', bg: 'rgba(245,158,11,0.12)', border: 'rgba(245,158,11,0.4)', icon: 'fa-triangle-exclamation', detail: 'A documented exception overrides automatic blockers.' },
        'no-go': { label: 'NO-GO', color: '#ef4444', bg: 'rgba(239,68,68,0.12)', border: 'rgba(239,68,68,0.4)', icon: 'fa-circle-xmark', detail: readiness.manualDecision === 'no-go' ? 'Release is manually held with a documented reason.' : `${readiness.blockers.length} release condition${readiness.blockers.length === 1 ? '' : 's'} need attention.` },
        insufficient: { label: 'INSUFFICIENT EVIDENCE', color: 'var(--tx-d)', bg: 'rgba(122,139,168,0.12)', border: 'var(--brd)', icon: 'fa-circle-question', detail: 'Link and execute test evidence before making a release decision.' }
    })[readiness.outcome];
    const checkCopy = check => ({
        evidence: ['Test evidence', `${check.value} linked test run${check.value === 1 ? '' : 's'}`],
        'pass-rate': ['Pass rate threshold', check.value == null ? `No measurable result &middot; target ${check.threshold}%` : `${check.value}% &middot; target ${check.threshold}%`],
        execution: ['Execution completeness', `${check.value}/${check.total} steps executed`],
        defects: ['Defect policy', `${check.critical} Critical &middot; ${check.major} Major open${check.deferred ? ` &middot; ${check.deferred} deferred (accepted risk)` : ''}`],
        environments: ['Environment health', readiness.policy.requireHealthyEnvironments ? `${check.unhealthy} unhealthy of ${check.value}` : 'Not required by policy']
    })[check.id];
    const decisionLog = Array.isArray(doc.releaseData?.decisionLog) ? doc.releaseData.decisionLog : [];

    return `
    <div class="mb-6 p-5 rounded-xl" style="background:var(--bg2);border:1px solid var(--brd);">
        <div class="flex items-center justify-between mb-4">
        <div class="flex items-center gap-3">
        <div class="w-10 h-10 rounded-xl flex items-center justify-center shrink-0" style="background:rgba(168,85,247,0.12);">
        <i class="fa-solid fa-rocket" style="color:var(--c-rel);"></i>
        </div>
        <div>
        <div class="font-mono font-bold text-xl" style="color:var(--c-rel);">${escHtml(doc.releaseData?.version || 'v?.?.?')}</div>
        ${doc.releaseData?.releaseDate ? `<div class="text-xs mt-0.5" style="color:var(--tx-d);">Release Date: ${escHtml(doc.releaseData.releaseDate)}</div>` : ''}
        </div>
        </div>
        <span class="px-3 py-1 rounded-full text-[11px] font-bold tracking-wide uppercase" style="background:${st.bg}; color:${st.color}; border:1px solid ${st.border};">${st.label}</span>
        </div>
        <div class="release-cockpit-outcome mb-4" style="background:${cockpitGate.bg};border-color:${cockpitGate.border};">
        <i class="fa-solid ${cockpitGate.icon}" style="color:${cockpitGate.color};"></i>
        <div class="flex-1 min-w-0">
        <strong style="color:${cockpitGate.color};">${cockpitGate.label}</strong>
        <span>${cockpitGate.detail}</span>
        </div>
        </div>
        ${readiness.decisionReason ? `<div class="release-decision-reason"><i class="fa-solid fa-quote-left"></i><span>${escHtml(readiness.decisionReason)}</span></div>` : ''}
        <div class="release-checklist mb-4">
        ${readiness.checks.map(check => {
        const copy = checkCopy(check);
        const icon = check.status === 'pass' ? 'fa-circle-check' : check.status === 'fail' ? 'fa-circle-xmark' : 'fa-circle-question';
        const sourceId = check.docIds?.[0];
        return `<div class="release-check is-${check.status}">
        <i class="fa-solid ${icon}"></i>
        <span class="min-w-0 flex-1"><b>${copy[0]}</b><small>${copy[1]}</small></span>
        ${sourceId && !state.sharedView ? `<button data-onclick="viewDoc('${sourceId}')" title="Open source evidence"><i class="fa-solid fa-arrow-up-right-from-square"></i>${check.docIds.length > 1 ? `<em>+${check.docIds.length - 1}</em>` : ''}</button>` : ''}
        </div>`;
        }).join('')}
        </div>
        ${decisionLog.length ? `<div class="release-decision-log">
        <p>Decision history</p>
        ${decisionLog.slice(0, 3).map(entry => `<div>
        <span>${entry.decision === 'go-with-risk' ? 'GO WITH RISK' : entry.decision === 'no-go' ? 'NO-GO' : 'AUTOMATIC'}</span>
        <small>${fmtDate(entry.ts)} &middot; ${escHtml(entry.reason || '')}</small>
        </div>`).join('')}
        </div>` : ''}
    </div>
    ${renderReleaseQualityScorecard(doc)}

    ${linkedRuns.length ? `
    <div class="mb-4">
        <p class="text-[11px] font-medium tracking-wide uppercase mb-2" style="color:var(--tx-d);">Test Runs (${linkedRuns.length})</p>
        <div class="space-y-2">
        ${linkedRuns.map(run => {
        const results = run.runData?.results || {};
        let rTotal = 0, rPass = 0;
        (run.runData?.targetIds || []).forEach(tcId => {
        const tc = documents.find(d => d.id === tcId);
        if (!tc) return;
        const steps = _liveCaseSteps(tc);
        rTotal += steps.length;
        steps.forEach((_, i) => { if (results[tcId]?.[i] === 'pass') rPass++; });
        });
        const pct = rTotal ? Math.round(rPass / rTotal * 100) : null;
        return `<div class="flex items-center gap-3 p-3 rounded-lg border ui-hover-card" style="background:var(--bg);border-color:var(--brd);transition:background .15s;${state.sharedView ? '' : 'cursor:pointer;'}" ${state.sharedView ? '' : `data-onclick="viewDoc('${run.id}')"`}>
        <i class="fa-solid fa-play-circle text-sm shrink-0" style="color:var(--c-testrun);"></i>
        <span class="text-sm font-medium flex-1" style="color:var(--tx);">${escHtml(run.title)}</span>
        <span class="text-xs font-mono font-semibold" style="color:${pct === null ? 'var(--tx-d)' : pct >= 80 ? '#10b981' : pct >= 50 ? '#f59e0b' : '#ef4444'};">${pct !== null ? pct + '%' : '—'}</span>
        </div>`;
        }).join('')}
        </div>
    </div>` : ''}
    ${linkedBugs.length ? `
    <div class="mb-4">
        <p class="text-[11px] font-medium tracking-wide uppercase mb-2" style="color:var(--tx-d);">Bug Reports (${linkedBugs.length})</p>
        <div class="space-y-2">
        ${linkedBugs.map(bug => `
        <div class="flex items-center gap-3 p-3 rounded-lg border ui-hover-card" style="background:var(--bg);border-color:var(--brd);transition:background .15s;${state.sharedView ? '' : 'cursor:pointer;'}" ${state.sharedView ? '' : `data-onclick="viewDoc('${bug.id}')"`}>
        <i class="fa-solid fa-bug text-sm shrink-0" style="color:var(--c-bug);"></i>
        <span class="text-sm font-medium flex-1" style="color:var(--tx);">${escHtml(bug.title)}</span>
        ${bug.bugData?.severity ? `<span class="text-[10px] font-bold px-2 py-0.5 rounded-full" style="background:${sevColor(bug.bugData.severity)}22; color:${sevColor(bug.bugData.severity)};">${escHtml(bug.bugData.severity)}</span>` : ''}
        </div>`).join('')}
        </div>
    </div>` : ''}
    ${linkedEnvs.length ? `
    <div class="mb-4">
        <p class="text-[11px] font-medium tracking-wide uppercase mb-2" style="color:var(--tx-d);">Environments (${linkedEnvs.length})</p>
        <div class="flex flex-wrap gap-2">
        ${linkedEnvs.map(env => `
        <div class="flex items-center gap-2 py-1.5 px-3 rounded-lg border ui-hover-card" style="background:var(--bg);border-color:var(--brd);transition:background .15s;${state.sharedView ? '' : 'cursor:pointer;'}" ${state.sharedView ? '' : `data-onclick="viewDoc('${env.id}')"`}>
        <i class="fa-solid fa-network-wired text-xs" style="color:var(--c-env);"></i>
        <span class="text-xs font-medium" style="color:var(--tx);">${escHtml(env.title)}</span>
        ${env.envData?.status ? `<span class="w-1.5 h-1.5 rounded-full shrink-0 ml-1" style="background:${env.envData.status === 'healthy' ? '#10b981' : env.envData.status === 'down' ? '#ef4444' : '#f59e0b'};"></span>` : ''}
        </div>`).join('')}
        </div>
    </div>` : ''}

    `;
        })()}
        ${doc.content && doc.content.trim() ? `
        <div class="mt-6">
    <p class="text-[11px] font-medium tracking-wide uppercase mb-3" style="color:var(--tx-d);">Release Notes</p>
    <div id="viewer-container" class="p-6 rounded-xl toastui-editor-dark" style="background:var(--card);border:1px solid var(--brd);min-height:100px;"></div>
        </div>` : ''}
        ` : (doc.category === 'api' || doc.category === 'apitest' || (doc.category === 'testcases' && typeof _hasStructuredTc === 'function' && _hasStructuredTc(doc)) || (doc.category === 'bug' && typeof _hasStructuredBug === 'function' && _hasStructuredBug(doc)) || doc.category === 'task' || doc.category === 'environment' || !doc.content || doc.content.trim() === '' || (doc.category === 'credential' && doc.content.trim() === (TEMPLATES['credential'] || '').trim())) ? '' : `
        <!-- Content -->
        <div id="viewer-container" class="p-6 rounded-xl toastui-editor-dark" style="background:var(--card);border:1px solid var(--brd);min-height:200px;">
        </div>
        `}
`;
}
