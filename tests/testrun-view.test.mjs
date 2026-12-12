import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function createTestRunViewerContext(initialDocs = [], sharedView = false, mockDocument = null) {
    const context = vm.createContext({
        console,
        setTimeout,
        clearTimeout,
        requestAnimationFrame: (cb) => setTimeout(cb, 0),
        window: {},
        history: { pushState: () => {}, replaceState: () => {} },
        document: mockDocument || { getElementById: () => null, querySelectorAll: () => [] },
        state: { sharedView, view: 'viewer' },
        URLSearchParams,
        location: { search: '' },
        showModal: (html) => { context._modalHtml = html; },
        closeModal: () => { context._modalClosed = true; },
        persist: async () => { context._persisted = true; },
        toast: (msg, type) => { context._lastToast = { msg, type }; },
        _renderTrends: () => '',
        _appUrl: (id) => `?doc=${id}`,
        ActivityLog: { record: () => {} },
        render: () => {}
    });
    const scripts = [
        'js/constants.js',
        'js/utils.js',
        'js/state.js',
        'js/render-core.js',
        'js/render-editor.js',
        'js/render-viewer-categories.js',
        'js/render-viewer.js',
        'js/actions-documents.js'
    ];
    for (const file of scripts) {
        const code = fs.readFileSync(path.join(root, file), 'utf8');
        vm.runInContext(code, context, { filename: file });
    }
    context._currentDocs = initialDocs;
    context.DocStorage = { save: async () => {} };
    context.enhanceInteractionSemantics = () => {};
    context._restoreFaviconState = () => {};
    context.renderContent = () => { context._rendered = true; };
    context.render = () => { context._rendered = true; };
    vm.runInContext('documents = _currentDocs;', context);
    vm.runInContext(`state.sharedView = ${Boolean(sharedView)};`, context);

    return {
        render: (doc, isShared) => {
            if (isShared !== undefined) {
                vm.runInContext(`state.sharedView = ${Boolean(isShared)};`, context);
            }
            context._doc = doc;
            return vm.runInContext('renderViewerCategory(_doc)', context);
        },
        _runCaseOutcome: (steps, row) => {
            context._steps = steps;
            context._row = row;
            return vm.runInContext('_runCaseOutcome(_steps, _row)', context);
        },
        _traceRunOutcome: (run, tcId) => {
            context._run = run;
            context._tcId = tcId;
            return vm.runInContext('_traceRunOutcome(_run, _tcId)', context);
        },
        toggleAllTestRunCases: () => vm.runInContext('window.toggleAllTestRunCases()', context),
        context
    };
}

test('Test Run view: Sprint 24 fixture renders three open details, case-level metrics, and step elements', () => {
    const tcLogin = {
        id: 'tc-login',
        title: 'Login',
        category: 'testcases',
        status: 'published',
        tcData: {
            steps: [
                { action: 'Open /login, enter a valid email and password', expected: 'Login succeeds and redirects to /dashboard' },
                { action: 'Sign out and enter an incorrect password three times', expected: 'Show "Invalid credentials" and display CAPTCHA' }
            ]
        }
    };
    const tcCheckout = {
        id: 'tc-checkout',
        title: 'Checkout',
        category: 'testcases',
        status: 'published',
        tcData: {
            steps: [
                { action: 'Add an in-stock product to cart and click "Proceed to Checkout"', expected: 'Checkout page loads' },
                { action: 'Fill shipping address and enter a test card with insufficient funds', expected: 'Show "Card declined" message' },
                { action: 'Replace with a valid card, submit, and confirm payment completes', expected: 'Redirects to order confirmation' }
            ]
        }
    };
    const tcSearch = {
        id: 'tc-search',
        title: 'Search',
        category: 'testcases',
        status: 'published',
        tcData: {
            steps: [
                { action: 'Enter "wireless headphones" in top search bar', expected: 'Catalog filters down' },
                { action: 'Select "In Stock" filter and price range $50-$150', expected: 'List updates instantly' }
            ]
        }
    };
    const runSprint24 = {
        id: 'run-sprint24',
        title: 'Sprint 24 — Regression Run',
        category: 'testrun',
        status: 'published',
        runData: {
            targetIds: ['tc-login', 'tc-checkout', 'tc-search'],
            snapshot: {
                'tc-login': [
                    { action: 'Open /login, enter a valid email and password', expected: 'Login succeeds and redirects to /dashboard' },
                    { action: 'Sign out and enter an incorrect password three times', expected: 'Show "Invalid credentials" and display CAPTCHA' }
                ],
                'tc-checkout': [
                    { action: 'Add an in-stock product to cart and click "Proceed to Checkout"', expected: 'Checkout page loads' },
                    { action: 'Fill shipping address and enter a test card with insufficient funds', expected: 'Show "Card declined" message' },
                    { action: 'Replace with a valid card, submit, and confirm payment completes', expected: 'Redirects to order confirmation' }
                ],
                'tc-search': [
                    { action: 'Enter "wireless headphones" in top search bar', expected: 'Catalog filters down' },
                    { action: 'Select "In Stock" filter and price range $50-$150', expected: 'List updates instantly' }
                ]
            },
            results: {
                'tc-login': { 0: 'pass', 1: 'pass', note: 'CAPTCHA appears correctly after three failed attempts.' },
                'tc-checkout': { 0: 'pass', 1: 'fail', 2: 'blocked', note: 'The declined-payment case returns HTTP 500 instead of a clear message.' },
                'tc-search': { 0: 'pass', 1: 'untested' }
            }
        }
    };
    const bug2 = {
        id: 'bug-2',
        bugNumber: 2,
        title: 'Declined card returns 500',
        category: 'bug',
        status: 'open',
        bugStatus: 'open',
        bugData: {
            severity: 'Critical',
            foundInRun: 'run-sprint24',
            foundInTc: 'tc-checkout',
            foundInStep: 1
        }
    };

    const docs = [tcLogin, tcCheckout, tcSearch, runSprint24, bug2];
    const ctx = createTestRunViewerContext(docs, false);
    const html = ctx.render(runSprint24, false);

    assert.ok(html.includes('id="testrun-toggle-all"'), 'renders toggle all button');
    assert.ok(html.includes('data-onclick="toggleAllTestRunCases()"'), 'toggle button calls toggleAllTestRunCases()');
    assert.ok(html.includes('Collapse all'), 'toggle button shows Collapse all');
    assert.ok(!html.includes('Expand all'), 'toggle button must not show Expand all on initial render');
    assert.ok(html.includes('id="testrun-cases"'), 'cases container has id="testrun-cases"');
    assert.equal((html.match(/<details open/g) || []).length, 3, 'renders exactly 3 <details open> elements');
    assert.ok(html.includes('Login'), 'renders Login title');
    assert.ok(html.includes('Checkout'), 'renders Checkout title');
    assert.ok(html.includes('Search'), 'renders Search title');

    assert.ok(html.includes('Open /login, enter a valid email and password'), 'renders step action from Login');
    assert.ok(html.includes('Fill shipping address and enter a test card with insufficient funds'), 'renders step action from Checkout');
    assert.ok(html.includes('Enter &quot;wireless headphones&quot; in top search bar'), 'renders step action from Search');

    assert.ok(html.includes('Progress (3 cases)'), 'renders progress with cases count');
    assert.ok(html.includes('33% Passed'), 'renders 33% Passed');
    assert.ok(!html.includes('(7 steps)'), 'must not count 7 steps');

    assert.match(html, /#10b981[^>]*>\s*1\s*<\/div>/, 'Pass box is 1');
    assert.match(html, /#ef4444[^>]*>\s*1\s*<\/div>/, 'Fail box is 1');
    assert.match(html, /#f59e0b[^>]*>\s*0\s*<\/div>/, 'Blocked box is 0');
    assert.match(html, /var\(--tx-m\)[^>]*>\s*1\s*<\/div>/, 'Untested box is 1');

    const summaries = [...html.matchAll(/<summary[^>]*>([\s\S]*?)<\/summary>/g)].map(m => m[1]);
    assert.equal(summaries.length, 3, 'renders 3 summary tags');
    assert.ok(summaries[0].includes('Pass'), 'Login summary contains Pass');
    assert.ok(summaries[1].includes('Fail'), 'Checkout summary contains Fail');
    assert.ok(summaries[2].includes('Untested'), 'Search summary contains Untested');

    assert.ok(html.includes('BUG-002'), 'Checkout body displays linked bug chip BUG-002');
    assert.ok(html.includes('updateTestRunStep'), 'renders step buttons calling updateTestRunStep');
    assert.ok(!html.includes('Report bug'), 'step 1 already has a linked bug so Report bug is not rendered');

    const viewerCatSource = fs.readFileSync(path.join(root, 'js/render-viewer-categories.js'), 'utf8');
    assert.ok(viewerCatSource.includes('reportBugFromStep'), 'source code retains reportBugFromStep');
});

test('Test Run view: partial results count case as untested, contrasting with _traceRunOutcome', () => {
    const tc = {
        id: 'tc-partial',
        title: 'Three Step Case',
        category: 'testcases',
        status: 'published',
        tcData: {
            steps: [
                { action: 'Step 1', expected: 'Exp 1' },
                { action: 'Step 2', expected: 'Exp 2' },
                { action: 'Step 3', expected: 'Exp 3' }
            ]
        }
    };
    const run = {
        id: 'run-partial',
        title: 'Single Case Partial Run',
        category: 'testrun',
        status: 'published',
        runData: {
            targetIds: ['tc-partial'],
            snapshot: {
                'tc-partial': [
                    { action: 'Step 1', expected: 'Exp 1' },
                    { action: 'Step 2', expected: 'Exp 2' },
                    { action: 'Step 3', expected: 'Exp 3' }
                ]
            },
            results: {
                'tc-partial': { 0: 'pass' }
            }
        }
    };

    const ctx = createTestRunViewerContext([tc, run], false);
    assert.equal(ctx._runCaseOutcome(tc.tcData.steps, run.runData.results[tc.id]), 'untested');
    assert.equal(ctx._traceRunOutcome(run, tc.id), 'pass');

    const html = ctx.render(run, false);
    assert.ok(html.includes('Progress (1 case)'), 'renders Progress (1 case)');
    assert.ok(html.includes('0% Passed'), 'renders 0% Passed');
    assert.match(html, /#10b981[^>]*>\s*0\s*<\/div>/, 'Pass box is 0');
    assert.match(html, /var\(--tx-m\)[^>]*>\s*1\s*<\/div>/, 'Untested box is 1');
});

test('Test Run view: all steps pass yields 100% Passed', () => {
    const tc = {
        id: 'tc-allpass',
        title: 'Passing Case',
        category: 'testcases',
        status: 'published',
        tcData: {
            steps: [
                { action: 'Step A', expected: 'Pass A' },
                { action: 'Step B', expected: 'Pass B' }
            ]
        }
    };
    const run = {
        id: 'run-allpass',
        title: 'All Pass Execution',
        category: 'testrun',
        status: 'published',
        runData: {
            targetIds: ['tc-allpass'],
            snapshot: {
                'tc-allpass': [
                    { action: 'Step A', expected: 'Pass A' },
                    { action: 'Step B', expected: 'Pass B' }
                ]
            },
            results: {
                'tc-allpass': { 0: 'pass', 1: 'pass' }
            }
        }
    };

    const ctx = createTestRunViewerContext([tc, run], false);
    const html = ctx.render(run, false);
    assert.match(html, /#10b981[^>]*>\s*1\s*<\/div>/, 'Pass box is 1');
    assert.ok(html.includes('Progress (1 case)'), 'renders Progress (1 case)');
    assert.ok(html.includes('100% Passed'), 'renders 100% Passed');
});

test('Test Run view: case without steps renders No steps defined and counts as untested', () => {
    const tc = {
        id: 'tc-nosteps',
        title: 'Empty Case',
        category: 'testcases',
        status: 'published',
        tcData: { steps: [] }
    };
    const run = {
        id: 'run-nosteps',
        title: 'No Steps Run',
        category: 'testrun',
        status: 'published',
        runData: {
            targetIds: ['tc-nosteps'],
            snapshot: { 'tc-nosteps': [] },
            results: {}
        }
    };

    const ctx = createTestRunViewerContext([tc, run], false);
    const html = ctx.render(run, false);
    assert.ok(html.includes('No steps defined.'), 'renders "No steps defined." message');
    assert.match(html, /var\(--tx-m\)[^>]*>\s*1\s*<\/div>/, 'Untested box is 1');
    assert.ok(html.includes('Progress (1 case)'), 'renders Progress (1 case)');
    assert.ok(html.includes('0% Passed'), 'renders 0% Passed');
});

test('Test Run view: run with no targets renders No test cases selected and zero metrics', () => {
    const run = {
        id: 'run-notargets',
        title: 'Empty Run',
        category: 'testrun',
        status: 'published',
        runData: {
            targetIds: [],
            results: {}
        }
    };

    const ctx = createTestRunViewerContext([run], false);
    const html = ctx.render(run, false);
    assert.ok(html.includes('No test cases selected.'), 'renders "No test cases selected."');
    assert.ok(html.includes('id="btn-quick-add-tc"'), 'owner empty run renders Add Test Case');
    assert.ok(html.includes("openQuickAddTestRunCaseModal"), 'empty run add button opens the quick-add modal');
    assert.ok(!html.includes('testrun-toggle-all'), 'zero-targets run must not render toggle button');
    assert.ok(!html.includes('id="testrun-cases"'), 'zero-targets run must not render testrun-cases container');
    const htmlShared = ctx.render(run, true);
    assert.ok(htmlShared.includes('No test cases selected.'), 'shared empty run still explains there are no cases');
    assert.ok(!htmlShared.includes('btn-quick-add-tc'), 'shared empty run omits Add Test Case');
    assert.ok(!htmlShared.includes('openQuickAddTestRunCaseModal'), 'shared empty run does not expose quick add');
    assert.ok(html.includes('Progress (0 cases)'), 'renders Progress (0 cases)');
    assert.match(html, /#10b981[^>]*>\s*0\s*<\/div>/, 'Pass box is 0');
    assert.match(html, /#ef4444[^>]*>\s*0\s*<\/div>/, 'Fail box is 0');
    assert.match(html, /#f59e0b[^>]*>\s*0\s*<\/div>/, 'Blocked box is 0');
    assert.match(html, /var\(--tx-m\)[^>]*>\s*0\s*<\/div>/, 'Untested box is 0');
});

test('Test Run view: Pass Rate Trend calculates case-level pass rates', () => {
    const run1 = {
        id: 'run-c1',
        title: 'Run Alpha 1',
        category: 'testrun',
        status: 'published',
        createdAt: 1000,
        runData: {
            cycleId: 'cycle-1',
            targetIds: ['tc1', 'tc2'],
            snapshot: {
                tc1: [{ action: 'A1' }, { action: 'A2' }],
                tc2: [{ action: 'B1' }, { action: 'B2' }]
            },
            results: {
                tc1: { 0: 'pass', 1: 'pass' },
                tc2: { 0: 'pass', 1: 'pass' }
            }
        }
    };
    const run2 = {
        id: 'run-c2',
        title: 'Run Alpha 2',
        category: 'testrun',
        status: 'published',
        createdAt: 2000,
        runData: {
            cycleId: 'cycle-1',
            targetIds: ['tc1', 'tc2'],
            snapshot: {
                tc1: [{ action: 'A1' }, { action: 'A2' }],
                tc2: [{ action: 'B1' }, { action: 'B2' }]
            },
            results: {
                tc1: { 0: 'pass', 1: 'pass' },
                tc2: { 0: 'pass', 1: 'fail' }
            }
        }
    };

    const ctx = createTestRunViewerContext([run1, run2], false);
    const html = ctx.render(run2, false);

    assert.ok(html.includes('Pass Rate Trend'), 'Trend chart is rendered');
    assert.ok(html.includes('50%'), 'Execution 2 renders 50% passed cases');
    assert.ok(!html.includes('75%'), 'Must not render step-based 75%');
    assert.ok(html.includes('100%'), 'Execution 1 renders 100% passed cases');
});

test('Test Run view: sharedView retains details and notes, omits action buttons and viewDoc', () => {
    const tcLogin = {
        id: 'tc-login',
        title: 'Login Test Case',
        category: 'testcases',
        status: 'published',
        tcData: {
            steps: [{ action: 'Open login', expected: 'Shows form' }]
        }
    };
    const run = {
        id: 'run-shared',
        title: 'Sprint 24 Shared View',
        category: 'testrun',
        status: 'published',
        runData: {
            targetIds: ['tc-login'],
            snapshot: {
                'tc-login': [{ action: 'Open login', expected: 'Shows form' }]
            },
            results: {
                'tc-login': { 0: 'pass', note: 'Login note shared view verification.' }
            }
        }
    };

    const ctx = createTestRunViewerContext([tcLogin, run], true);
    const htmlShared = ctx.render(run, true);

    assert.ok(htmlShared.includes('<details open'), 'details open is retained in sharedView');
    assert.ok(htmlShared.includes('id="testrun-toggle-all"'), 'toggle button is retained in sharedView');
    assert.ok(htmlShared.includes('Collapse all'), 'Collapse all is present in sharedView');
    assert.ok(htmlShared.includes('Login note shared view verification.'), 'execution note text is visible in sharedView');
    assert.ok(!htmlShared.includes('data-onclick="viewDoc"'), 'no data-onclick="viewDoc" in sharedView');
    assert.ok(!htmlShared.includes('updateTestRunStep'), 'no updateTestRunStep in sharedView');
});

test('Test Run contracts and source hygiene: style selectors, release loop, traceRunOutcome intact', () => {
    const styleSource = fs.readFileSync(path.join(root, 'style.css'), 'utf8');
    const testRunCssBlock = styleSource.slice(
        styleSource.indexOf('/* Test Run Execution UI */'),
        styleSource.indexOf('/* Metric summary cards: Pass, Fail, Blocked, Untested */')
    );
    assert.ok(testRunCssBlock.includes('> summary'), 'style.css Test Run UI uses > summary');
    assert.ok(!testRunCssBlock.includes('> div:first-child'), 'style.css Test Run UI no longer contains > div:first-child');
    assert.ok(styleSource.includes('.text-sm.leading-relaxed'), 'Bauhaus .text-sm.leading-relaxed rule remains');

    const stateSource = fs.readFileSync(path.join(root, 'js/state.js'), 'utf8');
    assert.ok(stateSource.includes('totalSteps += steps.length'), 'evaluateReleaseReadiness totalSteps loop intact');

    const renderCoreSource = fs.readFileSync(path.join(root, 'js/render-core.js'), 'utf8');
    assert.ok(renderCoreSource.includes("values.every(value => value === 'pass')"), '_traceRunOutcome intact in render-core.js');
});

test('Test Run view: window.toggleAllTestRunCases toggles details open state, label, icon, and handles missing container', () => {
    const d1 = { tagName: 'DETAILS', open: true };
    const d2 = { tagName: 'DETAILS', open: true };
    const d3 = { tagName: 'DETAILS', open: true };
    const label = { textContent: 'Collapse all' };
    const icon = { className: 'fa-solid fa-chevron-up' };
    const mockElements = {
        'testrun-cases': { children: [d1, d2, d3] },
        'testrun-toggle-all-label': label,
        'testrun-toggle-all-icon': icon
    };
    const mockDoc = {
        getElementById: id => mockElements[id] || null
    };

    const ctx = createTestRunViewerContext([], false, mockDoc);

    // Call 1: collapse all
    ctx.toggleAllTestRunCases();
    assert.equal(d1.open, false);
    assert.equal(d2.open, false);
    assert.equal(d3.open, false);
    assert.equal(label.textContent, 'Expand all');
    assert.equal(icon.className, 'fa-solid fa-chevron-down');

    // Call 2: expand all
    ctx.toggleAllTestRunCases();
    assert.equal(d1.open, true);
    assert.equal(d2.open, true);
    assert.equal(d3.open, true);
    assert.equal(label.textContent, 'Collapse all');
    assert.equal(icon.className, 'fa-solid fa-chevron-up');

    // When #testrun-cases is missing, returns without throwing
    delete mockElements['testrun-cases'];
    assert.doesNotThrow(() => {
        ctx.toggleAllTestRunCases();
    });
});

test('Test Run view: preserves collapsed accordion state across step status updates and handles toggle state', async () => {
    const tc1 = { id: 'tc-1', title: 'TC 1', category: 'testcases', status: 'published', tcData: { steps: [{ action: 'Step 1', expected: 'Exp 1' }] } };
    const tc2 = { id: 'tc-2', title: 'TC 2', category: 'testcases', status: 'published', tcData: { steps: [{ action: 'Step 2', expected: 'Exp 2' }] } };
    const tc3 = { id: 'tc-3', title: 'TC 3', category: 'testcases', status: 'published', tcData: { steps: [{ action: 'Step 3', expected: 'Exp 3' }] } };
    const run = {
        id: 'run-multi',
        title: 'Multi Case Run',
        category: 'testrun',
        status: 'published',
        runData: {
            targetIds: ['tc-1', 'tc-2', 'tc-3'],
            snapshot: {
                'tc-1': [{ action: 'Step 1', expected: 'Exp 1' }],
                'tc-2': [{ action: 'Step 2', expected: 'Exp 2' }],
                'tc-3': [{ action: 'Step 3', expected: 'Exp 3' }]
            },
            results: {}
        }
    };

    const d1 = { tagName: 'DETAILS', open: false, getAttribute: (k) => k === 'data-tc-id' ? 'tc-1' : null };
    const d2 = { tagName: 'DETAILS', open: true, getAttribute: (k) => k === 'data-tc-id' ? 'tc-2' : null };
    const d3 = { tagName: 'DETAILS', open: false, getAttribute: (k) => k === 'data-tc-id' ? 'tc-3' : null };
    const label = { textContent: 'Collapse all' };
    const icon = { className: 'fa-solid fa-chevron-up' };
    const casesRoot = {
        children: [d1, d2, d3],
        getAttribute: (k) => k === 'data-run-id' ? 'run-multi' : null
    };
    const contentEl = { innerHTML: '', id: 'content' };
    const mockElements = {
        'content': contentEl,
        'testrun-cases': casesRoot,
        'testrun-toggle-all-label': label,
        'testrun-toggle-all-icon': icon
    };
    const listeners = {};
    const mockDoc = {
        getElementById: id => mockElements[id] || null,
        addEventListener: (event, fn) => {
            listeners[event] = fn;
        }
    };

    const ctx = createTestRunViewerContext([tc1, tc2, tc3, run], false, mockDoc);

    // 1. Render when DOM has tc-1 & tc-3 collapsed, and tc-2 open:
    const html = ctx.render(run, false);

    assert.match(html, /<details\s+class="[^"]*"[^>]*data-tc-id="tc-1"\s+id="testrun-tc-tc-1">/);
    assert.match(html, /<details\s+open\s+class="[^"]*"[^>]*data-tc-id="tc-2"\s+id="testrun-tc-tc-2">/);
    assert.match(html, /<details\s+class="[^"]*"[^>]*data-tc-id="tc-3"\s+id="testrun-tc-tc-3">/);
    assert.equal((html.match(/<details open/g) || []).length, 1);
    assert.ok(html.includes('Collapse all'));

    // 2. When all are collapsed via DOM:
    d2.open = false;
    const htmlAllCollapsed = ctx.render(run, false);
    assert.equal((htmlAllCollapsed.match(/<details open/g) || []).length, 0);
    assert.ok(htmlAllCollapsed.includes('Expand all'));
    assert.ok(htmlAllCollapsed.includes('fa-chevron-down'));

    // 3. Fallback when #testrun-cases container is absent (e.g. view navigation restored):
    delete mockElements['testrun-cases'];
    vm.runInContext("state._testRunOpen = { 'run-multi': { 'tc-1': false, 'tc-2': true, 'tc-3': false } };", ctx.context || ctx);
    const htmlFromState = ctx.render(run, false);
    assert.match(htmlFromState, /<details\s+class="[^"]*"[^>]*data-tc-id="tc-1"/);
    assert.match(htmlFromState, /<details\s+open\s+class="[^"]*"[^>]*data-tc-id="tc-2"/);
    assert.match(htmlFromState, /<details\s+class="[^"]*"[^>]*data-tc-id="tc-3"/);
    assert.equal((htmlFromState.match(/<details open/g) || []).length, 1);
    assert.ok(htmlFromState.includes('Collapse all'));

    // 4. Document-level 'toggle' capture event listener updates state and toggle-all label/icon:
    mockElements['testrun-cases'] = casesRoot;
    assert.equal(typeof listeners['toggle'], 'function', 'registers toggle listener on document');
    const mockDetails = {
        tagName: 'DETAILS',
        open: false,
        getAttribute: k => (k === 'data-tc-id' ? 'tc-2' : null),
        closest: sel => (sel === '#testrun-cases' ? casesRoot : null)
    };
    listeners['toggle']({ target: mockDetails });
    const storedState = vm.runInContext('state._testRunOpen', ctx.context || ctx);
    assert.equal(storedState['run-multi']['tc-2'], false, 'toggle listener records tc-2 closed in state._testRunOpen');
    assert.equal(label.textContent, 'Expand all', 'toggle listener updates button to Expand all when all are closed');
    assert.equal(icon.className, 'fa-solid fa-chevron-down', 'toggle listener updates button icon to chevron-down');

    // 5. Direct invocation of window.updateTestRunStep updates step result:
    vm.runInContext("state.view = 'viewer'; state.editingDoc = documents.find(d => d.id === 'run-multi');", ctx.context || ctx);
    await vm.runInContext("window.updateTestRunStep('run-multi', 'tc-2', 0, 'pass');", ctx.context || ctx);
    const updatedRun = vm.runInContext("documents.find(d => d.id === 'run-multi')", ctx.context || ctx);
    assert.equal(updatedRun.runData.results['tc-2'][0], 'pass', 'updateTestRunStep sets step status');
});

test('Test Run viewer supports custom sorting (added, name-asc, name-desc, time) per-run', () => {
    const tcB = { id: 'tc-b', title: 'Beta Flow', category: 'testcases', status: 'published', createdAt: 2000, tcData: { steps: [{ action: 'Do B', expected: 'B OK' }] } };
    const tcA = { id: 'tc-a', title: 'Alpha Flow', category: 'testcases', status: 'published', createdAt: 3000, tcData: { steps: [{ action: 'Do A', expected: 'A OK' }] } };
    const tcC = { id: 'tc-c', title: 'Gamma Flow', category: 'testcases', status: 'published', createdAt: 1000, tcData: { steps: [{ action: 'Do C', expected: 'C OK' }] } };
    const run1 = {
        id: 'run-sort-1',
        title: 'Run Sorting Test 1',
        category: 'testrun',
        status: 'published',
        runData: {
            targetIds: ['tc-b', 'tc-a', 'tc-c'],
            results: {}
        }
    };
    const run2 = {
        id: 'run-sort-2',
        title: 'Run Sorting Test 2',
        category: 'testrun',
        status: 'published',
        runData: {
            targetIds: ['tc-b', 'tc-a', 'tc-c'],
            results: {}
        }
    };
    const ctx = createTestRunViewerContext([tcB, tcA, tcC, run1, run2]);

    // Default 'added' sort preserves targetIds order: tc-b, tc-a, tc-c
    let html = ctx.render(run1);
    assert.ok(html.includes('id="testrun-sort-select"'), 'renders sort selector');
    assert.ok(html.includes('id="testrun-sort-select-display"'), 'renders custom select display input');
    assert.ok(html.includes('id="testrun-sort-select-dropdown"'), 'renders custom select dropdown list');
    assert.ok(html.includes('fa-arrow-down-short-wide'), 'renders sort icon');
    assert.ok(html.includes('id="btn-quick-add-tc"'), 'renders quick add button');
    let bIdx = html.indexOf('id="testrun-tc-tc-b"');
    let aIdx = html.indexOf('id="testrun-tc-tc-a"');
    let cIdx = html.indexOf('id="testrun-tc-tc-c"');
    assert.ok(bIdx < aIdx && aIdx < cIdx, 'default order matches targetIds: b -> a -> c');

    // Name A-Z on run1: tc-a, tc-b, tc-c
    vm.runInContext("window.setTestRunSort('run-sort-1', 'name-asc')", ctx.context);
    html = ctx.render(run1);
    bIdx = html.indexOf('id="testrun-tc-tc-b"');
    aIdx = html.indexOf('id="testrun-tc-tc-a"');
    cIdx = html.indexOf('id="testrun-tc-tc-c"');
    assert.ok(aIdx < bIdx && bIdx < cIdx, 'name-asc orders Alpha -> Beta -> Gamma');

    // Run 2 still retains default 'added' sort (per-run sort isolation)
    let html2 = ctx.render(run2);
    bIdx = html2.indexOf('id="testrun-tc-tc-b"');
    aIdx = html2.indexOf('id="testrun-tc-tc-a"');
    cIdx = html2.indexOf('id="testrun-tc-tc-c"');
    assert.ok(bIdx < aIdx && aIdx < cIdx, 'run2 remains in added order');

    // Name Z-A on run1: tc-c, tc-b, tc-a
    vm.runInContext("window.setTestRunSort('run-sort-1', 'name-desc')", ctx.context);
    html = ctx.render(run1);
    bIdx = html.indexOf('id="testrun-tc-tc-b"');
    aIdx = html.indexOf('id="testrun-tc-tc-a"');
    cIdx = html.indexOf('id="testrun-tc-tc-c"');
    assert.ok(cIdx < bIdx && bIdx < aIdx, 'name-desc orders Gamma -> Beta -> Alpha');

    // Date Created: tc-c (1000), tc-b (2000), tc-a (3000)
    vm.runInContext("window.setTestRunSort('run-sort-1', 'time')", ctx.context);
    html = ctx.render(run1);
    bIdx = html.indexOf('id="testrun-tc-tc-b"');
    aIdx = html.indexOf('id="testrun-tc-tc-a"');
    cIdx = html.indexOf('id="testrun-tc-tc-c"');
    assert.ok(cIdx < bIdx && bIdx < aIdx, 'time orders by createdAt ascending');

    // Unknown sort value falls back safely to 'added'
    vm.runInContext("window.setTestRunSort('run-sort-1', 'invalid-sort')", ctx.context);
    html = ctx.render(run1);
    bIdx = html.indexOf('id="testrun-tc-tc-b"');
    aIdx = html.indexOf('id="testrun-tc-tc-a"');
    cIdx = html.indexOf('id="testrun-tc-tc-c"');
    assert.ok(bIdx < aIdx && aIdx < cIdx, 'fallback to added order on unknown sort');
});

test('Test Run viewer renders quick-add test cases modal and confirms addition with guards', async () => {
    const tc1 = { id: 'tc-1', title: 'Login Flow', category: 'testcases', status: 'published', tcData: { steps: [{ action: 'Login', expected: 'OK' }] } };
    const tc2 = { id: 'tc-2', title: 'Payment Flow', category: 'testcases', status: 'published', tcData: { steps: [{ action: 'Pay', expected: 'Receipt' }] } };
    const tcDel = { id: 'tc-del', title: 'Deleted Flow', category: 'testcases', status: 'deleted', tcData: { steps: [{ action: 'Old', expected: 'Old' }] } };
    const run = {
        id: 'run-qa',
        title: 'Smoke Run',
        category: 'testrun',
        status: 'published',
        runData: {
            targetIds: ['tc-1'],
            results: {}
        }
    };
    const ctx = createTestRunViewerContext([tc1, tc2, tcDel, run]);

    // 1. Guard against shared view
    vm.runInContext("state.sharedView = true;", ctx.context);
    ctx.context._modalHtml = null;
    vm.runInContext("window.openQuickAddTestRunCaseModal('run-qa')", ctx.context);
    assert.equal(ctx.context._modalHtml, null, 'shared view blocks openQuickAddTestRunCaseModal');
    await vm.runInContext("window.confirmQuickAddTestCases('run-qa')", ctx.context);
    assert.deepEqual(run.runData.targetIds, ['tc-1'], 'shared view blocks confirmQuickAddTestCases');

    // 2. Open quick add modal in normal view
    vm.runInContext("state.sharedView = false;", ctx.context);
    vm.runInContext("window.openQuickAddTestRunCaseModal('run-qa')", ctx.context);
    assert.ok(ctx.context._modalHtml, 'modal rendered');
    assert.ok(ctx.context._modalHtml.includes('Payment Flow'), 'includes unadded test case tc-2');
    assert.ok(!ctx.context._modalHtml.includes('Login Flow'), 'excludes already-included test case tc-1');
    assert.ok(!ctx.context._modalHtml.includes('Deleted Flow'), 'excludes deleted test case');

    // 3. Confirm quick add with mock DOM checkboxes
    const mockElements = {
        querySelectorAll: (sel) => {
            if (sel === '.quick-add-tc-cb:checked') {
                return [{ value: 'tc-2' }, { value: 'tc-del' }];
            }
            return [];
        }
    };
    ctx.context.document.querySelectorAll = mockElements.querySelectorAll;
    await vm.runInContext("window.confirmQuickAddTestCases('run-qa')", ctx.context);

    assert.ok(run.runData.targetIds.includes('tc-2'), 'tc-2 added to targetIds');
    assert.ok(!run.runData.targetIds.includes('tc-del'), 'deleted test case excluded from addition');
    assert.ok(run.runData.snapshot['tc-2'], 'snapshot created for tc-2');
    assert.equal(run.runData.snapshot['tc-2'][0].action, 'Pay');
    assert.equal(ctx.context._modalClosed, true, 'modal closed');
});

test('Test Run step synchronization: drifted snapshot triggers sync buttons, and saveDoc auto-syncs unexecuted runs', async () => {
    const tcLive = {
        id: 'tc-drift',
        title: 'Checkout Flow',
        category: 'testcases',
        status: 'published',
        tcData: {
            steps: [
                { action: 'Updated Step 1 Action', expected: 'Updated Step 1 Expected' },
                { action: 'New Step 2 Action', expected: 'New Step 2 Expected' }
            ]
        }
    };
    const runExecuted = {
        id: 'run-executed',
        title: 'Executed Run',
        category: 'testrun',
        status: 'published',
        runData: {
            targetIds: ['tc-drift'],
            snapshot: {
                'tc-drift': [{ action: 'Old Step 1 Action', expected: 'Old Step 1 Expected' }]
            },
            results: {
                'tc-drift': { 0: 'pass' }
            }
        }
    };
    const runUnexecuted = {
        id: 'run-unexecuted',
        title: 'Unexecuted Run',
        category: 'testrun',
        status: 'published',
        runData: {
            targetIds: ['tc-drift'],
            snapshot: {
                'tc-drift': [{ action: 'Old Step 1 Action', expected: 'Old Step 1 Expected' }]
            },
            results: {}
        }
    };

    const ctx = createTestRunViewerContext([tcLive, runExecuted, runUnexecuted]);

    // 1. In executed run, drift badge and sync buttons appear in body
    let html = ctx.render(runExecuted);
    assert.ok(html.includes('TC changed'), 'displays TC changed badge in summary');
    assert.ok(html.includes('Sync latest'), 'displays Sync latest button inside card body');
    assert.ok(html.includes('Sync All (1)'), 'displays Sync All toolbar button');

    // 2. Manual sync on executed run prompts confirmation and resets results to prevent misalignment
    ctx.context._modalHtml = null;
    const syncSingleBtn = { onclick: null };
    ctx.context.document.getElementById = (id) => (id === 'btn-confirm-sync-single' ? syncSingleBtn : null);
    await vm.runInContext("window.syncTestRunCaseSnapshot('run-executed', 'tc-drift')", ctx.context);
    assert.ok(ctx.context._modalHtml?.includes('Reset Results and Sync Steps?'), 'prompts confirmation before resetting executed results');
    assert.equal(typeof syncSingleBtn.onclick, 'function', 'attaches confirm handler');

    // Confirm the reset and sync
    await syncSingleBtn.onclick();
    assert.equal(runExecuted.runData.snapshot['tc-drift'].length, 2, 'snapshot updated to 2 steps');
    assert.equal(runExecuted.runData.snapshot['tc-drift'][0].action, 'Updated Step 1 Action');
    assert.equal(runExecuted.runData.results['tc-drift'], undefined, 'recorded results cleared so old indexes do not sit on new steps');

    // 3. Auto-sync via saveDoc for unexecuted runs vs executed runs:
    // Reset unexecuted run snapshot to old
    runUnexecuted.runData.snapshot['tc-drift'] = [{ action: 'Old Action', expected: 'Old Expected' }];
    const initialRunTimestamp = 123456789;
    runUnexecuted.updatedAt = initialRunTimestamp;
    runExecuted.runData.snapshot['tc-drift'] = [{ action: 'Freeze Action', expected: 'Freeze Expected' }];
    runExecuted.runData.results['tc-drift'] = { note: 'Had note' };

    // Set up mock DOM for editing tcLive in saveDoc
    const mockElements = {
        'ed-title': { value: 'Checkout Flow', trim: () => 'Checkout Flow' },
        'ed-subfolder': { value: '', trim: () => '' },
        'ed-cat': { value: 'testcases' },
        'ed-status': { value: 'published' },
        'ed-tc-module': { value: 'Checkout' },
        'ed-tc-precond': { value: '' },
        'ed-tc-data': { value: '' }
    };
    ctx.context.document.getElementById = (id) => mockElements[id] || null;
    ctx.context.document.querySelectorAll = (sel) => {
        if (sel === '.tc-step-row') {
            return [
                {
                    querySelector: (sub) => sub === '.tc-step-action' ? { value: 'Auto-synced Step 1', trim: () => 'Auto-synced Step 1' } : { value: 'Auto-synced Expected 1', trim: () => 'Auto-synced Expected 1' }
                }
            ];
        }
        return [];
    };
    ctx.context.getEditorMarkdown = () => '';
    vm.runInContext("state.editingDoc = documents.find(d => d.id === 'tc-drift');", ctx.context);
    await vm.runInContext("saveDoc()", ctx.context);

    // Unexecuted run was automatically updated
    assert.equal(runUnexecuted.runData.snapshot['tc-drift'][0].action, 'Auto-synced Step 1', 'unexecuted run snapshot auto-updated');
    assert.notEqual(runUnexecuted.updatedAt, initialRunTimestamp, 'updatedAt was bumped when snapshot changed');
    // Executed run preserved its snapshot (freeze)
    assert.equal(runExecuted.runData.snapshot['tc-drift'][0].action, 'Freeze Action', 'executed run snapshot preserved');

    // 4. No-op test case save does NOT bump run.updatedAt when steps did not change:
    const stampAfterFirstSave = runUnexecuted.updatedAt;
    await vm.runInContext("saveDoc()", ctx.context);
    assert.equal(runUnexecuted.updatedAt, stampAfterFirstSave, 'run.updatedAt NOT bumped when steps are unchanged');
});

test('Test Run view renders Pre-conditions and Test Data for testcases and apitest, hides empty, supports copy & sharedView, and falls back for legacy runs', () => {
    const tcFull = {
        id: 'tc-full',
        title: 'Verified Login',
        category: 'testcases',
        status: 'published',
        tcData: {
            precond: 'User is verified <admin>',
            data: 'email: "qa@example.com"\npass: Secret123!',
            steps: [{ action: 'Submit login', expected: 'Logs in' }]
        }
    };
    const tcEmpty = {
        id: 'tc-empty',
        title: 'Minimal Case',
        category: 'testcases',
        status: 'published',
        tcData: {
            precond: '   ',
            data: '',
            steps: [{ action: 'Click button', expected: 'Works' }]
        }
    };
    const tcApi = {
        id: 'tc-api',
        title: 'Create Order API',
        category: 'apitest',
        status: 'published',
        apiTcData: {
            precond: 'Bearer token issued',
            method: 'POST',
            endpoint: '/api/v1/orders',
            query: [{ key: 'dryRun', value: 'true' }],
            headers: [{ key: 'X-Role', value: 'qa' }],
            body: '{"item":1}',
            steps: [{ action: 'POST /api/v1/orders', expected: '201' }]
        }
    };
    const tcApiEmpty = {
        id: 'tc-api-empty',
        title: 'Blank API Case',
        category: 'apitest',
        status: 'published',
        apiTcData: {
            precond: '',
            method: 'GET',
            endpoint: '',
            steps: [{ action: 'Send', expected: '200' }]
        }
    };

    const runWithSnap = {
        id: 'run-meta-1',
        title: 'Meta Snapshot Run',
        category: 'testrun',
        status: 'published',
        runData: {
            targetIds: ['tc-full', 'tc-empty', 'tc-api', 'tc-api-empty'],
            snapshot: {
                'tc-full': [{ action: 'Submit login', expected: 'Logs in' }],
                'tc-empty': [{ action: 'Click button', expected: 'Works' }],
                'tc-api': [{ action: 'POST /api/v1/orders', expected: '201' }],
                'tc-api-empty': [{ action: 'Send', expected: '200' }]
            },
            metaSnapshot: {
                'tc-full': { precond: 'Snap precond <1>', data: 'snap: "val"' },
                'tc-empty': { precond: '', data: '' },
                'tc-api': { precond: 'Bearer token issued', data: 'POST /api/v1/orders\nQuery: dryRun=true\nHeaders: X-Role=qa\nBody: {"item":1}' },
                'tc-api-empty': { precond: '', data: '' }
            },
            results: {}
        }
    };
    // Simulate tcFull edited after run creation? No — keep matching for this render test,
    // and test drift separately below. Align snap with tcFull for clean render check:
    runWithSnap.runData.metaSnapshot['tc-full'] = {
        precond: 'User is verified <admin>',
        data: 'email: "qa@example.com"\npass: Secret123!'
    };

    const ctx = createTestRunViewerContext([tcFull, tcEmpty, tcApi, tcApiEmpty, runWithSnap]);
    const html = ctx.render(runWithSnap);

    // Escaped precond & test data + copy button rendered for tc-full
    assert.ok(html.includes('User is verified &lt;admin&gt;'), 'escapes and renders test case pre-conditions');
    assert.ok(html.includes('email: &quot;qa@example.com&quot;\npass: Secret123!'), 'escapes and renders test data');
    assert.ok(html.includes('data-copy-value="email: &quot;qa@example.com&quot;\npass: Secret123!"'), 'renders escaped copy payload');
    assert.ok(html.includes('data-onclick="_copyProp(this)"'), 'renders copy action button');
    assert.ok(!html.includes('TC changed'), 'does not show drift when snapshot & metaSnapshot match live');

    // Empty cases do not render metadata blocks
    const emptyCard = html.split('id="testrun-tc-tc-empty"')[1].split('</details>')[0];
    assert.ok(!emptyCard.includes('testrun-tc-meta'), 'hides metadata block when both precond and data are empty');
    const apiEmptyCard = html.split('id="testrun-tc-tc-api-empty"')[1].split('</details>')[0];
    assert.ok(!apiEmptyCard.includes('testrun-tc-meta'), 'hides metadata block for apitest without precond or request details');

    // apitest renders precond and summarized request data
    const apiCard = html.split('id="testrun-tc-tc-api"')[1].split('</details>')[0];
    assert.ok(apiCard.includes('Bearer token issued'), 'renders apitest pre-conditions');
    assert.ok(apiCard.includes('POST /api/v1/orders'), 'renders apitest method & endpoint');
    assert.ok(apiCard.includes('Query: dryRun=true'), 'renders apitest query summary');
    assert.ok(apiCard.includes('Headers: X-Role=qa'), 'renders apitest headers summary');
    assert.ok(apiCard.includes('Body: {&quot;item&quot;:1}'), 'renders apitest body summary');

    // Shared view also renders Pre-conditions & Test Data
    const sharedHtml = ctx.render(runWithSnap, true);
    assert.ok(sharedHtml.includes('User is verified &lt;admin&gt;'), 'sharedView renders pre-conditions');
    assert.ok(sharedHtml.includes('data-onclick="_copyProp(this)"'), 'sharedView preserves Test Data copy button');

    // Legacy run without metaSnapshot falls back to live tcData and never shows false drift
    const legacyRun = {
        id: 'run-legacy',
        title: 'Legacy Run',
        category: 'testrun',
        status: 'published',
        runData: {
            targetIds: ['tc-full'],
            snapshot: { 'tc-full': [{ action: 'Submit login', expected: 'Logs in' }] },
            results: { 'tc-full': { 0: 'pass' } }
        }
    };
    const legacyHtml = ctx.render(legacyRun, false);
    assert.ok(legacyHtml.includes('User is verified &lt;admin&gt;'), 'legacy run falls back to live precond');
    assert.ok(legacyHtml.includes('Secret123!'), 'legacy run falls back to live test data');
    assert.ok(!legacyHtml.includes('TC changed'), 'legacy run without metaSnapshot is not marked drifted');
});

test('Test Run metaSnapshot captures on quick-add/re-run/save and smart-syncs metadata drift without resetting step results', async () => {
    const tc1 = {
        id: 'tc-1',
        title: 'Login Flow',
        category: 'testcases',
        status: 'published',
        tcData: {
            precond: 'Updated precond',
            data: 'user: new_qa',
            steps: [{ action: 'Login', expected: 'Dashboard' }]
        }
    };
    const tc2 = {
        id: 'tc-2',
        title: 'Profile Flow',
        category: 'testcases',
        status: 'published',
        tcData: {
            precond: 'Logged in',
            data: 'bio: hello',
            steps: [{ action: 'Open profile', expected: 'Shows bio' }]
        }
    };
    const runExecuted = {
        id: 'run-exec',
        title: 'Executed Run',
        category: 'testrun',
        status: 'published',
        runData: {
            targetIds: ['tc-1'],
            snapshot: { 'tc-1': [{ action: 'Login', expected: 'Dashboard' }] },
            metaSnapshot: { 'tc-1': { precond: 'Old precond', data: 'user: old_qa' } },
            results: { 'tc-1': { 0: 'pass', note: 'Passed on old data' } }
        }
    };
    const runUnexecuted = {
        id: 'run-unexec',
        title: 'Unexecuted Run',
        category: 'testrun',
        status: 'published',
        runData: {
            targetIds: ['tc-1'],
            snapshot: { 'tc-1': [{ action: 'Login', expected: 'Dashboard' }] },
            metaSnapshot: { 'tc-1': { precond: 'Old precond', data: 'user: old_qa' } },
            results: {}
        }
    };

    const ctx = createTestRunViewerContext([tc1, tc2, runExecuted, runUnexecuted]);
    ctx.context.viewDoc = () => {};

    // 1. Metadata-only drift renders snapshot values, TC changed badge, and non-resetting message
    const html = ctx.render(runExecuted);
    assert.ok(html.includes('Old precond'), 'executed run displays snapshotted precond until synced');
    assert.ok(html.includes('user: old_qa'), 'executed run displays snapshotted test data until synced');
    assert.ok(html.includes('TC changed'), 'metadata drift triggers TC changed badge');
    assert.ok(html.includes('without resetting results'), 'explains metadata sync preserves recorded results');

    // 2. Smart single sync updates metaSnapshot WITHOUT opening reset modal or clearing results
    ctx.context._modalHtml = null;
    await vm.runInContext("window.syncTestRunCaseSnapshot('run-exec', 'tc-1')", ctx.context);
    assert.equal(ctx.context._modalHtml, null, 'does not prompt reset modal when only metadata changed');
    assert.equal(runExecuted.runData.metaSnapshot['tc-1'].precond, 'Updated precond');
    assert.equal(runExecuted.runData.metaSnapshot['tc-1'].data, 'user: new_qa');
    assert.equal(runExecuted.runData.results['tc-1'][0], 'pass', 'preserves recorded step result');
    assert.equal(runExecuted.runData.results['tc-1'].note, 'Passed on old data', 'preserves execution note');

    // 3. Quick-add captures metaSnapshot for newly added case
    ctx.context.document.querySelectorAll = (sel) => sel === '.quick-add-tc-cb:checked' ? [{ value: 'tc-2' }] : [];
    await vm.runInContext("window.confirmQuickAddTestCases('run-exec')", ctx.context);
    assert.deepEqual(
        JSON.parse(JSON.stringify(runExecuted.runData.metaSnapshot['tc-2'])),
        { precond: 'Logged in', data: 'bio: hello' },
        'confirmQuickAddTestCases captures metaSnapshot'
    );

    // 4. Re-run captures fresh metaSnapshot
    await vm.runInContext("window.rerunTestRun('run-exec')", ctx.context);
    const clonedRun = vm.runInContext("documents.find(d => d.id !== 'run-exec' && d.id !== 'run-unexec' && d.category === 'testrun')", ctx.context);
    assert.ok(clonedRun, 'rerunTestRun created a new run');
    assert.deepEqual(
        JSON.parse(JSON.stringify(clonedRun.runData.metaSnapshot['tc-1'])),
        { precond: 'Updated precond', data: 'user: new_qa' },
        'rerunTestRun captures metaSnapshot'
    );

    // 5. Auto-sync via saveDoc updates metaSnapshot on unexecuted runs without touching executed runs
    runUnexecuted.updatedAt = 1000;
    const mockEls = {
        'ed-title': { value: 'Login Flow', trim: () => 'Login Flow' },
        'ed-subfolder': { value: '', trim: () => '' },
        'ed-cat': { value: 'testcases' },
        'ed-status': { value: 'published' },
        'ed-tc-module': { value: '' },
        'ed-tc-precond': { value: 'Live Edited Precond' },
        'ed-tc-data': { value: 'user: live_qa' }
    };
    ctx.context.document.getElementById = (id) => mockEls[id] || null;
    ctx.context.document.querySelectorAll = (sel) => sel === '.tc-step-row' ? [{
        querySelector: (sub) => sub === '.tc-step-action' ? { value: 'Login', trim: () => 'Login' } : { value: 'Dashboard', trim: () => 'Dashboard' }
    }] : [];
    ctx.context.getEditorMarkdown = () => '';
    vm.runInContext("state.editingDoc = documents.find(d => d.id === 'tc-1');", ctx.context);
    await vm.runInContext("saveDoc()", ctx.context);

    assert.equal(runUnexecuted.runData.metaSnapshot['tc-1'].precond, 'Live Edited Precond', 'auto-syncs unexecuted run precond');
    assert.equal(runUnexecuted.runData.metaSnapshot['tc-1'].data, 'user: live_qa', 'auto-syncs unexecuted run test data');
    assert.notEqual(runUnexecuted.updatedAt, 1000, 'bumps updatedAt when metaSnapshot auto-syncs');
    assert.equal(runExecuted.runData.metaSnapshot['tc-1'].precond, 'Updated precond', 'executed run metaSnapshot stays frozen');

    // 6. syncAllTestRunCaseSnapshots handles metadata-only drift without clearing results
    runExecuted.runData.metaSnapshot['tc-1'] = { precond: 'Stale precond', data: 'user: stale' };
    ctx.context._modalHtml = null;
    await vm.runInContext("window.syncAllTestRunCaseSnapshots('run-exec')", ctx.context);
    assert.equal(ctx.context._modalHtml, null, 'syncAll does not prompt reset modal when only metadata drifted');
    assert.equal(runExecuted.runData.metaSnapshot['tc-1'].precond, 'Live Edited Precond');
    assert.equal(runExecuted.runData.results['tc-1'][0], 'pass', 'syncAll preserves step results on metadata-only drift');

    // 7. saveDoc for cat=testrun captures metaSnapshot alongside snapshot
    const runCreateEls = {
        'ed-title': { value: 'Saved Run', trim: () => 'Saved Run' },
        'ed-subfolder': { value: '', trim: () => '' },
        'ed-cat': { value: 'testrun' },
        'ed-status': { value: 'draft' },
        'ed-run-env': { value: 'Staging', trim: () => 'Staging' },
        'ed-run-regression': { checked: false }
    };
    ctx.context.document.getElementById = (id) => runCreateEls[id] || null;
    ctx.context.document.querySelectorAll = (sel) => sel === '.testrun-tc-cb:checked' ? [{ value: 'tc-1' }] : [];
    vm.runInContext("state.editingDoc = null;", ctx.context);
    await vm.runInContext("saveDoc()", ctx.context);
    const savedRun = vm.runInContext("documents.find(d => d.title === 'Saved Run')", ctx.context);
    assert.ok(savedRun, 'new testrun saved');
    assert.deepEqual(
        JSON.parse(JSON.stringify(savedRun.runData.metaSnapshot['tc-1'])),
        { precond: 'Live Edited Precond', data: 'user: live_qa' },
        'saveDoc(testrun) captures metaSnapshot'
    );
});
