import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {installMemoryStorage} from "./support/storage.mjs";

test("翻訳ヘルパーの読み込みは画面を必要とせず書き換えない", async () => {
  const previous = globalThis.document;
  delete globalThis.document;
  try {
    const {t} = await import(`../dist/extension/app/panel/localization.js?no-document=${Date.now()}`);
    assert.equal(typeof t("imageFallback"), "string");
  } finally { globalThis.document = previous; }
});

function installLocalizationEnvironment(language) {
  const previous = {document: globalThis.document, chrome: globalThis.chrome};
  globalThis.document = {
    documentElement: {setAttribute() {} },
    body: {dataset: {}},
    querySelectorAll() { return []; },
  };
  globalThis.chrome = {i18n: {getUILanguage: () => language}};
  return () => Object.assign(globalThis, previous);
}

test("辞書は英語と日本語で同じキーを持ち、HTMLの静的キーを網羅する", async () => {
  const restore = installLocalizationEnvironment("en-US");
  try {
    const localization = await import(`../dist/extension/app/panel/localization.js?keys=${Date.now()}`);
    assert.equal(localization.uiLanguage, "en");
    assert.deepEqual(Object.keys(localization.translations.en).sort(), Object.keys(localization.translations.ja).sort());
    const html = (await Promise.all(["index.html", "legal.html"].map(file => readFile(new URL(`../app/${file}`, import.meta.url), "utf8")))).join("\n");
    const keys = [...html.matchAll(/\bdata-i18n(?:-[a-z-]+)?="([^"]+)"/g)].map(match => match[1]);
    for (const key of keys) assert.ok(localization.translationKeys.includes(key), `辞書にないHTMLキー: ${key}`);
    const placeholders = value => [...value.matchAll(/\{(\w+)\}/g)].map(match => match[1]).filter(name => name !== "plural").sort();
    for (const key of localization.translationKeys) {
      assert.deepEqual(placeholders(localization.translations.en[key]), placeholders(localization.translations.ja[key]), key);
      assert.ok(localization.translations.en[key].trim() && localization.translations.ja[key].trim(), key);
    }
    const en = JSON.parse(await readFile(new URL("../_locales/en/messages.json", import.meta.url), "utf8"));
    const ja = JSON.parse(await readFile(new URL("../_locales/ja/messages.json", import.meta.url), "utf8"));
    assert.deepEqual(Object.keys(en).sort(), Object.keys(ja).sort());
    const manifest = await readFile(new URL("../manifest.template.json", import.meta.url), "utf8");
    for (const [, key] of manifest.matchAll(/__MSG_(\w+)__/g)) assert.ok(en[key]?.message && ja[key]?.message, key);
    for (const value of Object.values(localization.translations.en)) {
      assert.doesNotMatch(value, /[ぁ-んァ-ヶ一-龯]/u);
    }
  } finally {
    restore();
  }
});

test("英語ではグループ名・既知エラーが英語になり、サイト値はそのまま扱える", async () => {
  const restore = installLocalizationEnvironment("en");
  try {
    const localization = await import(`../dist/extension/app/panel/localization.js?values=${Date.now()}`);
    assert.equal(localization.formatGroupLabel("シリーズ (2枚)"), "Series (2 images)");
    assert.equal(localization.formatGroupLabel("PNG · シリーズ (800x600) (2枚)"), "PNG · Series (800x600) (2 images)");
    assert.equal(localization.formatGroupLabel("セット (1200x900) (1枚)"), "Set (1200x900) (1 image)");
    assert.equal(localization.formatGroupLabel("未分類 (1200x900) (1枚)"), "Group (1 image)");
    assert.equal(localization.formatGroupLabel("表紙・サムネイル (1枚)"), "Cover / thumbnail (1 image)");
    assert.equal(localization.formatGroupLabel("PNG · その他 (2枚)"), "PNG · Other (2 images)");
    assert.equal(localization.formatGroupLabel("MP4 (2件)"), "MP4 (2 files)");
    assert.equal(localization.formatGroupLabel("GIF (1件)"), "GIF (1 file)");
    assert.equal(localization.formatFailedAria(false), " ");
    assert.equal(localization.formatFailedAria(true), " Not saved. ");
    assert.equal(localization.localizeErrorMessage("画像が見つかりませんでした。"), "The image was not found.");
    assert.equal(localization.localizeErrorMessage("ページを読み取れませんでした。"), "Could not read the page.");
    assert.equal(localization.localizeErrorMessage("The open page cannot be analyzed. Specify a URL.", "errorPageRead", true), "The open page cannot be analyzed. Specify a URL.");
    assert.equal(localization.localizeErrorMessage("internal detail", "errorPdfCreate", true), "Could not create the PDF.");
    assert.equal(localization.t("imageRowAria", {filename: "ページ画像.jpg", index: 1, failed: ""}), "ページ画像.jpg, number 1. Click to select for saving, drag or use Alt and the arrow keys to reorder");
    assert.equal(localization.t("exportSaved", {count: 2, plural: localization.formatPlural(2)}), "Saved 2 images");
    assert.equal(localization.t("sourceHeading"), "Source");
  } finally {
    restore();
  }
});

class StubElement {
  constructor(tagName, owner) {
    this.tagName = tagName;
    this.owner = owner;
    this.value = "";
    this.checked = true;
    this.disabled = false;
    this.hidden = false;
    this.textContent = "";
    this.dataset = {};
    this.attributes = new Map();
    this.children = [];
    this.listeners = new Map();
    this.className = "";
    this.style = {order: ""};
    this.classList = {
      contains: name => this.className.split(" ").includes(name),
      toggle: (name, force) => {
        const enabled = force ?? !this.classList.contains(name);
        if (enabled && !this.classList.contains(name)) this.classList.add(name);
        else if (!enabled) this.classList.remove(name);
        return enabled;
      },
      add: name => { this.className += this.className ? ` ${name}` : name; },
      remove: name => { this.className = this.className.split(" ").filter(value => value !== name).join(" "); }
    };
  }
  addEventListener(name, callback) { this.listeners.set(name, callback); }
  append(...children) { this.children.push(...children.filter(Boolean)); }
  replaceChildren(...children) { this.children = children.filter(Boolean); }
  remove() {}
  click() { if (this.tagName === "a") this.owner.downloads.push(this.download); }
  getContext() {
    return this.tagName === "canvas"
      ? {
        fillRect() {}, drawImage() {}, getImageData: () => ({data: new Uint8ClampedArray([12, 34, 56, 255])}),
      }
      : null;
  }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  removeAttribute(name) { this.attributes.delete(name); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  focus() { this.owner.activeElement = this; }
  setPointerCapture() {}
  releasePointerCapture() {}
  scrollIntoView() {}
  getBoundingClientRect() {
    const order = Number(this.style.order || 0);
    return {left: 0, right: 150, top: order * 100, bottom: order * 100 + 100, width: 150, height: 100, x: 0, y: order * 100};
  }
  animate(keyframes, options) {
    this.owner.animations.push({element: this, keyframes, options});
    return {finished: Promise.resolve(), cancel() {} };
  }
  getAnimations() { return []; }
  dispatch(name, event = {}) {
    const dispatched = {preventDefault() {}, target: this, currentTarget: this, ...event};
    this[`on${name}`]?.(dispatched);
    return this.listeners.get(name)?.(dispatched);
  }
}

function descendants(element) {
  return element.children.flatMap(child => child instanceof StubElement ? [child, ...descendants(child)] : []);
}


test("英語画面で解析・分類・選択・エラー表示が翻訳され、取得元の名前は保つ", async t => {
  installMemoryStorage(t);
  const previous = {document: globalThis.document, chrome: globalThis.chrome, window: globalThis.window};
  const root = {
    activeElement: null,
    animations: [],
    downloads: [],
    elements: new Map(),
    createElement(tag) { return new StubElement(tag, root); },
    createElementNS(_namespace, tag) { return new StubElement(tag, root); },
    createTextNode(textContent) { return {textContent}; },
    querySelector(selector) {
      if (!this.elements.has(selector)) this.elements.set(selector, new StubElement("div", root));
      return this.elements.get(selector);
    },
    querySelectorAll(selector) {
      const attribute = /^\[([^\]]+)\]$/.exec(selector)?.[1];
      return [...this.elements.values()].flatMap(element => [element, ...descendants(element)])
        .filter(element => attribute && element.getAttribute(attribute) !== null);
    },
    addEventListener() {},
  };
  root.body = new StubElement("body", root);
  root.documentElement = new StubElement("html", root);
  const html = await readFile(new URL("../app/index.html", import.meta.url), "utf8");
  for (const match of html.matchAll(/<[^>]+id="([^"]+)"[^>]*>/g)) {
    const element = root.querySelector(`#${match[1]}`);
    for (const attribute of match[0].matchAll(/(data-i18n(?:-[a-z-]+)?)="([^"]+)"/g)) {
      element.setAttribute(attribute[1], attribute[2]);
      if (attribute[1] === "data-i18n") element.dataset.i18n = attribute[2];
    }
  }
  let fail = false;
  globalThis.document = root;
  globalThis.window = {setTimeout, clearTimeout, matchMedia: () => ({matches: true})};
  globalThis.chrome = {
    i18n: {getUILanguage: () => "en-US"},
    runtime: {onConnect: {addListener() {} }},
    tabs: {
      query: async () => [{id: 7, url: "https://example.com/view"}],
      get: async () => ({status: "complete"}),
      onUpdated: {addListener() {}, removeListener() {} },
      onRemoved: {addListener() {}, removeListener() {} },
    },
    scripting: {
      executeScript: async () => {
        if (fail) throw new Error("ページを読み取れませんでした。");
        return [{
          result: {
            url: "https://example.com/view",
            title: "元のページ名",
            images: [
              "https://example.com/pages/001.jpg", "https://example.com/pages/002.jpg",
            ]
          }
        }];
      }
    },
  };
  const waitForScan = async () => {
    for (let attempt = 0; attempt < 100 && root.querySelector("#scan").dataset.scanning === "true"; attempt++) {
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.equal(root.querySelector("#scan").disabled, false);
  };
  try {
    await import(`../dist/extension/app/index.js?english=${Date.now()}`);
    assert.equal(root.documentElement.getAttribute("lang"), "en");
    assert.equal(root.querySelector("#scan").textContent, "Analyze");
    assert.equal(root.querySelector("#source-url").getAttribute("placeholder"), "Enter a page URL");
    assert.equal(root.querySelector("#reset").getAttribute("aria-label"), "Clear the collected results and selection");
    root.querySelector("#scan").dispatch("click");
    await waitForScan();
    assert.ok(descendants(root.querySelector("#groups")).some(button => button.textContent === "Series\nJPG\n(2 images)"));
    assert.equal(root.querySelector("#export").textContent, "Save 2 items");
    assert.equal((await import(`../dist/extension/app/panel/localization.js?source=${Date.now()}`)).t("includeSourcePage"), "Add a source page at the end");
    const row = root.querySelector("#images").children[0];
    assert.match(row.getAttribute("aria-label"), /^001.jpg, number 1/);
    assert.equal(row.dataset.dropLabel, "Move here");
    assert.equal(root.querySelector("#viewer-toggle").getAttribute("aria-pressed"), "false");
    root.querySelector("#viewer-toggle").dispatch("click");
    assert.equal(root.querySelector("#viewer-toggle").getAttribute("aria-pressed"), "true");
    assert.equal(root.querySelector("#viewer-image").alt, "Selected image 1");
    assert.match(root.querySelector("#viewer-thumbnails").children[0].children[0].getAttribute("aria-label"), /001.jpg/);
    fail = true;
    root.querySelector("#scan").dispatch("click");
    await waitForScan();
    assert.equal(root.querySelector("#status").textContent, "Could not read this page. The previous collection is being kept.");
    assert.equal(root.querySelector("#images").children.length, 2);
  } finally {
    Object.assign(globalThis, previous);
  }
});

for (const [language, expected] of [["ja", "ja"], ["ja-JP", "ja"], ["JA-jp", "ja"], ["en-GB", "en"], ["fr-FR", "en"]]) {
  test(`${language}では${expected}を選び、既知の失敗理由と単複を保つ`, async () => {
    const restore = installLocalizationEnvironment(language);
    try {
      const {uiLanguage, t, localizeErrorMessage, formatPlural} = await import(`../dist/extension/app/panel/localization.js?audit=${language}`);
      assert.equal(uiLanguage, expected);
      for (const [message, key] of [
        ["画像の検査に失敗しました。", "errorImageValidation"],
        ["画像の検査結果が不正です。", "errorImageValidationResult"],
        ["画像の検査がタイムアウトしました。", "errorImageValidationTimeout"],
        ["動画の検査に失敗しました。", "errorVideoValidation"],
        ["動画の検査結果が不正です。", "errorVideoValidationResult"],
        ["動画の検査がタイムアウトしました。", "errorVideoValidationTimeout"],
        ["録画の形式または容量が取得情報と一致しません。", "errorStreamAccess"],
        ["録画の取得先に接続できませんでした。通信または転送先の確認に失敗しました。", "errorStreamNetwork"],
        ["録画の取得先でログインが必要です（HTTP 401）。", "errorStreamLogin"],
        ["保存用の取得先がリクエストを拒否しました（HTTP 403）。", "errorStreamRejected"],
        ["録画の取得先が見つかりません（HTTP 404）。", "errorStreamMissing"],
        ["録画の取得先がエラーを返しました。", "errorStreamServer"],
        ["録画の取得先が動画以外のデータを返しました。ログイン画面などの可能性があります。", "errorStreamContent"],
        ["録画の取得先の確認が時間切れになりました。もう一度お試しください。", "errorStreamTimeout"],
        ["画像が大きすぎるため、処理できません。", "errorDataTooLarge"],
        ["この画像URLは安全性を確認できないため取得できません。", "errorFetchTarget"],
        ["選択項目と保存データの形式が一致しません。", "errorMediaSelectionMismatch"],
        ["保存するデータの形式を確認できません。", "errorMediaFormat"],
        ["JXLの変換結果が空です。", "errorJxlEncode"],
        ["ZIPのCRC確認に失敗しました。", "errorZipCreate"],
        ["YouTubeの保存準備が続いています。少し待ってからもう一度保存してください。", "errorYoutubeBusy"],
      ]) assert.equal(localizeErrorMessage(message, "errorFileSave", true), t(key));
      const youtubeLimit = "YouTube動画が保存容量の上限を超えています。";
      assert.equal(localizeErrorMessage(youtubeLimit, "errorFileSave", true),
        expected === "ja" ? youtubeLimit : "The YouTube media exceeds the file size limit.");
      assert.equal(localizeErrorMessage("Unknown native error", "errorFileSave", true), t("errorFileSave"));
      for (const count of [0, 1, 2]) {
        const hint = t("mediaExcludedHint", {format: "MP4", count, plural: formatPlural(count)});
        assert.doesNotMatch(hint, /\{\w+\}/);
        if (expected === "en") assert.ok(hint.endsWith(`${count} selected file${count === 1 ? "" : "s"}.`));
      }
    } finally { restore(); }
  });
}
