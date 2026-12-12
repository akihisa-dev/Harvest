import {serveExtension} from "./support/extension-files.mjs";
import {launchBrowser} from "./support/browser.mjs";
import assert from "node:assert/strict";
import {join} from "node:path";
import {tmpdir} from "node:os";
import test from "node:test";
import {redPng} from "./animation-fixtures.mjs";
import {mp4Bytes} from "./media-fixtures.mjs";

// Browser plugin not available; use the repository's Chrome/Playwright test setup.
// Flow: open panel -> analyze mixed media -> fail/retry saving -> open localized legal page.
test("日英の操作・動画保存失敗・ライセンス画面が同じ表示言語になり、元の名前は保つ", async (t) => {
  const {server} = await serveExtension(t, {headers: {
    "content-security-policy": "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
  }});

  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await launchBrowser(t);
  for (const locale of ["en-US", "ja-JP", "fr-FR"]) {
    const ja = locale === "ja-JP";
    const context = await browser.newContext({locale, reducedMotion: "reduce"});
    await context.addInitScript(language => {
      window.chrome = {
        i18n: {getUILanguage: () => language},
        runtime: {onConnect: {addListener() {}}},
        tabs: {
          query: async () => [{id: 7, url: "https://source.example.test/gallery"}],
          get: async () => ({id: 7, url: "https://source.example.test/gallery", status: "complete"}),
          onUpdated: {addListener() {}, removeListener() {}},
          onRemoved: {addListener() {}, removeListener() {}},
        },
        scripting: {executeScript: async () => [{result: {
          url: "https://source.example.test/gallery", title: "元のページ名",
          images: ["https://files.example.test/photo.png"],
          media: [{url: "https://files.example.test/動画.mp4", kind: "video"}],
        }}]},
        downloads: {
          download: async () => { throw new Error("Unknown native download failure"); },
          onChanged: {addListener() {}, removeListener() {}},
        },
      };
    }, locale);
    await context.route("https://files.example.test/**", route => {
      const video = route.request().url().endsWith(".mp4");
      const body = video ? mp4Bytes : redPng;
      return route.fulfill({status: video ? 500 : 200, contentType: video ? "video/mp4" : "image/png", body,
        headers: {"access-control-allow-origin": "*", "content-length": String(body.length)}});
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (["error", "warning"].includes(message.type())) errors.push(message.text()); });
    try {
      await page.setViewportSize({width: 768, height: 700});
      await page.goto(`${origin}/app/index.html`);
      assert.equal(page.url(), `${origin}/app/index.html`);
      assert.equal(await page.title(), ja ? "Harvest | 画像を集める" : "Harvest | Collect images");
      assert.equal(await page.locator("html").getAttribute("lang"), ja ? "ja" : "en");
      await page.getByRole("button", {name: ja ? "解析" : "Analyze", exact: true}).click();
      await page.waitForFunction(() => (document.querySelector("#scan").dataset.scanning === "false" && !document.querySelector("#scan").disabled));
      await page.locator("#all-selection").check();
      await page.locator("#video-export-format-mp4").check();
      const hint = await page.locator("#export-media-hint").textContent();
      assert.match(hint, ja ? /original: 各ファイルをそのまま残す/ : /original: keep each file unchanged/);
      assert.match(hint, ja
        ? /動画はMP4で保存します。WebMは変換し、MP4は元データを使います。/
        : /Videos are saved as MP4\. WebM is converted; existing MP4 data is preserved\./);
      assert.doesNotMatch(hint, /動く画像はGIF|Animated images use GIF/, "推奨の画像保存は原本を保持する");
      await page.locator("#export").click();
      await page.waitForFunction(() => !document.querySelector("#failures").hidden);
      assert.equal(await page.locator("#failures-heading").textContent(), ja ? "保存できなかったファイル" : "Files that could not be saved");
      assert.match(await page.locator("#failed-images").textContent(), /動画\.mp4/);
      assert.match(await page.locator("#failed-images").textContent(), /応答|respond/);
      const failedRow = page.locator("#images li.failed").first();
      assert.equal(await failedRow.locator(".item-failed").textContent(), ja ? "未保存" : "Not saved");
      assert.match(await failedRow.getAttribute("aria-label"), ja ? /未保存/ : /Not saved/);
      assert.equal(await page.locator("#export").textContent(), ja ? "失敗分を再試行" : "Retry failed files");
      assert.doesNotMatch(await page.locator("body").innerText(), /Unknown native|\{\w+\}/);
      await page.screenshot({path: join(tmpdir(), `harvest-localization-${locale}-failure.png`)});
      await page.evaluate(() => {
        chrome.scripting.executeScript = async () => [{result: {
          url: "https://source.example.test/gallery", title: "Resolutions",
          images: ["800x600", "1200x900"].flatMap(size =>
            ["001", "002"].map(n => "https://files.example.test/pages/" + n + "_" + size + ".png")),
        }}];
      });
      await page.locator("#scan").click();
      await page.waitForFunction(() => document.querySelector("#scan").dataset.scanning === "false");
      for (const size of ["800x600", "1200x900"]) {
        const chip = page.locator(".group-chip").filter({hasText: size});
        assert.match(await chip.locator(".group-label").textContent(), ja ? /シリーズ/ : /Series/);
        for (const control of ["button", "input"]) {
          const name = await chip.locator(control).getAttribute("aria-label");
          assert.ok(name.includes(size) && name.includes(ja ? "2枚" : "2 images"));
        }
      }
      await page.evaluate(() => {
        const videoId = "abcDEF12345";
        chrome.scripting.executeScript = async () => [{result: {
          url: "https://source.example.test/gallery", title: "Video", images: [],
          media: [{url: "https://www.youtube.com/watch?v=" + videoId, kind: "video",
            youtube: {videoId, quality: "1080p", bytes: 1000}}],
        }}];
      });
      await page.locator("#scan").click();
      await page.waitForFunction(() => document.querySelector("#scan").dataset.scanning === "false");
      const videoOriginal = page.locator("#video-export-format-original");
      const assembled = ja ? /再圧縮せずMP4/ : /MP4 without re-encoding/;
      assert.match(await videoOriginal.getAttribute("aria-description"), assembled);
      assert.match(await page.locator("#export-media-hint").textContent(), assembled);
      await page.locator("#all-selection").uncheck();
      assert.equal(await videoOriginal.getAttribute("aria-description"), null);
      assert.doesNotMatch(await page.locator("#export-media-hint").textContent(), assembled);
      await page.locator("#all-selection").check();
      assert.match(await videoOriginal.getAttribute("aria-description"), assembled);
      for (const list of ["other", "bookmarks"]) {
        await page.evaluate(list => {
          const url = "https://x.com/i/history";
          chrome.tabs.query = async () => [{id: 7, url}];
          chrome.tabs.get = async () => ({id: 7, url, status: "complete"});
          window.continuations = 0;
          chrome.scripting.executeScript = async ({func}) => {
            if (func.name === "fetchXBookmarkPage") window.continuations++;
            const post = {key: "post:1", postId: "1", observed: [], roots: [{requireIdentity: false, player: false,
              value: {rest_id: "1", extended_entities: {media: [{type: "photo", media_url_https: "https://files.example.test/photo.png"}]}}}]};
            return [{result: func.name === "scanXMedia"
              ? {url, limited: false, bookmarkList: list, bookmarkContinuation: false, bookmarkCaptureMissing: list === "bookmarks", posts: [post]}
              : {url, title: "History", images: []}}];
          };
        }, list);
        await page.locator("#scan").click();
        await page.waitForFunction(() => document.querySelector("#scan").dataset.scanning === "false");
        assert.equal(await page.locator("#images li").count(), 1);
        assert.equal(await page.evaluate(() => window.continuations), 0);
        const status = await page.locator("#status").textContent();
        if (list === "other") assert.equal(status, "");
        else assert.match(status, ja ? /再読み込み/ : /Reload the X bookmarks page/);
      }
      const popupPromise = context.waitForEvent("page");
      await page.getByRole("link", {name: ja ? "ライセンスとソース" : "License and source", exact: true}).click();
      const legal = await popupPromise;
      legal.on("pageerror", error => errors.push(error.message));
      await legal.waitForLoadState();
      assert.equal(legal.url(), `${origin}/app/legal.html`);
      assert.equal(await legal.title(), ja ? "Harvest | ライセンスとソース" : "Harvest | License and source");
      assert.equal(await legal.locator("html").getAttribute("lang"), ja ? "ja" : "en");
      assert.equal(await legal.locator("h2").textContent(), ja ? "同梱ライブラリ" : "Bundled libraries");
      if (!ja) assert.doesNotMatch(await legal.locator("body").innerText(), /[ぁ-んァ-ヶ一-龯]/u);
      for (const width of [360, 1100]) {
        await legal.setViewportSize({width, height: 760});
        assert.ok(await legal.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "No horizontal clipping");
        await legal.screenshot({path: join(tmpdir(), `harvest-localization-${locale}-legal-${width}.png`), fullPage: true});
      }
      for (const href of await legal.locator("a").evaluateAll(links => links.map(link => link.href))) {
        if (href.startsWith(origin)) assert.equal((await context.request.get(href)).status(), 200);
      }
      assert.deepEqual(errors.filter(error=>!error.includes("status of 500")), []);
    } finally { await context.close(); }
  }
});
