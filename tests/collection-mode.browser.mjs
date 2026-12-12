import {launchBrowser} from "./support/browser.mjs";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";

test("removed collection links lose their marker in a real DOM", async (t) => {
  const moduleSource = await readFile(new URL("../dist/extension/app/content/collection-mode.js", import.meta.url), "utf8");
  const browser = await launchBrowser(t);
  const page = await browser.newPage();
  await page.setContent('<a id="target" href="https://example.test/target">Target</a><a id="keyboard" href="https://example.test/keyboard">Keyboard</a>');
  await page.evaluate(async source => {
    window.collectionMessages = [];
    window.syntheticClickResults = [];
    const port = {
      onMessage: {addListener(listener) { window.sendCollectionMessage = listener; } },
      onDisconnect: {addListener() {} },
      postMessage(message) { window.collectionMessages.push(message); },
    };
    Object.defineProperty(window, "chrome", {configurable: true, value: {runtime: {connect: () => port}}});
    const moduleUrl = URL.createObjectURL(new Blob([source], {type: "text/javascript"}));
    try {
      const {captureCollectionLinks} = await import(moduleUrl);
      captureCollectionLinks("test-session");
    } finally {
      URL.revokeObjectURL(moduleUrl);
    }
    const target = document.querySelector("#target");
    target.addEventListener("click", event => {
      window.syntheticClickResults.push({trusted: event.isTrusted, prevented: event.defaultPrevented});
      if (!event.isTrusted) event.preventDefault();
    });
    target.click();
    target.dispatchEvent(new MouseEvent("click", {bubbles: true, cancelable: true, view: window}));
  }, moduleSource);
  assert.deepEqual(await page.evaluate(() => window.collectionMessages), [], "synthetic clicks do not reach the extension");
  assert.deepEqual(await page.evaluate(() => window.syntheticClickResults), [
    {trusted: false, prevented: false},
    {trusted: false, prevented: false},
  ], "synthetic clicks retain normal page handling");

  await page.locator("#target").click();
  assert.deepEqual(await page.evaluate(() => window.collectionMessages), [{url: "https://example.test/target"}], "trusted input reaches the extension");
  await page.locator("#keyboard").focus();
  await page.keyboard.press("Enter");
  assert.deepEqual(await page.evaluate(() => window.collectionMessages), [
    {url: "https://example.test/target"},
    {url: "https://example.test/keyboard"},
  ], "a keyboard-generated trusted click reaches the extension");
  await page.evaluate(() => window.sendCollectionMessage({busy: false, pdfUrl: "https://example.test/target", canExport: true}));
  assert.equal(await page.locator('div[aria-hidden="true"]').count(), 2);

  await page.evaluate(() => {
    window.removedCollectionLink = document.querySelector("#target");
    window.removedCollectionLink.remove();
  });
  await page.waitForFunction(() => document.querySelectorAll('div[aria-hidden="true"]').length === 1);
  await page.evaluate(() => {
    document.body.append(window.removedCollectionLink);
    window.sendCollectionMessage({pdfUrl: "https://example.test/target"});
  });
  assert.equal(await page.locator('div[aria-hidden="true"]').count(), 1, "stale link state is not restored");

  await page.locator("#target").click();
  await page.evaluate(() => window.sendCollectionMessage({pdfUrl: "https://example.test/target"}));
  assert.equal(await page.locator('div[aria-hidden="true"]').count(), 2, "a new click can mark the link again");
});

test("href changes clear old collection markers and reject stale results in a real DOM", async (t) => {
  const moduleSource = await readFile(new URL("../dist/extension/app/content/collection-mode.js", import.meta.url), "utf8");
  const browser = await launchBrowser(t);
  const page = await browser.newPage();
  await page.setContent('<a id="target" href="https://example.test/a">Target</a>');
  await page.evaluate(async source => {
    const port = {
      onMessage: {addListener(listener) { window.sendCollectionMessage = listener; } },
      onDisconnect: {addListener() {} },
      postMessage() {},
    };
    Object.defineProperty(window, "chrome", {configurable: true, value: {runtime: {connect: () => port}}});
    const moduleUrl = URL.createObjectURL(new Blob([source], {type: "text/javascript"}));
    try {
      const {captureCollectionLinks} = await import(moduleUrl);
      captureCollectionLinks("test-session");
    } finally {
      URL.revokeObjectURL(moduleUrl);
    }
  }, moduleSource);

  const target = page.locator("#target");
  await target.click();
  await page.evaluate(() => window.sendCollectionMessage({busy: false, pdfUrl: "https://example.test/a", canExport: true}));
  assert.equal(await page.locator('div[aria-hidden="true"]').count(), 2);

  await target.evaluate(element => element.setAttribute("href", "https://example.test:443/a"));
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
  assert.equal(await page.locator('div[aria-hidden="true"]').count(), 2, "equivalent URLs retain their marker");

  await target.evaluate(element => element.setAttribute("href", "https://example.test/b"));
  await page.waitForFunction(() => document.querySelectorAll('div[aria-hidden="true"]').length === 1);
  await page.evaluate(() => window.sendCollectionMessage({pdfUrl: "https://example.test/a"}));
  assert.equal(await page.locator('div[aria-hidden="true"]').count(), 1, "old analyzed URLs stay cleared");

  await target.click();
  await target.evaluate(element => element.setAttribute("href", "https://example.test/c"));
  await page.evaluate(() => window.sendCollectionMessage({pdfUrl: "https://example.test/b"}));
  assert.equal(await page.locator('div[aria-hidden="true"]').count(), 1, "a pending result cannot mark a changed link");

  await target.click();
  await page.evaluate(() => window.sendCollectionMessage({pdfUrl: "https://example.test/c"}));
  assert.equal(await page.locator('div[aria-hidden="true"]').count(), 2, "the new URL can be marked after its own click");
});

test("page layout shifts reposition persistent and hovered collection glows", async (t) => {
  const moduleSource = await readFile(new URL("../dist/extension/app/content/collection-mode.js", import.meta.url), "utf8");
  const browser = await launchBrowser(t);
  const page = await browser.newPage();
  await page.setContent('<a id="target" href="https://example.test/layout">Target</a>');
  await page.evaluate(async source => {
    const port = {
      onMessage: {addListener(listener) { window.sendCollectionMessage = listener; } },
      onDisconnect: {addListener() {} },
      postMessage() {},
    };
    Object.defineProperty(window, "chrome", {configurable: true, value: {runtime: {connect: () => port}}});
    const moduleUrl = URL.createObjectURL(new Blob([source], {type: "text/javascript"}));
    try {
      const {captureCollectionLinks} = await import(moduleUrl);
      captureCollectionLinks("test-session");
    } finally {
      URL.revokeObjectURL(moduleUrl);
    }
  }, moduleSource);

  const target = page.locator("#target");
  await target.click();
  await page.evaluate(() => window.sendCollectionMessage({busy: false, pdfUrl: "https://example.test/layout", canExport: true}));
  await target.hover();
  assert.equal(await page.locator('div[aria-hidden="true"]').count(), 2);

  await page.evaluate(() => {
    const targetElement = document.querySelector("#target");
    const spacer = document.createElement("div");
    spacer.style.height = "8px";
    targetElement.parentNode.insertBefore(spacer, targetElement);
  });
  await page.waitForFunction(() => {
    const rect = document.querySelector("#target").getBoundingClientRect();
    const overlays = [...document.querySelectorAll('div[aria-hidden="true"]')];
    return overlays.length === 2 && overlays.every(overlay => Math.abs(Number.parseFloat(overlay.style.top) - rect.top) < 1);
  });
  const positions = await page.evaluate(() => {
    const targetTop = document.querySelector("#target").getBoundingClientRect().top;
    const overlayTops = [...document.querySelectorAll('div[aria-hidden="true"]')].map(overlay => Number.parseFloat(overlay.style.top));
    return {targetTop, overlayTops};
  });
  assert.ok(positions.targetTop > 10, "the DOM change moved the link while the pointer remained over it");
  assert.ok(positions.overlayTops.every(top => Math.abs(top - positions.targetTop) < 1), "both glows follow the moved link");
});

for (const change of ['push', 'replace', 'back', 'forward', 'hash', 'pagehide']) test(`収集は同一文書の${change}で終了し通常クリックへ戻る`, async t => {
  const source = await readFile(new URL('../dist/extension/app/content/collection-mode.js', import.meta.url), 'utf8');
  const browser = await launchBrowser(t), page = await browser.newPage({reducedMotion: 'reduce'});
  await page.route('https://fixture.test/**', route => route.fulfill({contentType: 'text/html', body: '<a id="target" href="/target">Target</a>'}));
  await page.goto('https://fixture.test/first');
  await page.evaluate(async ({source, change}) => {
    history.pushState({}, '', '/second');
    if (change === 'forward') { history.back(); await new Promise(resolve => addEventListener('popstate', resolve, {once: true})); }
    window.messages = []; window.disconnections = 0; window.normalClicks = 0;
    const port = {postMessage: message => window.messages.push(message), disconnect() { window.disconnections++; },
      onMessage: {addListener(listener) { window.reply = listener; }}, onDisconnect: {addListener() {}}};
    Object.defineProperty(window, 'chrome', {value: {runtime: {connect: () => port}}});
    const url = URL.createObjectURL(new Blob([source], {type: 'text/javascript'}));
    try { (await import(url)).captureCollectionLinks('fixture'); } finally { URL.revokeObjectURL(url); }
    document.querySelector('#target').addEventListener('click', event => { window.normalClicks++; event.preventDefault(); });
  }, {source, change});
  await page.locator('#target').click();
  await page.evaluate(() => window.reply({pdfUrl: 'https://fixture.test/target', canExport: true}));
  assert.equal(await page.locator('[data-harvest-collection-marker]').count(), 1);
  await page.evaluate(change => {
    if (change === 'push') history.pushState({}, '', '/third');
    if (change === 'replace') history.replaceState({}, '', '/third');
    if (change === 'back') history.back();
    if (change === 'forward') history.forward();
    if (change === 'hash') location.hash = 'section';
    if (change === 'pagehide') dispatchEvent(new Event('pagehide'));
  }, change);
  await page.waitForFunction(() => window.disconnections === 1);
  assert.equal(await page.locator('[data-harvest-collection-marker], [data-harvest-collection-hover]').count(), 0);
  await page.locator('#target').click();
  assert.equal(await page.evaluate(() => window.normalClicks), 1);
  assert.equal(await page.evaluate(() => window.messages.length), 1);
});

test("keyboard collection announces actions and uses distinct outlines in forced colors", async t => {
  const source = await readFile(new URL("../dist/extension/app/content/collection-mode.js", import.meta.url), "utf8");
  const browser = await launchBrowser(t);
  for (const locale of ["ja", "en"]) {
    const labels = JSON.parse(await readFile(new URL("../_locales/" + locale + "/messages.json", import.meta.url), "utf8"));
    const page = await browser.newPage({forcedColors: "active", reducedMotion: "reduce"});
    await page.setContent('<a href="https://example.test/link" aria-label="Reader">Go</a>');
    await page.evaluate(async ({source, labels}) => {
      window.clicks = [];
      const port = {
        onMessage: {addListener(fn) { window.reply = fn; }},
        onDisconnect: {addListener(fn) { window.disconnect = fn; }},
        postMessage(message) { window.clicks.push(message.url); },
      };
      Object.defineProperty(window, "chrome", {value: {
        runtime: {connect: () => port}, i18n: {getMessage: name => labels[name].message},
      }});
      const url = URL.createObjectURL(new Blob([source], {type: "text/javascript"}));
      try { (await import(url)).captureCollectionLinks("keyboard"); }
      finally { URL.revokeObjectURL(url); }
    }, {source, labels});
    const link = page.getByRole("link", {name: "Reader", exact: true});
    const original = await link.evaluate(a => a.outerHTML);
    await page.keyboard.press("Tab");
    const expectAction = async (key, outline) => {
      await page.waitForFunction(text => document.querySelector('[role=status]')?.textContent === text, labels[key].message);
      if (outline) assert.equal(await page.locator('[data-harvest-collection-hover]').evaluate(el =>
        getComputedStyle(el).outlineStyle), outline);
    };
    await expectAction("collectionAnalyze", "dashed");
    await page.keyboard.press("Enter");
    await page.evaluate(() => window.reply({busy: true}));
    await expectAction("collectionBusy");
    await page.keyboard.press("Enter");
    assert.equal(await page.evaluate(() => window.clicks.length), 1);
    await page.evaluate(() => window.reply({busy: false, pdfUrl: "https://example.test/link", canExport: true}));
    await expectAction("collectionSave", "double");
    await page.evaluate(() => window.reply({canExport: false}));
    await expectAction("collectionSelect", "solid");
    await page.evaluate(() => window.reply({canExport: true}));
    await page.keyboard.press("Enter");
    assert.equal(await page.evaluate(() => window.clicks.length), 2);
    await page.evaluate(() => window.disconnect());
    assert.equal(await link.evaluate(a => a.outerHTML), original);
    assert.equal(await page.locator('[role=status],[data-harvest-collection-hover],[data-harvest-collection-marker]').count(), 0);
    await page.close();
  }
});

test("未解析の Shadow DOM リンクでもフォーカス・ホバー中のリンク先変更に追従する", async t => {
  const source = await readFile(new URL("../dist/extension/app/content/collection-mode.js", import.meta.url), "utf8");
  const browser = await launchBrowser(t);
  const page = await browser.newPage({reducedMotion: "reduce"});
  await page.setContent('<div id="host"></div><button>Outside</button>');
  await page.evaluate(async source => {
    const root = document.querySelector("#host").attachShadow({mode: "open"});
    root.innerHTML = '<a href="https://example.test/b" aria-label="Article">B</a>';
    window.subscriptions = 0;
    const add = root.addEventListener.bind(root), remove = root.removeEventListener.bind(root);
    root.addEventListener = (name, ...args) => { if (name === "scroll") window.subscriptions++; add(name, ...args); };
    root.removeEventListener = (name, ...args) => { if (name === "scroll") window.subscriptions--; remove(name, ...args); };
    window.clicks = [];
    const port = {
      onMessage: {addListener(fn) { window.reply = fn; }},
      onDisconnect: {addListener(fn) { window.disconnect = fn; }},
      postMessage(message) { window.clicks.push(message.url); },
    };
    Object.defineProperty(window, "chrome", {value: {
      runtime: {connect: () => port}, i18n: {getMessage: key => key},
    }});
    const url = URL.createObjectURL(new Blob([source], {type: "text/javascript"}));
    try { (await import(url)).captureCollectionLinks("changing"); }
    finally { URL.revokeObjectURL(url); }
    window.reply({busy: false, pdfUrl: "https://example.test/a", canExport: true});
  }, source);
  const link = page.getByRole("link", {name: "Article"});
  const action = async (style, label) => page.waitForFunction(([style, label]) =>
    window.subscriptions === 1 &&
    document.querySelector("[data-harvest-collection-hover]").style.outlineStyle === style &&
    document.querySelector("[role=status]").textContent === label, [style, label]);
  const setPath = path => link.evaluate((a, path) => { a.href = "https://example.test/" + path; }, path);
  await page.keyboard.press("Tab");
  await action("dashed", "collectionAnalyze");
  await setPath("a");
  await action("double", "collectionSave");
  await setPath("b");
  await action("dashed", "collectionAnalyze");
  await page.keyboard.press("Tab");
  await page.waitForFunction(() => window.subscriptions === 0);
  await link.hover();
  await action("dashed", "");
  await setPath("a");
  await action("double", "");
  await page.mouse.move(500, 200);
  await page.waitForFunction(() => window.subscriptions === 0);
  await page.keyboard.press("Shift+Tab");
  await action("double", "collectionSave");
  await page.keyboard.press("Enter");
  assert.deepEqual(await page.evaluate(() => window.clicks), ["https://example.test/a"]);
  await page.evaluate(() => window.disconnect());
  assert.equal(await page.evaluate(() => window.subscriptions), 0);
  assert.equal(await link.getAttribute("href"), "https://example.test/a");
});
