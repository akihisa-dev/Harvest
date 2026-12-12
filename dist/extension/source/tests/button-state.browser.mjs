import {startServer, pagesForFile} from "./support/browser.mjs";
import {serveExtension} from "./support/extension-files.mjs";
import {redPng} from "./animation-fixtures.mjs";
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {resolve, sep} from 'node:path';

const openPage = pagesForFile();

test('ボタンのラベルと処理中表示、チェックと中間状態は同じ要素で遷移する', async (t) => {
  const base = resolve('dist/extension');
  const css = await readFile(new URL('../app/style.css', import.meta.url), 'utf8');
  const server = await startServer(t, async (req, res) => {
    if (req.url === '/') {
      res.setHeader('content-type', 'text/html');
      res.end(`<style>${css}</style><button id="scan">解析</button><button id="export">保存</button><input type="checkbox" id="check">`);
      return;
    }
    try {
      const path = resolve(base, '.' + req.url);
      if (!path.startsWith(base + sep)) throw Error();
      res.setHeader('content-type', 'text/javascript');
      res.end(await readFile(path));
    } catch {
      res.writeHead(404).end();
    }
  });

  const page = await openPage(t);
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.evaluate(async () => {
    const {setButtonLabel} = await import('/app/panel/button-state.js');
    window.setButtonLabel = setButtonLabel;
    setButtonLabel(document.querySelector('#scan'), '解析');
    setButtonLabel(document.querySelector('#export'), '保存');
    window.label = document.querySelector('#scan .button-label');
  });
  await page.waitForTimeout(220);
  await page.locator('#scan').evaluate(e => {
    e.dataset.scanning = 'true';
    e.setAttribute('aria-label', '停止');
    window.setButtonLabel(e, '停止');
    getComputedStyle(e).opacity;
    e.getAnimations({subtree: true}).forEach(a => {
      a.pause();
      a.currentTime = 50;
    });
  });
  const state = await page.evaluate(() => ({
    same: window.label === document.querySelector('#scan .button-label'),
    text: document.querySelector('#scan').textContent,
    label: Number(getComputedStyle(window.label).opacity),
    spinner: getComputedStyle(document.querySelector('#scan'), '::before').content
  }));
  assert.equal(state.same, true);
  assert.equal(state.text, '停止');
  assert.ok(state.label > 0 && state.label < 1);
  assert.equal(state.spinner, 'none', '停止ラベルを読み込みリングで隠さない');
  await page.locator('#export').evaluate(e => {
    window.setButtonLabel(e, '再試行');
    e.getAnimations({subtree: true}).forEach(a => {
      a.pause();
      a.currentTime = 50;
    });
  });
  const mid = await page.locator('#export .button-label').evaluate(e => Number(getComputedStyle(e).opacity));
  assert.ok(mid > 0 && mid < 1);
  const connected = await page.locator('#export').evaluate(e => {
    window.setButtonLabel(e, '保存完了');
    return e.textContent;
  });
  assert.equal(connected, '保存完了');
  for (const time of [0, 5, 20, 50]) {
    const interrupted = await page.evaluate(time => {
      const button = document.createElement('button');
      document.body.append(button);
      window.setButtonLabel(button, 'A');
      window.setButtonLabel(button, 'B');
      const animations = button.getAnimations({subtree: true});
      animations.forEach(animation => {
        animation.pause();
        animation.currentTime = time;
      });
      const previous = button.querySelector('.button-label-previous'), current = button.querySelector('.button-label');
      const before = [Number(getComputedStyle(previous).opacity), Number(getComputedStyle(current).opacity)];
      for (const text of ['C', 'D', 'E']) window.setButtonLabel(button, text);
      const after = [Number(getComputedStyle(previous).opacity), Number(getComputedStyle(current).opacity)];
      const result = {
        before,
        after,
        outgoing: previous.dataset.label,
        current: button.textContent,
        layers: button.children.length,
        animations: button.getAnimations({subtree: true}).length
      };
      animations.forEach(animation => animation.finish());
      window.lastInterrupted = button;
      return result;
    }, time);
    assert.deepEqual(interrupted.before, interrupted.after);
    assert.equal(interrupted.outgoing, 'A');
    assert.equal(interrupted.current, 'E');
    assert.equal(interrupted.layers, 2);
    assert.equal(interrupted.animations, 2);
    const completed = await page.evaluate(() => {
      const button = window.lastInterrupted, current = button.querySelector('.button-label');
      const result = {
        text: button.textContent,
        opacity: getComputedStyle(current).opacity,
        old: button.querySelector('.button-label-previous').dataset.label
      };
      button.remove();
      return result;
    });
    assert.deepEqual(completed, {text: 'E', opacity: '1', old: undefined});
  }
  await page.locator('#check').evaluate(e => { e.checked = true; });
  await page.waitForTimeout(260);
  await page.locator('#check').evaluate(e => {
    e.indeterminate = true;
    getComputedStyle(e, '::before').opacity;
    getComputedStyle(e, '::after').opacity;
    e.getAnimations({subtree: true}).forEach(a => {
      a.pause();
      a.currentTime = 50;
    });
  });
  const marks = await page.locator('#check').evaluate(e => [Number(getComputedStyle(e, '::before').opacity), Number(getComputedStyle(e, '::after').opacity)]);
  assert.ok(marks.every(x => x > 0 && x < 1), JSON.stringify({
    marks,
    animations: await page.locator('#check').evaluate(e => e.getAnimations({subtree: true}).map(a => ({time: a.currentTime, state: a.playState, frames: a.effect.getKeyframes()})))
  }));
  await page.emulateMedia({reducedMotion: 'reduce'});
  await page.locator('#export').evaluate(e => window.setButtonLabel(e, '保存'));
  assert.equal(await page.locator('#export .button-label').evaluate(e => e.getAnimations().length), 0);
});

test("Enterを押し続けてもURL欄の表示、収集、解析、保存を一度だけ実行する", async t => {
  const {url} = await serveExtension(t), page = await openPage(t, {reducedMotion: "reduce"});
  await page.addInitScript(() => {
    const tab = {id: 1, url: "https://reader.test/book"};
    window.saves = [];
    window.injections = 0;
    window.scans = 0;
    window.chrome = {
      i18n: {getUILanguage: () => "ja"},
      runtime: {onConnect: {addListener() {}}},
      tabs: {query: async () => [tab], get: async () => tab, onRemoved: {addListener() {}, removeListener() {}}},
      scripting: {executeScript: async ({func}) => {
        if (func.name === "captureCollectionLinks") {
          window.injections++;
          return [{result: true}];
        }
        window.scans++;
        await new Promise(resolve => { window.resume = resolve; });
        return [{result: {url: tab.url, title: "Book", images: ["https://images.test/001.png", "https://images.test/002.png"]}}];
      }},
      downloads: {
        download: async ({filename}) => window.saves.push(filename),
        search: async ({id}) => [{id, state: "complete"}],
        onChanged: {addListener() {}, removeListener() {}},
      },
    };
  });
  await page.route("https://images.test/**", route => route.fulfill({
    contentType: "image/png", body: redPng, headers: {"access-control-allow-origin": "*"},
  }));
  await page.goto(url);
  const down = () => page.keyboard.down("Enter"), up = () => page.keyboard.up("Enter");
  await page.locator("#source-drop").focus();
  await down(); await down(); await up();
  assert.equal(await page.evaluate(() => document.activeElement.id), "source-url");
  assert.equal(await page.evaluate(() => window.scans), 0);
  const collect = page.locator("#collection-toggle");
  await collect.focus();
  await down(); await down(); await down(); await up();
  assert.equal(await collect.getAttribute("aria-pressed"), "true");
  assert.equal(await page.evaluate(() => window.injections), 1);
  await collect.press("Space");
  assert.equal(await collect.getAttribute("aria-pressed"), "false");
  const scan = page.locator("#scan");
  const finishScan = async () => {
    await page.evaluate(() => { window.resume(); delete window.resume; });
    await page.waitForFunction(() => document.querySelector("#scan").dataset.scanning === "false");
  };
  await scan.focus();
  await down();
  await page.waitForFunction(() => window.resume);
  await down(); await up();
  await finishScan();
  assert.equal(await page.locator("#images > li").count(), 2);
  await scan.press("Enter");
  await page.waitForFunction(() => window.resume);
  await scan.press("Enter");
  await finishScan();
  assert.match(await page.locator("#status").textContent(), /解析を終了/, "押し直せば解析を中止できる");
  await page.locator("#export-format-pdf").check();
  const save = page.locator("#export");
  const finishSave = () => page.waitForFunction(() => document.querySelector("#export").dataset.saving === "false");
  await save.focus();
  for (let index = 0; index < 3; index++) {
    await down();
    await finishSave();
    assert.deepEqual(await page.evaluate(() => window.saves), ["Book.pdf"]);
  }
  await up();
  await save.press("Enter");
  await finishSave();
  await save.click();
  await finishSave();
  assert.deepEqual(await page.evaluate(() => window.saves), ["Book.pdf", "Book.pdf", "Book.pdf"]);
});

for (const reducedMotion of ["no-preference", "reduce"]) test(`表示切替は長押しで戻らず画像送り・拡大・並べ替えは反復できる (${reducedMotion})`, async t => {
  const {url} = await serveExtension(t), page = await openPage(t, {reducedMotion});
  await page.addInitScript(() => {
    const tab = {id: 1, url: "https://reader.test/book"};
    const images = [1, 2, 3, 4].map(i => "https://images.test/pages/" + i + ".png");
    localStorage.setItem("harvest.includeSourcePage", "false");
    window.chrome = {
      i18n: {getUILanguage: () => "ja"}, runtime: {onConnect: {addListener() {}}},
      tabs: {query: async () => [tab], get: async () => tab, onRemoved: {addListener() {}, removeListener() {}}},
      scripting: {executeScript: async () => [{result: {url: tab.url, title: "Book", images}}]},
    };
  });
  await page.route("https://images.test/**", route => route.fulfill({contentType: "image/png", body: redPng}));
  await page.goto(url);
  await page.locator("#scan").click();
  await page.waitForFunction(() => document.querySelector("#scan").dataset.scanning === "false");
  async function hold(control, key = "Enter") {
    await control.focus();
    await page.keyboard.down(key);
    await page.keyboard.down(key);
    await page.keyboard.up(key);
  }
  for (const selector of ["#all-visibility", "#groups button", "#viewer-toggle"]) {
    const button = page.locator(selector), viewer = selector === "#viewer-toggle";
    await hold(button);
    assert.equal(await button.getAttribute("aria-pressed"), String(viewer), selector);
    if (viewer) {
      await hold(page.locator("#viewer-next"));
      assert.equal(await page.locator("#viewer-position").textContent(), "3 / 4");
      await hold(page.locator("#viewer-zoom-in"));
      assert.equal(await page.locator("#viewer-zoom-reset").textContent(), "156%");
    } else assert.equal(await page.locator("#images > li").count(), 0);
    await button.press("Enter");
    assert.equal(await button.getAttribute("aria-pressed"), String(!viewer), selector);
  }
  const rows = page.locator("#images > li"), first = await rows.first().getAttribute("data-focus-url");
  await page.keyboard.down("Alt");
  await hold(rows.first(), "ArrowDown");
  await page.keyboard.up("Alt");
  assert.equal(await rows.nth(2).getAttribute("data-focus-url"), first);
});
