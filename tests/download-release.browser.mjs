import assert from 'node:assert/strict';
import test from 'node:test';
import {animationPanel} from './support/animation-panel.mjs';
import {startServer, launchBrowser} from './support/browser.mjs';
import {serveExtension} from './support/extension-files.mjs';
import {redPng, bluePng} from './animation-fixtures.mjs';
import {mp4Bytes} from './media-fixtures.mjs';

for (const [format, paths] of [
  ['pdf', ['/red.png']], ['png', ['/red.png']],
  ['png', ['/red.png', '/blue.png']], ['original', ['/red.png', '/movie.mp4']],
]) test(`${format}/${paths.length}件は保存の拒否・取消後に再試行し完了までURLを保持する`, {timeout: 60000}, async t => {
  const slow = await startServer(t, (_, res) => { res.writeHead(200, {'content-type': 'application/octet-stream', 'content-length': 65536}); res.write(Buffer.alloc(1024)); });
  const assets = new Map([['/red.png', [redPng, 'image/png']], ['/blue.png', [bluePng, 'image/png']],
    ['/movie.mp4', [mp4Bytes, 'video/mp4']], ['/slow.bin', [Buffer.alloc(65536), 'application/octet-stream']]]);
  const {page, scan, saved, requests} = await animationPanel(t, assets, {responseDelayMs: (_, path) => path === '/slow.bin' ? 30000 : 0});
  await scan(paths, 'completion');
  const source = await page.locator('#source-url').inputValue();
  await page.locator(`#export-format-${format}`).check();
  await page.evaluate(source => {
    window.originalDownload = chrome.downloads.download.bind(chrome.downloads);
    window.createdUrls = []; window.revokedUrls = [];
    const create = URL.createObjectURL.bind(URL), revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = blob => { const url = create(blob); window.createdUrls.push(url); return url; };
    URL.revokeObjectURL = url => { window.revokedUrls.push(url); revoke(url); };
    chrome.downloads.download = options => window.originalDownload({...options, filename: '../invalid'});
    window.slowUrl = new URL('/slow.bin', source).href;
  }, source);
  await page.evaluate(port => { window.slowUrl = `http://127.0.0.1:${port}/slow.bin`; }, slow.address().port);
  await page.locator('#export').click();
  await page.waitForFunction(() => document.querySelector('#export').textContent === '失敗分を再試行');
  assert.equal(await page.locator('#source-url').inputValue(), source);
  const fetched = requests().filter(path => path !== '/slow.bin').length;
  await page.evaluate(() => {
    chrome.downloads.download = async options => { const id = await window.originalDownload({...options, url: window.slowUrl}); window.waitingId = id; return id; };
  });
  await page.locator('#export').click();
  await page.waitForFunction(() => window.waitingId !== undefined);
  assert.equal(await page.locator('#status').getAttribute('data-state'), 'busy');
  assert.equal(await page.locator('#source-url').inputValue(), source);
  await page.evaluate(() => chrome.downloads.cancel(window.waitingId));
  await page.waitForFunction(() => document.querySelector('#export').textContent === '失敗分を再試行');
  assert.equal(await page.locator('#source-url').inputValue(), source);
  await page.evaluate(() => { chrome.downloads.download = window.originalDownload; });
  const result = await saved(format);
  assert.ok(result.bytes.length > 0);
  assert.equal(await page.locator('#source-url').inputValue(), '');
  assert.equal(requests().filter(path => path !== '/slow.bin').length, fetched, '準備済みデータは再取得しない');
  assert.equal(await page.evaluate(() => window.createdUrls.every(url => window.revokedUrls.includes(url))), true);
});

test("未確認の保存は失敗と区別し、元の保存を確認してから続ける操作を日英で案内する", async t => {
  const {url} = await serveExtension(t), browser = await launchBrowser(t);
  for (const locale of ["ja", "en"]) {
    const page = await browser.newPage({viewport: {width: 320, height: 400}, reducedMotion: "reduce"});
    await page.addInitScript(locale => {
      const tab = {id: 1, url: "https://reader.test/book"};
      window.saves = [];
      window.queries = [];
      window.chrome = {
        i18n: {getUILanguage: () => locale}, runtime: {onConnect: {addListener() {}}},
        tabs: {query: async () => [tab], get: async () => tab, onRemoved: {addListener() {}, removeListener() {}}},
        scripting: {executeScript: async () => [{result: {url: tab.url, title: "Book",
          images: ["https://images.test/001.png", "https://images.test/002.png"]}}]},
        downloads: {
          download: async ({filename}) => window.saves.push(filename),
          cancel: async () => { throw new Error("Cancel denied"); },
          search: async ({id}) => {
            window.queries.push(id);
            if (!window.recheck) return [{id, state: "in_progress"}];
            await new Promise(resolve => { window.release = resolve; });
            return [{id, state: "complete"}];
          },
          onChanged: {addListener() {}, removeListener() {}},
        },
      };
    }, locale);
    await page.route("https://images.test/**", route => route.fulfill({
      contentType: "image/png", body: redPng, headers: {"access-control-allow-origin": "*"},
    }));
    await page.goto(url);
    await page.locator("#scan").click();
    await page.waitForFunction(() => document.querySelector("#scan").dataset.scanning === "false");
    await page.locator("#export-format-pdf").check();
    const save = page.locator("#export");
    const done = () => page.waitForFunction(() => document.querySelector("#export").dataset.saving === "false");
    await save.click();
    await page.waitForFunction(() => window.saves.length > 0);
    await save.click();
    await done();
    const ja = locale === "ja";
    assert.equal(await save.textContent(), ja ? "確認して保存を再開" : "Check & resume");
    assert.match(await save.getAttribute("aria-label"), ja ? /確認して保存を再開.*残りがあれば保存/ : /Check & resume.*save any remaining items/);
    assert.match(await page.locator("#status").textContent(), /Chrome/);
    await page.evaluate(() => { window.recheck = true; });
    await save.click();
    await page.waitForFunction(() => window.release);
    assert.match(await save.getAttribute("aria-label"), ja ? /前の保存状況を確認.*中止/ : /Checking the previous download.*cancel/i);
    await page.evaluate(() => window.release());
    await done();
    assert.equal(await save.getAttribute("data-saved"), "true");
    assert.equal(await save.getAttribute("aria-label"), null);
    assert.deepEqual(await page.evaluate(() => window.saves), ["Book.pdf"]);
    assert.deepEqual(await page.evaluate(() => [...new Set(window.queries)]), [1]);
    await page.evaluate(() => { chrome.downloads.download = async () => { throw new Error("Download failed"); }; });
    await save.click();
    await done();
    assert.equal(await save.textContent(), ja ? "失敗分を再試行" : "Retry failed files");
    assert.equal(await save.getAttribute("aria-label"), null);
    await page.close();
  }
});
