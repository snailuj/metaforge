#!/usr/bin/env node
/*
 * Behaviour checks for marking.html, one per rule in STAGE5.md's state tables.
 * Serves the page over http (storage under file:// is unreliable) and swaps in
 * a fake `claude.use("db")` where a check needs a store.
 *
 *   node analysis/judge-score/stage5/test_marking_page.cjs [--only name] [--shots dir]
 *
 * Prints "PASS name" or "FAIL name: why" per check; exit 1 on any FAIL.
 * Needs Playwright (NODE_PATH or /opt/node-tools) and axe-core (AXE_PATH).
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const PW = process.env.PLAYWRIGHT_PATH || '/opt/node-tools/node_modules/playwright';
const AXE = process.env.AXE_PATH || '/tmp/s5node/node_modules/axe-core/axe.min.js';
const { chromium } = require(PW);
const { findJunk, serveDir } = require(path.join(os.homedir(),
  'projects/dotfiles/claude/skills/ux-floor/scripts/junk-text.cjs'));

const HERE = __dirname;
const args = process.argv.slice(2);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : null;
const shots = args.includes('--shots') ? args[args.indexOf('--shots') + 1] : null;
const PAIRS = JSON.parse(fs.readFileSync(path.join(HERE, 'marking.html'), 'utf8')
  .match(/<script type="application\/json" id="pairs-data">([\s\S]*?)<\/script>/)[1]);
const N = PAIRS.length;
const pageErrors = [];

// Runs in the page before its own script: a store kept in localStorage under
// "fake-db" so it survives reloads, with delays and failures set by `cfg`.
function fakeStore(cfg) {
  const F = window.__fake = { writes: [], inflight: {}, maxInflight: 0, cfg,
    store: JSON.parse(localStorage.getItem('fake-db') || '{}'), listeners: [] };
  const later = (ms) => new Promise((r) => setTimeout(r, ms));
  const snap = (fromCache) => {
    const docs = fromCache ? [] : Object.keys(F.store).sort().map((id) => ({
      id, exists: true, data: () => Object.freeze({ ...F.store[id] }),
      metadata: { fromCache: false, hasPendingWrites: false } }));
    return { docs, size: docs.length, empty: !docs.length, docChanges: () => [],
      metadata: { fromCache, hasPendingWrites: false } };
  };
  window.__fakePush = (id, data) => {
    F.store[id] = data;
    localStorage.setItem('fake-db', JSON.stringify(F.store));
    F.listeners.forEach((next) => next(snap(false)));
  };
  const db = {
    collection: () => ({
      onSnapshot(next, error) {
        F.listeners.push(next);
        if (cfg.cachedFirst) setTimeout(() => next(snap(true)), 10);
        setTimeout(() => (cfg.readError ? error({ code: 'unavailable', message: 'fake' })
          : next(snap(false))), cfg.readDelay);
        return () => {};
      },
    }),
    doc: (p) => {
      const id = p.split('/')[1];
      return {
        async set(data) {
          F.inflight[id] = (F.inflight[id] || 0) + 1;
          F.maxInflight = Math.max(F.maxInflight, F.inflight[id]);
          await later(cfg.writeDelay);
          F.inflight[id] -= 1;
          if (cfg.failWrites > 0) { cfg.failWrites -= 1; throw { code: 'unavailable', message: 'fake' }; }
          F.store[id] = { ...data };
          F.writes.push({ id, ...data });
          localStorage.setItem('fake-db', JSON.stringify(F.store));
        },
      };
    },
  };
  window.claude = { use: (name) => later(cfg.useDelay).then(() => (name === 'db' && !cfg.noStore ? db : null)) };
}

const DEFAULTS = { useDelay: 30, readDelay: 80, writeDelay: 20, failWrites: 0 };

async function open(browser, url, { store, timeoutMs, width = 1440, scheme = 'light', seed } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 2,
    colorScheme: scheme });
  if (timeoutMs) await ctx.addInitScript((ms) => { window.__stage5TimeoutMs = ms; }, timeoutMs);
  if (seed) await ctx.addInitScript((s) => { if (!localStorage.getItem('fake-db')) localStorage.setItem('fake-db', JSON.stringify(s)); }, seed);
  if (store) await ctx.addInitScript(fakeStore, { ...DEFAULTS, ...store });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  await page.goto(url);
  return { ctx, page };
}

const text = (page, sel) => page.locator(sel).innerText();
const ready = (page) => page.waitForFunction(() => !document.getElementById('live').disabled);
const pos = async (page) => (await text(page, '#position')).trim();
const at = (i) => `${i} of ${N}`;
function assert(cond, why) { if (!cond) throw new Error(why); }

async function axeClean(page, label) {
  await page.addScriptTag({ path: AXE });
  const res = await page.evaluate(async () => (await window.axe.run(document)).violations
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`));
  assert(res.length === 0, `${label} axe: ${res.join('; ')}`);
  const junk = await findJunk(page);
  assert(junk.length === 0, `${label} junk: ${JSON.stringify(junk)}`);
}

const checks = {
  // Saving off: no store, marks stay in this browser and a revisit resumes.
  async 'no-store-saves-locally-and-resumes'(b, url) {
    const { ctx, page } = await open(b, url, { store: { noStore: true } });
    await ready(page);
    assert(/Saving is off/.test(await text(page, '#save-alert')), 'no saving-off notice');
    await page.click('#live'); await page.click('#dead'); await page.click('#live');
    assert(await pos(page) === at(4), `after 3 marks at ${await pos(page)}`);
    await page.reload(); await ready(page);
    assert(await pos(page) === at(4), `resumed at ${await pos(page)}`);
    assert(/3 marked/.test(await text(page, '#marked-count')), 'marked count');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#download')]);
    const got = JSON.parse(fs.readFileSync(await dl.path(), 'utf8'));
    assert(got.length === 3 && got.every((m) => m.pair_id && /^(live|dead)$/.test(m.mark) && !isNaN(Date.parse(m.at))),
      `download ${JSON.stringify(got)}`);
    assert(got.find((m) => m.pair_id === PAIRS[1].pair_id).mark === 'dead', 'second mark not dead');
    await ctx.close();
  },

  // Edits wait for the first full read; a cached empty view is not trusted.
  async 'store-locks-until-full-read-then-resumes'(b, url) {
    const seed = Object.fromEntries(PAIRS.slice(0, 5).map((p) => [p.pair_id,
      { pair_id: p.pair_id, mark: 'live', at: '2026-12-28T03:00:00.000Z' }]));
    const { ctx, page } = await open(b, url, { store: { cachedFirst: true, readDelay: 900 }, seed });
    await page.waitForTimeout(300);
    assert(await page.locator('#live').isDisabled(), 'Live enabled before the full read');
    await page.keyboard.press('l');
    await ready(page);
    assert(await pos(page) === at(6), `resumed at ${await pos(page)}`);
    assert(await page.evaluate(() => window.__fake.writes.length) === 0, 'wrote during load');
    assert(/Saving is on/.test(await text(page, '#save-state')), 'no saving-on status');
    await ctx.close();
  },

  // One write per change, one at a time per document, latest value wins.
  async 'store-writes-once-per-change-one-at-a-time'(b, url) {
    const { ctx, page } = await open(b, url, { store: { writeDelay: 400 } });
    await ready(page);
    const id = PAIRS[0].pair_id;
    await page.click('#live');           // write 1 starts
    await page.click('#back');
    await page.click('#live');           // same answer: no write
    await page.click('#back');
    await page.click('#dead');           // changes while write 1 is in flight
    await page.waitForFunction(() => document.getElementById('save-state').innerText.includes('Your marks are saved'), null, { timeout: 5000 });
    const f = await page.evaluate(() => window.__fake);
    const mine = f.writes.filter((w) => w.id === id).map((w) => w.mark);
    assert(JSON.stringify(mine) === '["live","dead"]', `writes ${JSON.stringify(mine)}`);
    assert(f.maxInflight === 1, `max in flight ${f.maxInflight}`);
    assert(f.store[id].mark === 'dead' && f.store[id].pair_id === id && f.store[id].at, 'stored record');
    assert(Object.keys(f.store[id]).sort().join() === 'at,mark,pair_id', `fields ${Object.keys(f.store[id])}`);
    // The same answer again after its write has landed sends nothing.
    await page.click('#back');
    await page.click('#dead');
    await page.waitForTimeout(900);
    const again = await page.evaluate(() => window.__fake.writes.length);
    assert(again === 2, `repeat of a saved answer wrote again (${again} writes)`);
    await ctx.close();
  },

  // Late store: marks made while saving was off are kept and sent, newer wins.
  async 'late-store-merges-local-marks'(b, url) {
    const p2 = PAIRS[1].pair_id;
    const seed = { [p2]: { pair_id: p2, mark: 'dead', at: '2099-01-01T00:00:00.000Z' } };
    const { ctx, page } = await open(b, url, { store: { readDelay: 1500 }, timeoutMs: 300, seed });
    await ready(page);
    assert(/Saving is off|reach/.test(await text(page, '#save-alert')), 'no notice after the timer');
    await page.click('#live');           // pair 1, local only
    await page.waitForFunction(() => document.getElementById('save-state').innerText.includes('Saving is on'), null, { timeout: 5000 });
    await page.waitForFunction((id) => window.__fake.store[id], PAIRS[0].pair_id, { timeout: 3000 });
    assert(await pos(page) === at(2), `moved to ${await pos(page)}`);
    assert(/Your mark: dead/.test(await text(page, '#current-mark')), 'remote mark not shown');
    assert(await page.locator('#save-alert').innerText() === '', 'alert left on');
    await ctx.close();
  },

  // A failed write is announced with a recovery that works.
  async 'failed-write-alerts-and-retries'(b, url) {
    const { ctx, page } = await open(b, url, { store: { failWrites: 1 } });
    await ready(page);
    await page.click('#live');
    await page.waitForSelector('#retry:not([hidden])');
    assert(/did not save online/.test(await text(page, '#save-alert')), 'no failure alert');
    await page.click('#retry');
    await page.waitForFunction(() => document.getElementById('save-state').innerText.includes('Your marks are saved'));
    assert(await page.locator('#save-alert').innerText() === '', 'alert stays after retry');
    assert(await page.evaluate(() => window.__fake.writes.length) === 1, 'retry did not write');
    await ctx.close();
  },

  // Keys: L and D mark, arrows move, modified keys are left to the browser.
  async 'keyboard-and-moves'(b, url) {
    const { ctx, page } = await open(b, url, { store: { noStore: true } });
    await ready(page);
    assert(await page.locator('#back').isDisabled(), 'Back enabled on pair 1');
    assert(await page.locator('#next').isHidden(), 'Next shown before a mark');
    await page.keyboard.press('Control+d');
    await page.keyboard.press('Alt+l');
    assert(await pos(page) === at(1), 'modified key marked');
    await page.keyboard.press('ArrowRight');
    assert(await pos(page) === at(1), 'ArrowRight skipped an unmarked pair');
    await page.keyboard.press('l');
    assert(await pos(page) === at(2), 'L did not move on');
    await page.keyboard.press('ArrowLeft');
    assert(await pos(page) === at(1) && /Your mark: live/.test(await text(page, '#current-mark')), 'back lost the mark');
    assert(await page.getAttribute('#live', 'aria-pressed') === 'true', 'Live not pressed');
    assert(await page.getAttribute('#dead', 'aria-pressed') === 'false', 'Dead pressed');
    await page.keyboard.press('ArrowRight');
    assert(await pos(page) === at(2), 'Next on a marked pair');
    await page.keyboard.press('D');
    assert(await pos(page) === at(3), 'D did not move on');
    await ctx.close();
  },

  // Sixty marks reach Done; Back from Done is pair 60.
  async 'done-after-sixty'(b, url) {
    const { ctx, page } = await open(b, url, { store: { noStore: true } });
    await ready(page);
    for (let i = 0; i < N; i += 1) await page.keyboard.press(i % 3 ? 'd' : 'l');
    assert(await page.locator('#done-view').isVisible(), 'no done view');
    assert(await page.evaluate(() => document.activeElement.id) === 'done-heading', 'focus not on done heading');
    assert(await page.locator('#pair-view').isHidden(), 'pair still shown');
    await page.keyboard.press('l');
    assert(await page.locator('#done-view').isVisible(), 'L on Done did something');
    await page.click('#done-back');
    assert(await pos(page) === at(N), `back from done at ${await pos(page)}`);
    await page.click('#next');
    await page.click('#review');
    assert(await pos(page) === at(1), 'Look over my marks did not open pair 1');
    await ctx.close();
  },

  // A mark from another device shows on the pair in view.
  async 'mark-from-elsewhere-shows'(b, url) {
    const { ctx, page } = await open(b, url, { store: {} });
    await ready(page);
    const id = PAIRS[0].pair_id;
    await page.evaluate((i) => window.__fakePush(i, { pair_id: i, mark: 'dead', at: '2099-01-01T00:00:00.000Z' }), id);
    await page.waitForFunction(() => document.getElementById('dead').getAttribute('aria-pressed') === 'true');
    assert(/Your mark: dead/.test(await text(page, '#current-mark')), 'remote mark text');
    assert(await page.evaluate(() => window.__fake.writes.length) === 0, 'echoed a write');
    await ctx.close();
  },

  // Step meanings open on demand and close on a second press.
  async 'step-meaning-toggles'(b, url) {
    const { ctx, page } = await open(b, url, { store: { noStore: true } });
    await ready(page);
    const step = page.locator('#path button.step').first();
    assert(await step.getAttribute('aria-expanded') === 'false', 'step open at start');
    await step.click();
    assert(await step.getAttribute('aria-expanded') === 'true', 'step did not open');
    const panel = page.locator('#' + await step.getAttribute('aria-controls'));
    assert(await panel.isVisible() && (await panel.innerText()).length > 3, 'meaning not shown');
    await step.click();
    assert(await panel.isHidden(), 'step did not close');
    await ctx.close();
  },

  // Floor: no audit violations or junk, light and dark, in every visible state.
  async 'audit-every-state'(b, url) {
    for (const scheme of ['light', 'dark']) {
      let { ctx, page } = await open(b, url, { store: { readDelay: 60000 }, scheme });
      await axeClean(page, `${scheme} loading`);
      await ctx.close();
      ({ ctx, page } = await open(b, url, { store: { failWrites: 1 }, scheme }));
      await ready(page);
      await axeClean(page, `${scheme} unmarked`);
      await page.locator('#path button.step').first().click();
      await axeClean(page, `${scheme} step open`);
      await page.click('#live');
      await page.waitForSelector('#retry:not([hidden])');
      await page.click('#back');
      await axeClean(page, `${scheme} marked + failed`);
      await ctx.close();
      ({ ctx, page } = await open(b, url, { store: { noStore: true }, scheme }));
      await ready(page);
      await axeClean(page, `${scheme} saving off`);
      for (let i = 0; i < N; i += 1) await page.keyboard.press('d');
      await axeClean(page, `${scheme} done`);
      await ctx.close();
    }
  },

  // Floor: 44px targets, no sideways scroll at 390 px or at 200% zoom, focus ring shows.
  async 'layout-targets-and-focus'(b, url) {
    for (const width of [390, 720, 1440]) {
      const { ctx, page } = await open(b, url, { store: { noStore: true }, width });
      await ready(page);
      await page.locator('#path button.step').first().click();
      const bad = await page.evaluate(() => [...document.querySelectorAll('button')]
        .filter((el) => el.offsetParent)
        .map((el) => { const r = el.getBoundingClientRect(); return [el.id || el.textContent.trim(), r.width, r.height]; })
        .filter(([, w, h]) => w < 44 || h < 44));
      assert(bad.length === 0, `${width}px small targets ${JSON.stringify(bad)}`);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert(over <= 0, `${width}px scrolls sideways by ${over}`);
      await page.keyboard.press('Tab');
      const ring = await page.evaluate(() => { const s = getComputedStyle(document.activeElement); return [s.outlineStyle, parseFloat(s.outlineWidth)]; });
      assert(ring[0] !== 'none' && ring[1] >= 2, `${width}px focus ring ${ring}`);
      await ctx.close();
    }
  },
};

async function screenshots(b, url, dir) {
  fs.mkdirSync(dir, { recursive: true });
  for (const [width, h] of [[390, 844], [1440, 900]]) {
    for (const scheme of ['light', 'dark']) {
      const { ctx, page } = await open(b, url, { store: {}, width, scheme });
      await page.setViewportSize({ width, height: h });
      await ready(page);
      await page.screenshot({ path: path.join(dir, `pair-${width}-${scheme}.png`) });
      await page.keyboard.press('l');
      await page.keyboard.press('ArrowLeft');
      await page.locator('#path button.step').nth(1).click();
      await page.screenshot({ path: path.join(dir, `marked-${width}-${scheme}.png`) });
      await ctx.close();
    }
    const { ctx, page } = await open(b, url, { store: { noStore: true }, width });
    await page.setViewportSize({ width, height: h });
    await ready(page);
    await page.screenshot({ path: path.join(dir, `saving-off-${width}.png`) });
    for (let i = 0; i < N; i += 1) await page.keyboard.press('l');
    await page.waitForTimeout(400);  // let the progress bar settle
    await page.screenshot({ path: path.join(dir, `done-${width}.png`) });
    await ctx.close();
  }
}

(async () => {
  const server = await serveDir(HERE);
  const url = `${server.url}/marking.html`;
  const browser = await chromium.launch();
  let failed = 0;
  for (const [name, fn] of Object.entries(checks)) {
    if (only && name !== only) continue;
    pageErrors.length = 0;
    try {
      await fn(browser, url);
      assert(pageErrors.length === 0, `page error: ${pageErrors[0]}`);
      console.log(`PASS ${name}`);
    }
    catch (e) { failed += 1; console.log(`FAIL ${name}: ${e.message.split('\n')[0]}`); }
  }
  if (shots) await screenshots(browser, url, shots);
  await browser.close();
  server.close();
  process.exit(failed ? 1 : 0);
})();
