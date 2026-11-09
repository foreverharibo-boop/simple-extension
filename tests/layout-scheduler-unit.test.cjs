const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

function fixture() {
    let next = 0;
    const timers = new Map(), events = {}, checks = [], observations = [];
    const attributes = { setProperty() {} };
    const doc = { hidden: false, addEventListener: (name, fn) => { events[name] = fn; } };
    const ancestor = { parentElement: null, addEventListener: (name, fn) => { events[name] = fn; } };
    const root = { visible: true, isConnected: true, parentElement: ancestor,
        getClientRects() { return this.visible ? [{}] : []; },
        closest: () => ancestor, addEventListener: (name, fn) => { events[name] = fn; },
    };
    class Observer {
        constructor(fn) { this.fn = fn; this.records = []; }
        observe(node, options) { observations.push({ node, options }); }
        disconnect() { this.records = []; }
        takeRecords() { return this.records.splice(0); }
    }
    const context = vm.createContext({ console, document: doc, MutationObserver: Observer,
        getComputedStyle: () => ({ visibility: 'visible' }),
        setTimeout: fn => { const id = ++next; timers.set(id, fn); return id; },
        clearTimeout: id => timers.delete(id),
        addEventListener: (name, fn) => { events[name] = fn; },
    });
    context.window = context;
    const source = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
    vm.runInContext(source.slice(0, source.lastIndexOf('if (!initialize()) {')) + '\nthis.api = {state, normalizeSoon, syncSoon, resumeLayoutWork};', context);
    const state = context.api.state;
    state.root = root; state.ui = { contains: () => true };
    state.settings = { folders: [] };
    const units = Array.from({ length: 20 }, (_, i) => {
        const unit = { key: 'unit' + i, title: 'Unit ' + i };
        unit.element = { nodeType: 1, dataset: { seNativeKey: unit.key }, style: attributes,
            getClientRects: () => [{}], closest: selector => selector === '.se-native-unit' ? unit.element : null };
        state.nativeUnits.set(unit.key, unit);
        return unit;
    });
    context.checks = checks;
    // Isolate scheduler behavior from geometry; browser tests cover actual DOM/CSS.
    vm.runInContext(`
        enforceCentering = () => { state.centerCount = (state.centerCount || 0) + 1; };
        findPrimaryToggle = () => null;
        ensureFixedHeader = markNativeContentShell = markCustomPanels = normalizeNativeDrawers = () => {};
        enforceContentBox = unit => checks.push(unit.key);
        forceHideCustomHeader = clampOverflowingDescendants = forceAlignToPill = equalizeClosedUnits = updateNativeOpenState = () => {};
        sweepListStrays = containStrayPanels = consolidateLegacyExtrasApi = () => {};
        registerNativeUnits = () => { state.registerCalls = (state.registerCalls || 0) + 1; return true; };
        render = () => { state.renderCalls = (state.renderCalls || 0) + 1; normalizeSoon(); };
    `, context);
    // Execute the production observer/event wiring itself, without building the UI.
    const start = source.indexOf('  state.layoutObserver = new MutationObserver((mutations) => {');
    const end = source.indexOf('\n  document.addEventListener("click",', start);
    vm.runInContext(source.slice(start, end), context);
    const flush = () => { const pending = [...timers.values()]; timers.clear(); pending.forEach(fn => fn()); };
    return { context, state, units, root, doc, checks, events, observations, timers, flush, api: context.api };
}

test('unit changes are batched and idle layout has no recurring timer', () => {
    const f = fixture();
    for (let i = 0; i < 40; i++) f.api.normalizeSoon(f.units[3]);
    assert.equal(f.timers.size, 1); f.flush();
    assert.deepEqual(f.checks, ['unit3']);
    assert.equal(f.timers.size, 0); f.flush();
    assert.equal(f.state.centerCount, 1);
});

test('DOM/text/style changes only mark their containing unit', () => {
    const f = fixture();
    f.state.layoutObserver.fn([{ type: 'attributes', target: f.units[4].element }, { type: 'characterData', target: { nodeType: 3, parentElement: f.units[4].element } }]);
    f.flush(); assert.deepEqual(f.checks, ['unit4']);
    const options = f.observations.find(o => o.node === f.root).options;
    assert(options.characterData && options.subtree);
    assert(options.attributeFilter.includes('style'));
});

test('closed drawer and hidden document defer layout and late extension registration', () => {
    const f = fixture();
    f.api.normalizeSoon(f.units[2]);
    f.root.visible = false; f.state.visibilityObserver.fn();
    assert.equal(f.timers.size, 0);
    f.api.syncSoon(); f.api.normalizeSoon(); f.flush();
    assert.equal(f.checks.length, 0); assert.equal(f.state.syncPending, true);
    f.root.visible = true; f.doc.hidden = true; f.events.visibilitychange();
    assert.equal(f.timers.size, 0);
    f.doc.hidden = false; f.events.visibilitychange(); f.flush(); f.flush();
    assert.equal(f.state.registerCalls, 1); assert.equal(f.state.renderCalls, 1);
    assert.equal(new Set(f.checks).size, 20);
    assert.equal(f.state.syncPending, false); assert.equal(f.timers.size, 0);
});

test('pending external records survive observer suspension and resume/resize refresh all units', () => {
    const f = fixture();
    f.api.normalizeSoon(f.units[0]);
    f.state.layoutObserver.records.push({ type: 'childList', target: f.units[1].element });
    f.flush(); assert.deepEqual(f.checks, ['unit0', 'unit1']);
    f.checks.length = 0; f.events.resize(); f.flush();
    assert.equal(f.checks.length, 20);
    assert.equal(f.timers.size, 0);
    f.doc.hidden = true; f.events.visibilitychange();
    f.events.transitionend({ target: f.units[0].element });
    assert.equal(f.timers.size, 0, 'animation settling must not run in background');
});
