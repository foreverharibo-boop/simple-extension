const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.CODEX_PRIMARY_RUNTIME_NODE_MODULES
    ? path.join(process.env.CODEX_PRIMARY_RUNTIME_NODE_MODULES, 'playwright') : 'playwright');

test('settings layout is idle when closed/backgrounded and refreshes affected units', async () => {
    const browser = await chromium.launch({ headless: true });
    try {
        const page = await browser.newPage({ viewport: { width: 900, height: 900 } });
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        await page.setContent(`<style>
            #rm_extensions_block { width: 700px; position:absolute; }
            .inline-drawer-content { display:none; }
            #rm_extensions_block.closed { display:none; }
        </style><div id="rm_extensions_block" class="closed"><div class="extensions_block">
            <div id="extensions_settings"></div><div id="extensions_settings2"></div>
        </div></div>`);
        await page.addStyleTag({ path: path.join(__dirname, '..', 'style.css') });
        await page.evaluate(() => {
            window.settings = {}; window.saves = 0; window.background = false;
            Object.defineProperty(document, 'hidden', { get: () => background });
            window.SillyTavern = { getContext: () => ({ extensionSettings: settings, saveSettingsDebounced: () => saves++ }) };
            window.makeUnit = (id, title) => {
                const node = document.createElement('div'); node.id = id;
                node.innerHTML = `<div class="inline-drawer"><div class="inline-drawer-toggle"><b>${title}</b></div><div class="inline-drawer-content"><input value="preserved"><div class="dynamic"></div></div></div>`;
                node.querySelector('.inline-drawer-toggle').onclick = () => {
                    const body = node.querySelector('.inline-drawer-content');
                    body.style.display = getComputedStyle(body).display === 'none' ? 'block' : 'none';
                };
                return node;
            };
            for (let i = 0; i < 20; i++) document.querySelector('#extensions_settings').append(makeUnit('unit' + i, 'Extension ' + i));
        });
        const source = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
        await page.addScriptTag({ content: source + '\nwindow.__layout = {state};' });
        await page.waitForTimeout(200);
        assert.equal(await page.evaluate(() => __layout.state.centerCount || 0), 0, 'closed drawer has no scheduled layout work');
        await page.evaluate(() => document.querySelector('#rm_extensions_block').classList.remove('closed'));
        await page.waitForTimeout(350);
        assert.equal(await page.locator('.se-native-unit > .se-fixed-extension-header').count(), 20);
        let count = await page.evaluate(() => __layout.state.centerCount);
        assert(count > 0);
        await page.waitForTimeout(700);
        assert.equal(await page.evaluate(() => __layout.state.centerCount), count, 'no idle loop or observer feedback');

        await page.locator('#unit3 > .se-fixed-extension-header').click();
        await page.waitForTimeout(400);
        assert.equal(await page.locator('#unit3 > .se-fixed-extension-header').getAttribute('aria-expanded'), 'true');
        assert.equal(await page.locator('#unit3 input').inputValue(), 'preserved');
        await page.evaluate(() => {
            window.checkedUnits = [];
            for (const unit of __layout.state.nativeUnits.values()) {
                const query = unit.element.querySelector.bind(unit.element);
                unit.element.querySelector = (...args) => { checkedUnits.push(unit.key); return query(...args); };
            }
            const body = document.querySelector('#unit3 .dynamic');
            for (let i = 0; i < 30; i++) body.textContent = 'updated ' + i;
        });
        await page.waitForTimeout(180);
        assert.deepEqual(await page.evaluate(() => [...new Set(checkedUnits)]), ['unit3'], 'unrelated units are not rescanned');
        count = await page.evaluate(() => __layout.state.centerCount);
        await page.waitForTimeout(300);
        assert.equal(await page.evaluate(() => __layout.state.centerCount), count);

        // A custom extension may open its panel via styles, without a click event.
        await page.evaluate(() => { document.querySelector('#unit4 .inline-drawer-content').style.display = 'block'; });
        await page.waitForTimeout(150);
        assert.equal(await page.locator('#unit4 > .se-fixed-extension-header').getAttribute('aria-expanded'), 'true');
        await page.evaluate(() => {
            background = true; document.dispatchEvent(new Event('visibilitychange'));
            document.querySelector('#unit4 .inline-drawer-content').style.display = 'none';
            document.querySelector('#extensions_settings').append(makeUnit('late', 'Late extension'));
        });
        count = await page.evaluate(() => __layout.state.centerCount);
        await page.waitForTimeout(400);
        assert.equal(await page.evaluate(() => __layout.state.centerCount), count);
        assert.equal(await page.locator('#simple-extension-ui #late').count(), 0);
        await page.evaluate(() => { background = false; document.dispatchEvent(new Event('visibilitychange')); });
        await page.waitForTimeout(400);
        assert.equal(await page.locator('#simple-extension-ui #late > .se-fixed-extension-header').count(), 1);
        assert.equal(await page.locator('#unit4 > .se-fixed-extension-header').getAttribute('aria-expanded'), 'false');
        assert.equal(await page.locator('#unit3 input').inputValue(), 'preserved');

        await page.evaluate(() => document.querySelector('#rm_extensions_block').classList.add('closed'));
        await page.waitForTimeout(100);
        count = await page.evaluate(() => __layout.state.centerCount);
        await page.evaluate(() => {
            document.querySelector('#unit3 .dynamic').textContent = 'while closed';
            window.dispatchEvent(new Event('resize'));
        });
        await page.waitForTimeout(300);
        assert.equal(await page.evaluate(() => __layout.state.centerCount), count);
        await page.evaluate(() => document.querySelector('#rm_extensions_block').classList.remove('closed'));
        await page.waitForTimeout(250);
        assert((await page.evaluate(() => __layout.state.centerCount)) > count);

        // Folder assignment, sorting and theme persist across re-renders.
        await page.evaluate(() => {
            const state = __layout.state;
            state.settings.folders = [{ id: 'keep', name: 'Keep', icon: '📁' }];
            state.settings.assignments.unit3 = 'keep'; state.settings.openFolders = ['keep'];
            state.settings.theme = 'dark-modern'; render(); saveSettings();
        });
        await page.waitForTimeout(250);
        assert.equal(await page.locator('.se-folder[data-folder-id="keep"] #unit3 input').inputValue(), 'preserved');
        assert.equal(await page.locator('.extensions_block').getAttribute('data-se-theme'), 'dark-modern');
        await page.locator('.se-folder-row').click();
        await page.waitForTimeout(150);
        assert.equal(await page.locator('.se-folder-row').getAttribute('aria-expanded'), 'false');
        await page.locator('.se-folder-row').click();
        await page.waitForTimeout(200);
        assert.equal(await page.locator('.se-folder-row').getAttribute('aria-expanded'), 'true');
        assert.deepEqual(await page.evaluate(() => settings.simple_extension.assignments), { unit3: 'keep' });
        await page.setViewportSize({ width: 390, height: 844 });
        await page.waitForTimeout(200);
        count = await page.evaluate(() => __layout.state.centerCount);
        await page.waitForTimeout(700);
        assert.equal(await page.evaluate(() => __layout.state.centerCount), count, 'resizing must settle without polling');
        assert.deepEqual(errors, []);
    } finally { await browser.close(); }
});
