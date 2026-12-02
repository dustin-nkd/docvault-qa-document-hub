// ========================
// UTILS
// ========================
function uid() { return 'doc_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6); }

// Delays calling fn until `wait` ms after the last call — used to avoid
// re-filtering/re-rendering the full document list on every single keystroke
// in search inputs (Sprint 21).
function debounce(fn, wait) {
    let timer;
    return function(...args) {
        clearTimeout(timer);
        timer = setTimeout(() => fn.apply(this, args), wait);
    };
}

// Toast UI is the largest runtime dependency. Keep it out of the dashboard
// critical path and load it once, only when an editor or markdown viewer opens.
const TOAST_UI_ASSETS = Object.freeze({
    styles: [
        'vendor/toastui/toastui-editor.min.css',
        'vendor/toastui/toastui-editor-dark.min.css'
    ],
    script: 'vendor/toastui/toastui-editor-all.min.js'
});
let _toastUiLoadPromise = null;

function _loadRuntimeAsset(type, url) {
    const existing = document.querySelector(`[data-runtime-asset="${url}"]`);
    if (existing?.dataset.loaded === 'true') return Promise.resolve();

    return new Promise((resolve, reject) => {
        const asset = existing || document.createElement(type === 'style' ? 'link' : 'script');
        const onLoad = () => {
            asset.dataset.loaded = 'true';
            resolve();
        };
        const onError = () => {
            asset.remove();
            reject(new Error(`Unable to load runtime asset: ${url}`));
        };
        asset.addEventListener('load', onLoad, { once: true });
        asset.addEventListener('error', onError, { once: true });
        if (existing) return;

        asset.dataset.runtimeAsset = url;
        if (type === 'style') {
            asset.rel = 'stylesheet';
            asset.href = url;
        } else {
            asset.src = url;
            asset.async = true;
        }
        document.head.appendChild(asset);
    });
}

function getEditorMarkdown() {
    if (window.tuiEditor) return window.tuiEditor.getMarkdown();
    return document.getElementById('ed-content-hidden')?.value || '';
}

function setEditorMarkdown(value) {
    if (window.tuiEditor) {
        window.tuiEditor.setMarkdown(value);
        return;
    }
    const hidden = document.getElementById('ed-content-hidden');
    if (hidden) hidden.value = value;
}

function ensureToastUI() {
    if (window.toastui?.Editor) return Promise.resolve(window.toastui);
    if (!_toastUiLoadPromise) {
        _toastUiLoadPromise = Promise.all([
            ...TOAST_UI_ASSETS.styles.map(url => _loadRuntimeAsset('style', url)),
            _loadRuntimeAsset('script', TOAST_UI_ASSETS.script)
        ]).then(() => {
            if (!window.toastui?.Editor) throw new Error('Toast UI loaded without its Editor API');
            return window.toastui;
        }).catch(error => {
            _toastUiLoadPromise = null;
            throw error;
        });
    }
    return _toastUiLoadPromise;
}

// Reuse normalized search text across document-list and global-search queries.
// Entries invalidate automatically when searchable fields change, including
// tags mutated in place by the editor/batch actions.
const SEARCH_INDEX_CACHE = new WeakMap();
function getSearchIndexEntry(doc) {
    const title = String(doc?.title || '');
    const content = String(doc?.content || '');
    const tags = Array.isArray(doc?.tags) ? doc.tags : [];
    const tagsKey = tags.join('\u0000');
    const cached = doc && SEARCH_INDEX_CACHE.get(doc);
    if (cached && cached.sourceTitle === title && cached.sourceContent === content && cached.tagsKey === tagsKey) return cached;

    const entry = {
        sourceTitle: title,
        sourceContent: content,
        tagsKey,
        title: title.toLowerCase(),
        content: content.toLowerCase(),
        tags: tags.map(tag => String(tag).toLowerCase())
    };
    if (doc && typeof doc === 'object') SEARCH_INDEX_CACHE.set(doc, entry);
    return entry;
}

function matchesSearchQuery(doc, query) {
    const normalized = String(query || '').trim().toLowerCase();
    if (!normalized) return true;
    const entry = getSearchIndexEntry(doc);
    return entry.title.includes(normalized) || entry.content.includes(normalized) || entry.tags.some(tag => tag.includes(normalized));
}

function scoreSearchDocument(doc, words) {
    const entry = getSearchIndexEntry(doc);
    let score = 0;
    (words || []).forEach(word => {
        const normalized = String(word || '').toLowerCase();
        if (!normalized) return;
        if (entry.title === normalized) score += 5;
        else if (entry.title.startsWith(normalized)) score += 3;
        else if (entry.title.includes(normalized)) score += 2;
        if (entry.tags.some(tag => tag.includes(normalized))) score += 1.5;
        if (entry.content.includes(normalized)) score += 0.5;
    });
    return score;
}

// Credential rotation-age helper (Sprint 18, 18-2). Falls back to createdAt
// when no explicit rotatedAt is set — a credential never marked as rotated
// is aging since it was created. Informational only: a fixed 90-day
// threshold flags a reminder badge, it never locks or expires anything.
const CRED_ROTATE_THRESHOLD_DAYS = 90;
function credRotationInfo(doc) {
    const baseline = doc.rotatedAt ? new Date(doc.rotatedAt).getTime() : (doc.createdAt || Date.now());
    const ageDays = Math.max(0, Math.floor((Date.now() - baseline) / 86400000));
    return { ageDays, stale: ageDays > CRED_ROTATE_THRESHOLD_DAYS };
}

function fmtDate(ts) {
    const d = new Date(ts);
    // Guard against undefined/null/invalid timestamps, which would otherwise fall
    // through and print an ugly "Invalid Date" in the UI (US-406 / #9).
    if (!ts || isNaN(d.getTime())) return '—';
    const now = new Date();
    const diff = now - d;
    if (diff < 60000) return t('justNow');
    // Singular forms matter here: the old code printed "1 days ago".
    if (diff < 3600000) { const m = Math.floor(diff/60000); return t(m === 1 ? 'minAgo' : 'minsAgo', {m}); }
    if (diff < 86400000) { const h = Math.floor(diff/3600000); return t(h === 1 ? 'hourAgo' : 'hoursAgo', {h}); }
    if (diff < 604800000) { const d2 = Math.floor(diff/86400000); return t(d2 === 1 ? 'dayAgo' : 'daysAgo', {d: d2}); }
    return d.toLocaleDateString('en-US', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

function excerpt(text, len = 120) {
    if (!text) return '';
    const clean = text
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, '')
        .replace(/data:image\/[^;]+;base64,[A-Za-z0-9+/=\r\n]+/g, '')
        .replace(/https?:\/\/\S+/g, '')
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/[#*`>|_~\\]/g, '')
        .replace(/\n+/g, ' ')
        .trim();
    return clean.length > len ? clean.substring(0, len) + '...' : clean;
}

// Escapes HTML special chars INCLUDING quotes. escHtml() is used both for text
// content and for values interpolated into double-quoted HTML attributes
// (value="...", title="...", data-copy-value="..."), so quotes MUST be escaped —
// otherwise a value containing `"` can break out of the attribute and inject a
// handler (e.g. a credential password of `p"onfocus="alert(1)`). The old
// textContent→innerHTML trick did not escape quotes.
function escHtml(s) {
    if (s === null || s === undefined) return '';
    return String(s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// Builds delegated action attributes without mixing untrusted values into
// executable-looking strings. Arguments are JSON literals, then the complete
// action is HTML-escaped before it enters a data-* attribute.
function actionCode(name, ...args) {
    const functionName = String(name || '');
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(functionName)) {
        throw new Error('Invalid delegated action name: ' + functionName);
    }
    const serialized = args.map(value => value === undefined ? 'null' : JSON.stringify(value));
    return functionName + '(' + serialized.join(',') + ')';
}

function actionAttr(name, ...args) {
    return escHtml(actionCode(name, ...args));
}

function decodeActionArgument(serialized) {
    const value = String(serialized || '').trim();
    if (value.startsWith('"') && value.endsWith('"')) {
        try { return JSON.parse(value); } catch (e) { return value.slice(1, -1); }
    }
    if (value.startsWith("'") && value.endsWith("'")) {
        return value.slice(1, -1).replace(/\\(['"\\])/g, '$1');
    }
    return value;
}

function renderActionButton({ className = '', action, args = [], label = '', icon = '', title = '' }) {
    const titleAttr = title ? ' title="' + escHtml(title) + '"' : '';
    const content = icon
        ? '<i class="' + escHtml(icon) + '"></i><span>' + escHtml(label) + '</span>'
        : escHtml(label);
    return '<button type="button" class="' + escHtml(className) + '" data-onclick="' +
        actionAttr(action, ...args) + '"' + titleAttr + '>' + content + '</button>';
}

// Escapes a value for use inside a GitHub-flavored Markdown table cell: pipes
// would otherwise start a new column, and raw newlines would break the row.
function mdCell(v) {
    return String(v == null ? '' : v).replace(/\|/g, '\\|').replace(/\n/g, '<br>');
}

// Human-readable bug reference, e.g. BUG-007 (US-202). Empty for non-bugs or
// legacy bugs that have not been assigned a number yet.
function bugRef(doc) {
    return (doc && doc.category === 'bug' && typeof doc.bugNumber === 'number')
        ? 'BUG-' + String(doc.bugNumber).padStart(3, '0')
        : '';
}

// ---- CSV export helpers (US-301) ----
function _csvCell(v) {
    const s = String(v == null ? '' : v);
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function toCsv(rows) {
    return rows.map(r => r.map(_csvCell).join(',')).join('\r\n');
}
function downloadFile(filename, content, mime) {
    const blob = new Blob([content], { type: mime || 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    URL.revokeObjectURL(a.href);
}

// ========================
// CREDENTIAL HELPERS
// ========================
window.credAvatarColor = function(site) {
    const s = site || '';
    if (!s) return 'avatar-0';
    return `avatar-${s.charCodeAt(0) % 8}`;
};

window.guessDomain = function(site) {
    const s = (site || '').trim().toLowerCase();
    let domain;
    if (s.includes('.')) {
        try {
            const url = s.startsWith('http') ? s : `https://${s}`;
            domain = new URL(url).hostname;
        } catch(e) {
            domain = s;
        }
    } else {
        domain = s.replace(/\s+/g, '') + '.com';
    }
    // Strip any character not valid in a hostname. Prevents HTML-attribute
    // injection when the result is interpolated into an <img src="..."> URL
    // (a malicious credential title could otherwise break out and add onerror).
    return domain.replace(/[^a-z0-9.-]/g, '');
};

window.copyPassword = function(id, btn) {
    const doc = documents.find(d => d.id === id);
    if (!doc || !doc.password || (typeof Vault !== 'undefined' && Vault.isEncrypted(doc.password))) return;
    _copyText(doc.password, btn);
};

window.copyUsername = function(id, btn) {
    const doc = documents.find(d => d.id === id);
    if (!doc || !doc.username) return;
    _copyText(doc.username, btn);
};

window.togglePasswordVisibility = function(inputId, button) {
    const input = document.getElementById(inputId);
    if (!input) return;
    const revealing = input.type === 'password';
    input.type = revealing ? 'text' : 'password';
    // The control used to flip the field silently: the icon stayed an open eye
    // and the accessible name never changed, so neither a sighted nor a screen
    // reader user could tell whether the secret was currently showing.
    const control = button || document.querySelector(`[data-onclick*="togglePasswordVisibility('${inputId}'"]`);
    if (!control) return;
    const label = revealing ? 'Hide password' : 'Show password';
    control.setAttribute('aria-label', label);
    control.setAttribute('aria-pressed', String(revealing));
    control.title = label;
    const icon = control.querySelector('i');
    if (icon) icon.className = revealing ? 'fa-solid fa-eye-slash' : 'fa-solid fa-eye';
};

// ========================
// COPY CODE BLOCK
// ========================
window.copyCodeBlock = function(btn, b64) {
    try {
        const text = decodeURIComponent(escape(atob(b64)));
        _copyText(text, btn);
    } catch (e) {
        toast(t('copyFail'), 'error');
    }
};

// Safe base64 encode for Uint8Arrays — spread operator stack-overflows on large arrays
function uint8ToBase64(bytes) {
    let binary = '';
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary);
}

// One executable step for a test run. The structured request stays on the case;
// the run only knows how to mark an action and an expected result.
function buildApiTestSteps(data) {
    const d = data || {};
    const method = d.method || 'GET';
    const endpoint = d.endpoint || '/';
    const detail = [];
    const named = (rows) => (rows || []).filter(row => row && String(row.key || '').trim());
    const path = named(d.pathParams);
    const query = named(d.query);
    const headers = named(d.headers);
    if (path.length) detail.push('path ' + path.map(row => row.key + '=' + (row.value || '')).join(', '));
    if (query.length) detail.push('query ' + query.map(row => row.key + '=' + (row.value || '')).join(', '));
    if (headers.length) detail.push('headers ' + headers.map(row => row.key).join(', '));
    if (String(d.body || '').trim()) detail.push('the saved request body');
    const action = 'Send ' + method + ' ' + endpoint + (detail.length ? ' with ' + detail.join('; ') : '') + '.';
    const expected = [];
    if (d.expectedStatus) expected.push('Status ' + d.expectedStatus);
    if (String(d.expectedBody || '').trim()) expected.push('response body matches the expected sample');
    (d.checks || []).forEach(check => {
        const pathName = String(check && check.path || '').trim();
        if (!pathName) return;
        const value = String(check.expected || '').trim();
        expected.push(value ? pathName + ' = ' + value : pathName + ' is present');
    });
    return [{ action, expected: expected.join('. ') || 'Response matches this case.' }];
}

function _apiTestCell(value) {
    return String(value || '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function apiTestCaseMarkdown(title, data) {
    const d = data || {};
    const table = (heading, rows) => {
        const filled = (rows || []).filter(row => row && (String(row.key || '').trim() || String(row.value || '').trim()));
        if (!filled.length) return '';
        return '## ' + heading + '\n| Key | Value |\n|---|---|\n' + filled.map(row => '| ' + _apiTestCell(row.key) + ' | ' + _apiTestCell(row.value) + ' |').join('\n') + '\n';
    };
    const parts = [
        '# ' + (title || 'API Test'),
        '',
        '**Scenario:** ' + (d.scenario || 'positive') + ' | **Priority:** ' + (d.priority || 'P2'),
        d.module ? '**Module:** ' + d.module : '',
        '**Request:** `' + (d.method || 'GET') + ' ' + (d.endpoint || '/') + '`',
        '**Expected status:** `' + (d.expectedStatus || '') + '`',
        d.precond ? '\n## Pre-conditions\n' + d.precond + '\n' : '',
        table('Path parameters', d.pathParams),
        table('Query', d.query),
        table('Headers', d.headers),
        String(d.body || '').trim() ? '## Request body\n```json\n' + d.body + '\n```\n' : '',
        String(d.expectedBody || '').trim() ? '## Expected body\n```json\n' + d.expectedBody + '\n```\n' : '',
        table('Checks', (d.checks || []).map(check => ({ key: check.path, value: check.expected })))
    ];
    return parts.filter(part => part !== '').join('\n');
}

function canHardDeleteDocs() {
    const isCollab = typeof COLLAB_MODE !== 'undefined' && Boolean(COLLAB_MODE) && !(typeof GUEST_MODE !== 'undefined' && Boolean(GUEST_MODE));
    if (!isCollab) return true;
    const root = typeof window !== 'undefined' ? window : globalThis;
    if (typeof root._isOwner === 'boolean') return root._isOwner;
    if (root._collabCurrentUser?.role === 'owner') return true;
    if (root.CollabMembers && typeof root.CollabMembers.isOwner === 'function') return Boolean(root.CollabMembers.isOwner());
    if (root.CollabBootstrap && typeof root.CollabBootstrap.getCurrentMember === 'function') return root.CollabBootstrap.getCurrentMember()?.role === 'owner';
    return false;
}

function generateSecureShareId() {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
        const bytes = new Uint8Array(16);
        crypto.getRandomValues(bytes);
        return 'sh_' + Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    }
    return 'sh_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 12);
}

function _formatApiTestMetaData(apiTc) {
    if (!apiTc || typeof apiTc !== 'object') return '';
    const formatRows = (label, list) => {
        const rows = (Array.isArray(list) ? list : []).filter(r => r && String(r.key || '').trim());
        if (!rows.length) return '';
        return `${label}: ${rows.map(r => `${String(r.key).trim()}=${String(r.value || '').trim() || '—'}`).join(', ')}`;
    };
    const endpoint = String(apiTc.endpoint || '').trim();
    const pathLine = formatRows('Path', apiTc.pathParams);
    const queryLine = formatRows('Query', apiTc.query);
    const headerLine = formatRows('Headers', apiTc.headers);
    const body = String(apiTc.body || '').trim();
    const bodyLine = body ? `Body: ${body}` : '';
    const details = [pathLine, queryLine, headerLine, bodyLine].filter(Boolean);
    if (!endpoint && !details.length) return '';
    const method = String(apiTc.method || 'GET').trim().toUpperCase() || 'GET';
    return [`${method} ${endpoint || '/'}`, ...details].join('\n');
}

function _liveCaseMeta(tc) {
    if (!tc) return { precond: '', data: '' };
    if (tc.category === 'apitest') {
        return {
            precond: String(tc.apiTcData?.precond || '').trim(),
            data: _formatApiTestMetaData(tc.apiTcData)
        };
    }
    return {
        precond: String(tc.tcData?.precond || '').trim(),
        data: String(tc.tcData?.data || '').trim()
    };
}

function _normCaseSteps(steps) {
    return (Array.isArray(steps) ? steps : []).map(s => ({ action: s?.action || '', expected: s?.expected || '' }));
}

function _normCaseMeta(meta) {
    return { precond: String(meta?.precond || '').trim(), data: String(meta?.data || '').trim() };
}

function _caseDriftStatus(run, tc, liveSteps) {
    const snapSteps = run?.runData?.snapshot?.[tc?.id];
    const snapMeta = run?.runData?.metaSnapshot?.[tc?.id];
    const currentSteps = liveSteps !== undefined
        ? liveSteps
        : (tc?.category === 'apitest' ? tc.apiTcData?.steps : tc?.tcData?.steps);
    const stepsDrifted = !!snapSteps && JSON.stringify(_normCaseSteps(snapSteps)) !== JSON.stringify(_normCaseSteps(currentSteps));
    const metaDrifted = !!snapMeta && JSON.stringify(_normCaseMeta(snapMeta)) !== JSON.stringify(_normCaseMeta(_liveCaseMeta(tc)));
    return { stepsDrifted, metaDrifted, anyDrifted: stepsDrifted || metaDrifted };
}
