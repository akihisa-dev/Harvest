import assert from "node:assert/strict";
import test from "node:test";
import {scanDocument} from "../dist/extension/app/content/page-scan.js";
import {groupMediaImages} from "../dist/extension/core/images.js";

test('YouTube動画の初回解析はDOM・Shadow DOMの走査や監視に入らない',async t=>{
  const previous={location:globalThis.location,document:globalThis.document,window:globalThis.window};
  t.after(()=>{for(const [key,value]of Object.entries(previous)){if(value===undefined)delete globalThis[key];else globalThis[key]=value;}});
  globalThis.window={};
  globalThis.document={title:'video',get documentElement(){throw new Error('Must not traverse YouTube DOM');},querySelectorAll(){throw new Error('Must not traverse YouTube DOM');}};
  for(const url of ['https://www.youtube.com/watch?v=2FF0Wc6ckQY','https://www.youtube.com/shorts/2FF0Wc6ckQY','https://m.youtube.com/watch?v=2FF0Wc6ckQY','https://www.youtube.com/embed/2FF0Wc6ckQY']){
    globalThis.location={href:url};assert.deepEqual(await scanDocument(),{url,title:'video',images:[]});
  }
});

class FixtureElement {
  constructor(tagName, attributes = {}, children = [], properties = {}) {
    this.tagName = tagName.toUpperCase();
    this.nodeType = 1;
    this.namespaceURI = properties.namespaceURI ?? "http://www.w3.org/1999/xhtml";
    this.attributesMap = new Map(Object.entries(attributes));
    this.children = [];
    this.parentElement = null;
    this.parentNode = null;
    this.shadowRoot = properties.shadowRoot ?? null;
    this.textContent = properties.textContent ?? "";
    this.currentSrc = properties.currentSrc;
    this.src = properties.src ?? this.attributesMap.get("src") ?? "";
    this.href = properties.href ?? this.attributesMap.get("href") ?? "";
    this.backgroundImage = properties.backgroundImage ?? "none";
    this.rect = properties.rect;
    this.display = properties.display;
    this.visibility = properties.visibility;
    for (const child of children) this.appendChild(child);
  }

  get childNodes() {
    return [...(this.textContent ? [{nodeType: 3, textContent: this.textContent, parentElement: this}] : []), ...this.children];
  }

  appendChild(child) {
    child.parentElement = this;
    child.parentNode = this;
    this.children.push(child);
  }

  getRootNode() {
    let node = this;
    while (node.parentNode) node = node.parentNode;
    return node;
  }

  contains(element) {
    return element === this || this.children.some(child => child.contains(element));
  }

  getAttribute(name) {
    return this.attributesMap.get(name) ?? null;
  }

  get attributes() {
    return [...this.attributesMap.entries()].map(([name, value]) => ({name, value}));
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  getBoundingClientRect() {
    if (!this.rect) return {top: 0, left: 0, width: 0, height: 0};
    return this.rect;
  }

  querySelectorAll(selector) {
    const wanted = selector.split(",").map(value => value.trim().toLowerCase());
    const result = [];
    const visit = element => {
      for (const child of element.children) {
        const tagName = child.tagName.toLowerCase();
        if (wanted.includes("*") || wanted.includes(tagName) || (wanted.includes("script") && tagName === "script") || (wanted.includes("style") && tagName === "style"))
          result.push(child);
        visit(child);
      }
    };
    visit(this);
    return result;
  }
}

class FixtureShadowRoot {
  constructor(host, children = []) {
    this.host = host;
    this.nodeType = 11;
    this.children = [];
    this.parentNode = null;
    for (const child of children) this.appendChild(child);
  }

  get childNodes() {
    return [...(this.textContent ? [{nodeType: 3, textContent: this.textContent, parentElement: this}] : []), ...this.children];
  }

  appendChild(child) {
    child.parentElement = null;
    child.parentNode = this;
    this.children.push(child);
  }
}

class FixtureDocument {
  constructor(root, title = "Fixture", baseURI = "https://example.test/books/viewer") {
    this.documentElement = root;
    this.title = title;
    this.baseURI = baseURI;
    this.images = root.querySelectorAll("img");
  }

  querySelectorAll(selector) {
    return [this.documentElement, ...this.documentElement.querySelectorAll(selector)];
  }

  createTreeWalker(root) {
    const nodes = [];
    const visit = element => {
      if (element.textContent) nodes.push({textContent: element.textContent, parentElement: element});
      for (const child of element.children) visit(child);
    };
    visit(root);
    let index = 0;
    return {nextNode: () => nodes[index++] ?? null};
  }
}

async function runWithFixture(document, observerClass, callback) {
  const previous = {
    document: globalThis.document,
    location: globalThis.location,
    getComputedStyle: globalThis.getComputedStyle,
    MutationObserver: globalThis.MutationObserver,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  };
  globalThis.document = document;
  globalThis.location = {href: "https://example.test/viewer"};
  globalThis.getComputedStyle = element => ({
    backgroundImage: element.backgroundImage,
    display: element.display,
    visibility: element.visibility,
  });
  globalThis.MutationObserver = observerClass;
  globalThis.setTimeout = callback => {
    callback();
    return 0;
  };
  globalThis.clearTimeout = () => {};
  try {
    return await callback();
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete globalThis[name];
      else globalThis[name] = value;
    }
  }
}

test("期限切れでは部分結果を返さずMutationObserverを解放する", async () => {
  const root = new FixtureElement("html", {}, [new FixtureElement("img", {src: "https://cdn.example.test/pages/first.jpg"})]);
  let disconnected = false;
  let now = 0;
  class TrackingObserver {
    constructor() {}
    observe() {}
    disconnect() { disconnected = true; }
  }
  const document = new FixtureDocument(root);
  const previousPerformance = globalThis.performance;
  try {
    await runWithFixture(document, TrackingObserver, async () => {
      Object.defineProperty(globalThis, "performance", {
        configurable: true,
        value: {now: () => now},
      });
      const image = root.children[0];
      const getAttribute = image.getAttribute.bind(image);
      image.getAttribute = name => {
        now = 20_001;
        return getAttribute(name);
      };
      await assert.rejects(scanDocument(), /20 second deadline/);
    });
  } finally {
    Object.defineProperty(globalThis, "performance", {configurable: true, value: previousPerformance});
  }
  assert.equal(disconnected, true);
});

test("yieldから戻った時点で期限切れなら走査を終了する", async () => {
  const root = new FixtureElement("html", {}, Array.from({length: 251}, () => new FixtureElement("div")));
  let now = 0;
  const previousPerformance = globalThis.performance;
  try {
    await runWithFixture(new FixtureDocument(root), EmptyMutationObserver, async () => {
      Object.defineProperty(globalThis, "performance", {configurable: true, value: {now: () => now}});
      globalThis.setTimeout = (callback, delay) => {
        if (delay === 800 || delay === 250) return 1;
        now = 20_001;
        callback();
        return 0;
      };
      await assert.rejects(scanDocument(), /20 second deadline/);
    });
  } finally {
    Object.defineProperty(globalThis, "performance", {configurable: true, value: previousPerformance});
  }
});

test("位置評価中の期限切れでは結果を返さず監視を解放する", async () => {
  const image = new FixtureElement("img", {src: "https://cdn.example.test/pages/position.jpg"}, [], {
    rect: {top: 1, left: 1, width: 10, height: 10},
  });
  const root = new FixtureElement("html", {}, [image]);
  let now = 0;
  let disconnected = false;
  class TrackingObserver extends EmptyMutationObserver {
    disconnect() { disconnected = true; }
  }
  const previousPerformance = globalThis.performance;
  try {
    await runWithFixture(new FixtureDocument(root), TrackingObserver, async () => {
      Object.defineProperty(globalThis, "performance", {configurable: true, value: {now: () => now}});
      globalThis.setTimeout = callback => {
        callback();
        return 0;
      };
      image.getBoundingClientRect = () => {
        now = 20_001;
        return image.rect;
      };
      await assert.rejects(scanDocument(), /20 second deadline/);
    });
  } finally {
    Object.defineProperty(globalThis, "performance", {configurable: true, value: previousPerformance});
  }
  assert.equal(disconnected, true);
});

test("追加要素の走査期限切れをrejectし、次の走査は正常に完了する", async () => {
  const root = new FixtureElement("html");
  let observerCallback;
  let now = 0;
  let quietTimerCount = 0;
  const added = new FixtureElement("img", {src: "https://cdn.example.test/pages/added.jpg"});
  const getAttribute = added.getAttribute.bind(added);
  added.getAttribute = name => {
    now = 20_001;
    return getAttribute(name);
  };
  class TrackingObserver extends EmptyMutationObserver {
    constructor(callback) {
      super();
      observerCallback = callback;
    }
  }
  const previousPerformance = globalThis.performance;
  try {
    const document = new FixtureDocument(root);
    await runWithFixture(document, TrackingObserver, async () => {
      Object.defineProperty(globalThis, "performance", {configurable: true, value: {now: () => now}});
      globalThis.setTimeout = (callback, delay) => {
        if (delay === 800) return 1;
        if (delay === 250 && quietTimerCount++ === 0) {
          root.appendChild(added);
          observerCallback([{type: "childList", addedNodes: [added]}]);
          return 1;
        }
        callback();
        return 0;
      };
      await assert.rejects(scanDocument(), /20 second deadline/);
      now = 0;
      added.getAttribute = getAttribute;
      globalThis.setTimeout = callback => {
        callback();
        return 0;
      };
      assert.deepEqual((await scanDocument()).images, ["https://cdn.example.test/pages/added.jpg"]);
    });
  } finally {
    Object.defineProperty(globalThis, "performance", {configurable: true, value: previousPerformance});
  }
});

class EmptyMutationObserver {
  constructor() {}
  observe() {}
  disconnect() {}
}

test("videoのcurrentSrcでもsourceの音声指定を尊重し、種別変更後の古い動画根拠を除く", async () => {
  const url = "https://cdn.example.test/audio.mp4";
  const source = new FixtureElement("source", {src: url, type: "audio/mp4"});
  const video = new FixtureElement("video", {}, [source], {currentSrc: url});
  const root = new FixtureElement("html", {}, [video]);
  const result = await runWithFixture(new FixtureDocument(root), EmptyMutationObserver, () => scanDocument());
  assert.deepEqual(result.images, []);
  assert.deepEqual(result.media ?? [], []);
  source.attributesMap.set("type", "video/mp4");
  let notify, changed = false;
  class Observer extends EmptyMutationObserver {
    constructor(callback) {
      super();
      notify = callback;
    }
  }
  const updated = await runWithFixture(new FixtureDocument(root), Observer, () => {
    globalThis.setTimeout = (callback, delay) => {
      if (delay === 800) return 0;
      if (delay === 250 && !changed) {
        changed = true;
        source.attributesMap.set("type", "audio/mp4");
        notify([{type: "attributes", target: source}]);
      }
      callback();
      return 0;
    };
    return scanDocument();
  });
  assert.deepEqual(updated.media ?? [], []);
});

for (const scenario of ["slow", "small", "continuous"]) {
  test(`走査と待機の時計を制御して監視寿命を確認する: ${scenario}`, async () => {
    const before = new FixtureElement("img", {src: "https://cdn.example.test/before.jpg"});
    const removed = new FixtureElement("img", {src: "https://cdn.example.test/removed.jpg"});
    const root = new FixtureElement("html", {}, [before, removed,
      ...Array.from({length: scenario === "slow" ? 1000 : 0}, () => new FixtureElement("div"))]);
    let callback, connected = false, now = 0, nextId = 0;
    const timers = new Map();
    class Observer {
      constructor(fn) { callback = fn; }
      observe() { connected = true; }
      disconnect() { connected = false; }
    }
    const previousPerformance = globalThis.performance;
    try {
      await runWithFixture(new FixtureDocument(root), Observer, async () => {
        Object.defineProperty(globalThis, "performance", {configurable: true, value: {now: () => now}});
        globalThis.setTimeout = (fn, delay = 0) => {
          const id = ++nextId;
          timers.set(id, {fn, at: now + delay});
          return id;
        };
        globalThis.clearTimeout = id => timers.delete(id);
        const advance = async target => {
          now = target;
          for (const [id, timer] of [...timers].sort((a, b) => a[1].at - b[1].at)) {
            if (timer.at <= now && timers.delete(id)) timer.fn();
          }
          for (let i = 0; i < 12; i++) await Promise.resolve();
        };
        let done = false;
        const scan = scanDocument().finally(() => { done = true; });
        if (scenario === "slow") {
          await advance(900);
          assert.equal(connected, true, "800msを過ぎても初回走査中は監視を切らない");
          before.src = "https://cdn.example.test/after.jpg";
          before.attributesMap.set("src", before.src);
          root.children = root.children.filter(node => node !== removed);
          removed.parentElement = removed.parentNode = null;
          const added = new FixtureElement("img", {src: "https://cdn.example.test/added.jpg"});
          root.appendChild(added);
          callback([{type: "attributes", target: before}, {type: "childList", addedNodes: [added], removedNodes: [removed]}]);
        } else {
          await advance(0);
        }
        if (scenario === "continuous") {
          for (let time = 100; time < 800; time += 100) {
            await advance(time);
            assert.equal(connected, true);
            before.src = `https://cdn.example.test/change-${time}.jpg`;
            before.attributesMap.set("src", before.src);
            callback([{type: "attributes", target: before}]);
          }
        }
        for (let i = 0; i < 100 && !done; i++) {
          const next = Math.min(...[...timers.values()].map(timer => timer.at));
          await advance(Number.isFinite(next) ? Math.max(now, next) : now);
        }
        assert.equal(done, true);
        const result = await scan;
        if (scenario === "slow")
          assert.deepEqual(result.images.sort(), ["https://cdn.example.test/after.jpg", "https://cdn.example.test/added.jpg"].sort());
        if (scenario === "small") assert.equal(now, 250, "小さいページは静穏250msで終わる");
        if (scenario === "continuous") {
          assert.equal(now, 800, "更新が続いても待機を800msで終える");
          assert.ok(result.images.includes("https://cdn.example.test/change-700.jpg"));
        }
        assert.equal(connected, false);
        assert.equal(timers.size, 0, "Observerと待機タイマーを解放する");
      });
    } finally {
      Object.defineProperty(globalThis, "performance", {configurable: true, value: previousPerformance});
    }
  });
}

test("srcsetの最大指定、属性内URL、背景、meta、リンクを収集する", async () => {
  const image = new FixtureElement("img", {
    src: "https://cdn.example.test/pages/current.jpg",
    srcset: "https://cdn.example.test/pages/large.jpg 1280w, https://cdn.example.test/pages/small.jpg 320w",
  });
  const source = new FixtureElement("source", {
    srcset: "https://cdn.example.test/pages/retina-1.jpg 1x, https://cdn.example.test/pages/retina-2.jpg 2x",
  });
  const plainSource = new FixtureElement("source", {
    srcset: "https://cdn.example.test/pages/scan,page.jpg, https://cdn.example.test/pages/another.jpg",
  });
  const background = new FixtureElement("div", {}, [], {
    backgroundImage: 'url("https://cdn.example.test/pages/cover,name.jpg")',
  });
  const generic = new FixtureElement("div", {
    "data-image": "https://cdn.example.test/pages/generic.jpg",
  });
  const meta = new FixtureElement("meta", {
    property: "og:image",
    content: "https://cdn.example.test/pages/og.jpg",
  });
  const anchor = new FixtureElement("a", {
    href: "https://cdn.example.test/pages/link.webp",
  }, [], {href: "https://cdn.example.test/pages/link.webp"});
  const script = new FixtureElement("script", {}, [], {
    textContent: 'const image = "https://cdn.example.test/pages/script.avif?size=large";',
  });
  const root = new FixtureElement("html", {}, [image, source, plainSource, background, generic, meta, anchor, script]);
  const result = await runWithFixture(new FixtureDocument(root), EmptyMutationObserver, () => scanDocument());

  assert.equal(result.url, "https://example.test/viewer");
  assert.equal(result.title, "Fixture");
  assert.ok(result.images.includes("https://cdn.example.test/pages/large.jpg"));
  assert.ok(result.images.includes("https://cdn.example.test/pages/retina-2.jpg"));
  assert.ok(result.images.includes("https://cdn.example.test/pages/scan,page.jpg"));
  assert.ok(result.images.includes("https://cdn.example.test/pages/another.jpg"));
  assert.ok(result.images.includes("https://cdn.example.test/pages/cover,name.jpg"));
  assert.ok(result.images.includes("https://cdn.example.test/pages/generic.jpg"));
  assert.ok(result.images.includes("https://cdn.example.test/pages/og.jpg"));
  assert.ok(result.images.includes("https://cdn.example.test/pages/link.webp"));
  assert.ok(result.images.includes("https://cdn.example.test/pages/script.avif?size=large"));
  assert.equal(result.images.includes("https://cdn.example.test/pages/small.jpg"), false);
  assert.equal(new Set(result.images).size, result.images.length);
});

test("script・style・本文・汎用属性値にあるGIF URLを収集する", async () => {
  const script = new FixtureElement("script", {}, [], {
    textContent: 'const image = "https://cdn.example.test/pages/script.gif?size=large";',
  });
  const style = new FixtureElement("style", {}, [], {
    textContent: 'background-image: url("https://cdn.example.test/pages/style.gif");',
  });
  const paragraph = new FixtureElement("p", {}, [], {
    textContent: "https://cdn.example.test/pages/body.gif",
  });
  const generic = new FixtureElement("div", {
    "data-image": "https://cdn.example.test/pages/attribute.gif",
  });
  const image = new FixtureElement("img", {src: "https://cdn.example.test/pages/image.gif"});
  const anchor = new FixtureElement("a", {href: "https://cdn.example.test/pages/link.gif"}, [], {
    href: "https://cdn.example.test/pages/link.gif",
  });
  const root = new FixtureElement("html", {}, [script, style, paragraph, generic, image, anchor]);
  const result = await runWithFixture(new FixtureDocument(root), EmptyMutationObserver, () => scanDocument());

  for (const url of [
    "https://cdn.example.test/pages/script.gif?size=large",
    "https://cdn.example.test/pages/style.gif",
    "https://cdn.example.test/pages/body.gif",
    "https://cdn.example.test/pages/attribute.gif",
    "https://cdn.example.test/pages/image.gif",
    "https://cdn.example.test/pages/link.gif",
  ]) {
    assert.ok(result.images.includes(url), `missing ${url}`);
  }
});

test("非img要素の画像用途属性にある相対URLをページ基準で解決する", async () => {
  const lazy = new FixtureElement("div", {
    "data-src": "/pages/001.jpg?size=large",
    "data-url": "/api/preview.jpg",
    "aria-label": "/pages/decoration.jpg",
    "data-lazy-src": "/pages/unknown",
  });
  const image = new FixtureElement("img", {"data-src": "/pages/002.jpg"});
  const root = new FixtureElement("html", {}, [lazy, image]);
  const result = await runWithFixture(new FixtureDocument(root), EmptyMutationObserver, () => scanDocument());

  assert.deepEqual(result.images, [
    "https://example.test/pages/001.jpg?size=large",
    "https://example.test/pages/002.jpg",
  ]);
});

test("SVG imageのhrefとxlink:hrefをページ基準で収集し、表示位置で並べる", async () => {
  const svgNamespace = "http://www.w3.org/2000/svg";
  const first = new FixtureElement("img", {src: "/pages/before.jpg"}, [], {
    rect: {top: 10, left: 0, width: 10, height: 10},
  });
  const relative = new FixtureElement("image", {href: "/pages/001.jpg"}, [], {
    namespaceURI: svgNamespace,
    rect: {top: 20, left: 0, width: 10, height: 10},
  });
  const xlink = new FixtureElement("image", {"xlink:href": "../pages/002.webp"}, [], {
    namespaceURI: svgNamespace,
    rect: {top: 30, left: 0, width: 10, height: 10},
  });
  const absolute = new FixtureElement("image", {href: "https://cdn.example.test/pages/003.png"}, [], {
    namespaceURI: svgNamespace,
    rect: {top: 40, left: 0, width: 10, height: 10},
  });
  const nonSvgImage = new FixtureElement("image", {href: "/pages/not-svg.jpg"});
  const ordinaryAnchor = new FixtureElement("a", {href: "/books/chapter/1"}, [], {
    href: "/books/chapter/1",
  });
  const root = new FixtureElement("html", {}, [first, relative, xlink, absolute, nonSvgImage, ordinaryAnchor]);
  const result = await runWithFixture(new FixtureDocument(root), EmptyMutationObserver, () => scanDocument());

  assert.deepEqual(result.images, [
    "https://example.test/pages/before.jpg",
    "https://example.test/pages/001.jpg",
    "https://example.test/pages/002.webp",
    "https://cdn.example.test/pages/003.png",
  ]);
  assert.equal(result.images.includes("https://example.test/books/chapter/1"), false);
});

test("open Shadow DOMを再帰走査し、画像・背景・本文URLを表示位置で収集する", async () => {
  const nestedImage = new FixtureElement("img", {src: "/shadow/nested.jpg"}, [], {
    rect: {top: 50, left: 0, width: 10, height: 10},
  });
  const nestedHost = new FixtureElement("nested-gallery");
  const nestedRoot = new FixtureShadowRoot(nestedHost, [nestedImage]);
  nestedHost.shadowRoot = nestedRoot;
  const image = new FixtureElement("img", {src: "/shadow/001.jpg"}, [], {
    rect: {top: 10, left: 0, width: 10, height: 10},
  });
  const source = new FixtureElement("source", {srcset: "/shadow/002.jpg 1x, /shadow/002-large.jpg 2x"}, [], {
    rect: {top: 20, left: 0, width: 10, height: 10},
  });
  const background = new FixtureElement("div", {}, [], {
    backgroundImage: 'url("/shadow/003.webp")',
    rect: {top: 30, left: 0, width: 10, height: 10},
  });
  const body = new FixtureElement("p", {}, [], {
    textContent: "https://cdn.example.test/shadow/body.gif",
    rect: {top: 40, left: 0, width: 10, height: 10},
  });
  const host = new FixtureElement("image-gallery");
  const shadowRoot = new FixtureShadowRoot(host, [image, source, background, body, nestedHost]);
  host.shadowRoot = shadowRoot;
  const closedHost = new FixtureElement("closed-gallery");
  closedHost.closedRoot = new FixtureShadowRoot(closedHost, [
    new FixtureElement("img", {src: "https://cdn.example.test/shadow/closed.jpg"}),
  ]);
  const root = new FixtureElement("html", {}, [host, closedHost]);
  const result = await runWithFixture(new FixtureDocument(root), EmptyMutationObserver, () => scanDocument());

  assert.deepEqual(result.images, [
    "https://example.test/shadow/001.jpg",
    "https://example.test/shadow/002-large.jpg",
    "https://example.test/shadow/003.webp",
    "https://example.test/shadow/nested.jpg",
    "https://cdn.example.test/shadow/body.gif",
  ]);
  assert.equal(result.images.some(url => url.includes("closed.jpg")), false);
});

test("open Shadow DOMの短時間内の追加・変更・削除を監視する", async () => {
  const base = "https://cdn.example.test/shadow/";
  const changedImage = new FixtureElement("img", {src: `${base}old.jpg`});
  const removedImage = new FixtureElement("img", {src: `${base}removed.jpg`});
  const host = new FixtureElement("image-gallery");
  const shadowRoot = new FixtureShadowRoot(host, [changedImage, removedImage]);
  host.shadowRoot = shadowRoot;
  const root = new FixtureElement("html", {}, [host]);
  const lateImage = new FixtureElement("img", {src: `${base}late.jpg`});
  let observerCallback;
  let observedTargets = [];
  let changed = false;
  class ShadowMutationObserver extends EmptyMutationObserver {
    constructor(callback) {
      super();
      observerCallback = callback;
    }
    observe(target) { observedTargets.push(target); }
  }

  const result = await runWithFixture(new FixtureDocument(root), ShadowMutationObserver, () => {
    globalThis.setTimeout = (callback, delay) => {
      if (delay === 800) return 0;
      if (delay === 250 && !changed) {
        changed = true;
        changedImage.attributesMap.set("src", `${base}changed.jpg`);
        changedImage.src = `${base}changed.jpg`;
        shadowRoot.children = shadowRoot.children.filter(child => child !== removedImage);
        removedImage.parentElement = null;
        removedImage.parentNode = null;
        shadowRoot.appendChild(lateImage);
        observerCallback([
          {type: "attributes", target: changedImage},
          {type: "childList", addedNodes: [lateImage], removedNodes: [removedImage]},
        ]);
      }
      callback();
      return 0;
    };
    return scanDocument();
  });

  assert.ok(observedTargets.includes(shadowRoot));
  assert.ok(result.images.includes(`${base}changed.jpg`));
  assert.ok(result.images.includes(`${base}late.jpg`));
  assert.equal(result.images.includes(`${base}old.jpg`), false);
  assert.equal(result.images.includes(`${base}removed.jpg`), false);
});

test("srcsetの空白なし区切りとURL内のカンマを区別する", async () => {
  const root = new FixtureElement("html", {}, [
    new FixtureElement("source", {srcset: "small.jpg,large.jpg"}),
    new FixtureElement("source", {srcset: "spaced-small.jpg, spaced-large.jpg"}),
    new FixtureElement("source", {srcset: "density-small.jpg 1x,density-large.jpg 2x"}),
    new FixtureElement("source", {srcset: "/scan,page.jpg,/another.jpg"}),
    new FixtureElement("source", {srcset: "small.gif,large.gif"}),
    new FixtureElement("source", {srcset: "spaced-small.gif, spaced-large.gif"}),
    new FixtureElement("source", {srcset: "density-small.gif 1x,density-large.gif 2x"}),
    new FixtureElement("source", {srcset: "/scan,page.gif,/another.gif"}),
  ]);
  const result = await runWithFixture(new FixtureDocument(root), EmptyMutationObserver, () => scanDocument());

  assert.ok(result.images.includes("https://example.test/books/small.jpg"));
  assert.ok(result.images.includes("https://example.test/books/large.jpg"));
  assert.ok(result.images.includes("https://example.test/books/spaced-small.jpg"));
  assert.ok(result.images.includes("https://example.test/books/spaced-large.jpg"));
  assert.ok(result.images.includes("https://example.test/books/density-large.jpg"));
  assert.equal(result.images.includes("https://example.test/books/density-small.jpg"), false);
  assert.ok(result.images.includes("https://example.test/scan,page.jpg"));
  assert.ok(result.images.includes("https://example.test/another.jpg"));
  assert.equal(result.images.some(url => url.includes("small.jpg,large.jpg")), false);
  assert.ok(result.images.includes("https://example.test/books/small.gif"));
  assert.ok(result.images.includes("https://example.test/books/large.gif"));
  assert.ok(result.images.includes("https://example.test/books/spaced-small.gif"));
  assert.ok(result.images.includes("https://example.test/books/spaced-large.gif"));
  assert.ok(result.images.includes("https://example.test/books/density-large.gif"));
  assert.equal(result.images.includes("https://example.test/books/density-small.gif"), false);
  assert.ok(result.images.includes("https://example.test/scan,page.gif"));
  assert.ok(result.images.includes("https://example.test/another.gif"));
  assert.equal(result.images.some(url => url.includes("small.gif,large.gif")), false);
});

test("srcset末尾の区切りだけを除き、URL内部のカンマ・NBSP・符号化済みカンマを保つ", async () => {
  const cases = [
    ["single.jpg,", "single.jpg"],
    ["multiple.jpg,,,", "multiple.jpg"],
    ["spaces.jpg,,, \t", "spaces.jpg"],
    ["/scan,page.jpg,,,", "/scan,page.jpg"],
    ["/nbsp.jpg\u00a0,,,", "/nbsp.jpg%C2%A0"],
    ["/encoded.jpg%2C,,,", "/encoded.jpg%2C"],
    ["/query.jpg?value=a,b,,,", "/query.jpg?value=a,b"],
  ];
  const root = new FixtureElement("html", {}, cases.map(([srcset]) => new FixtureElement("source", {srcset})));
  const result = await runWithFixture(new FixtureDocument(root), EmptyMutationObserver, () => scanDocument());
  const expected = cases.map(([, url]) => new URL(url, "https://example.test/books/chapter").href);
  assert.deepEqual(result.images, expected);
  assert.deepEqual(result.media.map(item => item.url), expected);
});

test("表示位置を優先し、meta先行の重複URLと位置のない候補を補正する", async () => {
  const topImage = new FixtureElement("img", {
    src: "https://cdn.example.test/pages/top.jpg",
  }, [], {rect: {top: 10, left: 20, width: 10, height: 10}});
  const leftImage = new FixtureElement("img", {
    src: "https://cdn.example.test/pages/left.jpg",
  }, [], {rect: {top: 10, left: 5, width: 10, height: 10}});
  const sharedMeta = new FixtureElement("meta", {
    property: "og:image",
    content: "https://cdn.example.test/pages/top.jpg",
  });
  const metadataOnly = new FixtureElement("meta", {
    property: "og:image",
    content: "https://cdn.example.test/pages/meta-only.jpg",
  });
  const root = new FixtureElement("html", {}, [sharedMeta, topImage, leftImage, metadataOnly]);
  const result = await runWithFixture(new FixtureDocument(root), EmptyMutationObserver, () => scanDocument());

  assert.deepEqual(result.images, [
    "https://cdn.example.test/pages/left.jpg",
    "https://cdn.example.test/pages/top.jpg",
    "https://cdn.example.test/pages/meta-only.jpg",
  ]);
});

test("非表示の要素を後置し、同じ画像は表示中の位置を使う", async () => {
  const url = "https://cdn.example.test/pages/shared.jpg";
  const hidden = new FixtureElement("img", {src: url}, [], {
    display: "none", rect: {top: 0, left: 0, width: 10, height: 10},
  });
  const visible = new FixtureElement("img", {src: url}, [], {
    rect: {top: 20, left: 0, width: 10, height: 10},
  });
  const first = new FixtureElement("img", {src: "https://cdn.example.test/pages/first.jpg"}, [], {
    rect: {top: 10, left: 0, width: 10, height: 10},
  });
  const hiddenOnly = new FixtureElement("img", {src: "https://cdn.example.test/pages/hidden.jpg"}, [], {
    display: "none", rect: {top: 0, left: 0, width: 10, height: 10},
  });
  const zeroSize = new FixtureElement("img", {src: "https://cdn.example.test/pages/zero.jpg"}, [], {
    rect: {top: 0, left: 0, width: 0, height: 0},
  });
  const samePosition = new FixtureElement("img", {src: "https://cdn.example.test/pages/same.jpg"}, [], {
    rect: {top: 0, left: 0, width: 10, height: 10},
  });
  const root = new FixtureElement("html", {}, [hidden, first, visible, hiddenOnly, zeroSize, samePosition]);
  const result = await runWithFixture(new FixtureDocument(root), EmptyMutationObserver, () => scanDocument());
  assert.deepEqual(result.images, [
    "https://cdn.example.test/pages/same.jpg",
    "https://cdn.example.test/pages/first.jpg",
    url,
    "https://cdn.example.test/pages/hidden.jpg",
    "https://cdn.example.test/pages/zero.jpg",
  ]);
});

test("短い監視時間内に追加された画像を収集する", async () => {
  const root = new FixtureElement("html");
  const initialImage = new FixtureElement("img", {src: "https://cdn.example.test/pages/initial.jpg"}, [], {
    rect: {top: 100, left: 0, width: 10, height: 10},
  });
  root.appendChild(initialImage);
  const lateImage = new FixtureElement("img", {src: "https://cdn.example.test/pages/late.jpg"});
  lateImage.rect = {top: 10, left: 0, width: 10, height: 10};
  let observer;
  class DelayedMutationObserver {
    constructor(callback) {
      observer = {callback};
    }
    observe() {}
    disconnect() {}
  }
  const document = new FixtureDocument(root);
  const result = await runWithFixture(document, DelayedMutationObserver, () => {
    globalThis.setTimeout = (callback, delay) => {
      if (delay === 800) {
        root.appendChild(lateImage);
        observer.callback([{type: "childList", addedNodes: [lateImage]}]);
      }
      callback();
      return 0;
    };
    return scanDocument();
  });
  assert.deepEqual(result.images, [
    "https://cdn.example.test/pages/late.jpg",
    "https://cdn.example.test/pages/initial.jpg",
  ]);
  assert.ok(result.images.includes("https://cdn.example.test/pages/late.jpg"));
});

test("短い監視時間内に追加されたscriptとstyleの本文URLを収集する", async () => {
  const root = new FixtureElement("html");
  const lateScript = new FixtureElement("script", {}, [], {
    textContent: 'const image = "https://cdn.example.test/pages/late-script.jpg";',
  });
  const lateStyle = new FixtureElement("style", {}, [], {
    textContent: 'background-image: url("https://cdn.example.test/pages/late-style.webp");',
  });
  let observer;
  class DelayedMutationObserver {
    constructor(callback) { observer = {callback}; }
    observe() {}
    disconnect() {}
  }
  const result = await runWithFixture(new FixtureDocument(root), DelayedMutationObserver, () => {
    globalThis.setTimeout = (callback, delay) => {
      if (delay === 800) {
        root.appendChild(lateScript);
        root.appendChild(lateStyle);
        observer.callback([{type: "childList", addedNodes: [lateScript, lateStyle]}]);
      }
      callback();
      return 0;
    };
    return scanDocument();
  });

  assert.ok(result.images.includes("https://cdn.example.test/pages/late-script.jpg"));
  assert.ok(result.images.includes("https://cdn.example.test/pages/late-style.webp"));
});

test("監視中に空の独自属性へ設定された画像URLを収集する", async () => {
  const base = "https://cdn.example.test/pages/";
  const lazy = new FixtureElement("div", {"data-zoom-image": ""});
  const root = new FixtureElement("html", {}, [lazy]);
  let observerCallback;
  let mutated = false;
  class ArbitraryAttributeObserver extends EmptyMutationObserver {
    constructor(callback) {
      super();
      observerCallback = callback;
    }
  }

  const result = await runWithFixture(new FixtureDocument(root), ArbitraryAttributeObserver, () => {
    globalThis.setTimeout = (callback, delay) => {
      if (delay === 800) return 1;
      if (delay === 250 && !mutated) {
        mutated = true;
        lazy.attributesMap.set("data-zoom-image", `${base}001.jpg`);
        observerCallback([{type: "attributes", target: lazy, attributeName: "data-zoom-image"}]);
        return 2;
      }
      callback();
      return 3;
    };
    return scanDocument();
  });

  assert.deepEqual(result.images, [`${base}001.jpg`]);
});

test("属性の差し替え後は古い候補だけを除き、別の検出元の候補を残す", async () => {
  const base = "https://cdn.example.test/pages/";
  const image = new FixtureElement("img", {src: `${base}placeholder.jpg`});
  const srcset = new FixtureElement("source", {srcset: `${base}old-srcset.jpg 2x`});
  const lazy = new FixtureElement("img", {"data-src": `${base}old-lazy.jpg`});
  const shared = new FixtureElement("img", {src: `${base}shared.jpg`});
  const otherShared = new FixtureElement("img", {src: `${base}shared.jpg`});
  const text = new FixtureElement("script", {}, [], {
    textContent: `const cover = "${base}text-shared.jpg";`,
  });
  const textShared = new FixtureElement("img", {src: `${base}text-shared.jpg`});
  const root = new FixtureElement("html", {}, [image, srcset, lazy, shared, otherShared, text, textShared]);
  let observerCallback;
  let mutated = false;
  class ChangingObserver extends EmptyMutationObserver {
    constructor(callback) {
      super();
      observerCallback = callback;
    }
  }

  const result = await runWithFixture(new FixtureDocument(root), ChangingObserver, () => {
    globalThis.setTimeout = (callback, delay) => {
      if (delay === 800) return 1;
      if (delay === 250 && !mutated) {
        mutated = true;
        image.attributesMap.set("src", `${base}page-001.jpg`);
        image.src = `${base}page-001.jpg`;
        srcset.attributesMap.set("srcset", `${base}new-srcset.jpg 2x`);
        lazy.attributesMap.set("data-src", `${base}new-lazy.jpg`);
        shared.attributesMap.set("src", `${base}new-shared.jpg`);
        shared.src = `${base}new-shared.jpg`;
        textShared.attributesMap.set("src", `${base}new-text.jpg`);
        textShared.src = `${base}new-text.jpg`;
        observerCallback([image, srcset, lazy, shared, textShared].map(target => ({type: "attributes", target})));
        return 2;
      }
      callback();
      return 3;
    };
    return scanDocument();
  });

  for (const name of ["placeholder", "old-srcset", "old-lazy"]) {
    assert.equal(result.images.includes(`${base}${name}.jpg`), false, name);
  }
  for (const name of ["page-001", "new-srcset", "new-lazy", "new-shared", "new-text", "shared", "text-shared"]) {
    assert.ok(result.images.includes(`${base}${name}.jpg`), name);
  }
});

test("削除された要素と子孫の候補を除き、現存する検出元と本文由来の候補を残す", async () => {
  const base = "https://cdn.example.test/pages/";
  const removedImage = new FixtureElement("img", {src: `${base}removed.jpg`});
  const removedChild = new FixtureElement("img", {src: `${base}child.jpg`});
  const removedParent = new FixtureElement("div", {}, [removedChild]);
  const sharedRemoved = new FixtureElement("img", {src: `${base}shared.jpg`});
  const sharedPresent = new FixtureElement("img", {src: `${base}shared.jpg`});
  const textRemoved = new FixtureElement("img", {src: `${base}text-shared.jpg`});
  const script = new FixtureElement("script", {}, [], {textContent: `const image = "${base}text-shared.jpg";`});
  const removedScript = new FixtureElement("script", {}, [], {textContent: `const image = "${base}removed-script.jpg";`});
  const removedStyle = new FixtureElement("style", {}, [], {textContent: `background: url("${base}removed-style.jpg")`});
  const moved = new FixtureElement("img", {src: `${base}moved.jpg`});
  const late = new FixtureElement("img", {src: `${base}late.jpg`});
  const root = new FixtureElement("html", {}, [removedImage, removedParent, sharedRemoved, sharedPresent, textRemoved, script, removedScript, removedStyle, moved]);
  let observerCallback;
  let mutated = false;
  class RemovingObserver extends EmptyMutationObserver {
    constructor(callback) {
      super();
      observerCallback = callback;
    }
  }

  const result = await runWithFixture(new FixtureDocument(root), RemovingObserver, () => {
    globalThis.setTimeout = (callback, delay) => {
      if (delay === 800) return 1;
      if (delay === 250 && !mutated) {
        mutated = true;
        const removed = [removedImage, removedParent, sharedRemoved, textRemoved, removedScript, removedStyle, moved];
        root.children = root.children.filter(child => !removed.includes(child));
        for (const element of removed) element.parentElement = null;
        root.appendChild(moved);
        root.appendChild(late);
        observerCallback([{type: "childList", removedNodes: removed, addedNodes: [moved, late]}]);
        return 2;
      }
      callback();
      return 3;
    };
    return scanDocument();
  });

  for (const name of ["removed", "child", "removed-script", "removed-style"])
    assert.equal(result.images.includes(`${base}${name}.jpg`), false, name);
  for (const name of ["shared", "text-shared", "moved", "late"]) {
    assert.ok(result.images.includes(`${base}${name}.jpg`), name);
  }
});

test("mediaは画像・GIF・直接MP4/WebMを形式別に返し、サムネイルやblobを動画にしない", async () => {
  const gifImage = new FixtureElement("img", {src: "https://cdn.example.test/media/animated?format=gif"});
  const thumbnail = new FixtureElement("img", {src: "https://cdn.example.test/media/poster.jpg"});
  const videoSource = new FixtureElement("source", {
    src: "https://cdn.example.test/media/movie.webm",
    type: "video/webm",
  });
  const video = new FixtureElement("video", {
    src: "blob:https://example.test/session-only",
    poster: "https://cdn.example.test/media/poster-only.mp4",
  }, [videoSource]);
  const standaloneSource = new FixtureElement("source", {src: "https://cdn.example.test/media/direct.mp4"});
  const root = new FixtureElement("html", {}, [gifImage, thumbnail, video, standaloneSource]);
  const result = await runWithFixture(new FixtureDocument(root), EmptyMutationObserver, () => scanDocument());

  assert.ok(result.images.includes("https://cdn.example.test/media/animated?format=gif"));
  assert.ok(result.images.includes("https://cdn.example.test/media/poster.jpg"));
  assert.equal(result.images.includes("https://cdn.example.test/media/movie.webm"), false);
  assert.equal(result.images.includes("https://cdn.example.test/media/direct.mp4"), false);
  assert.deepEqual(result.media, [
    {url: "https://cdn.example.test/media/animated?format=gif", kind: "gif"},
    {url: "https://cdn.example.test/media/poster.jpg", kind: "image"},
    {url: "https://cdn.example.test/media/movie.webm", kind: "video"},
    {url: "https://cdn.example.test/media/direct.mp4", kind: "video"},
  ]);
});

test("公開script JSONのvideo_infoから各動画の最高bitrate MP4だけを収集する", async () => {
  const json = {
    data: {
      media: [
        {
          type: "video",
          video_info: {
            variants: [
              {content_type: "application/x-mpegURL", bitrate: 2_000_000, url: "https://video.example.test/playlist.m3u8"},
              {content_type: "video/mp4", bitrate: 256_000, url: "https://video.example.test/low.mp4"},
              {content_type: "video/mp4; codecs=avc1", bitrate: 832_000, url: "https://video.example.test/high.mp4"},
            ]
          },
        },
        {
          type: "animated_gif",
          video_info: {
            variants: [
              {content_type: "video/mp4", bitrate: 0, url: "https://video.example.test/animated-gif.mp4"},
            ]
          },
        },
      ],
    },
  };
  const script = new FixtureElement("script", {}, [], {textContent: `window.__INITIAL_STATE__ = ${JSON.stringify(json)};`});
  const root = new FixtureElement("html", {}, [script]);
  const result = await runWithFixture(new FixtureDocument(root), EmptyMutationObserver, () => scanDocument());

  assert.deepEqual(result.media, [
    {url: "https://video.example.test/high.mp4", kind: "video"},
    {url: "https://video.example.test/animated-gif.mp4", kind: "video"},
  ]);
  assert.equal(result.media.some(candidate => candidate.url.endsWith("playlist.m3u8")), false);
  assert.equal(result.media.some(candidate => candidate.url.endsWith("low.mp4")), false);
});

test("GIF拡張子とformat=gifはscript・本文からもGIF候補として収集する", async () => {
  const script = new FixtureElement("script", {}, [], {
    textContent: 'const first = "https://cdn.example.test/media/script.gif?size=large"; const second = "https://cdn.example.test/media/format?format=gif";',
  });
  const paragraph = new FixtureElement("p", {}, [], {
    textContent: "https://cdn.example.test/media/body?format=gif",
  });
  const root = new FixtureElement("html", {}, [script, paragraph]);
  const result = await runWithFixture(new FixtureDocument(root), EmptyMutationObserver, () => scanDocument());

  assert.deepEqual(result.media, [
    {url: "https://cdn.example.test/media/script.gif?size=large", kind: "gif"},
    {url: "https://cdn.example.test/media/format?format=gif", kind: "gif"},
    {url: "https://cdn.example.test/media/body?format=gif", kind: "gif"},
  ]);
});

test("GIFの種類判定はグループ表示と同じ形式指定・大文字小文字・優先順位を使う", async () => {
  const cases = [
    ["animation.gif", "gif"],
    ["animation.GIF", "gif"],
    ["image?format=gif", "gif"],
    ["image?fmt=gif", "gif"],
    ["image?fm=gif", "gif"],
    ["image?FORMAT=GIF", "gif"],
    ["image?Fmt=GiF", "gif"],
    ["image?FM=GIF", "gif"],
    ["animation.jpg?fm=gif", "gif"],
    ["image?fm=x-gif", "gif"],
    ["animation.gif?fmt=png", "image"],
    ["image?fm=png&format=gif", "image"],
    ["image?format=&fmt=gif", "image"],
    ["image?format=gif&fm=png", "gif"],
    ["image?filename=gif", "image"],
    ["image?formatHint=gif", "image"],
    ["image?fmt=gif-preview", "image"],
    ["image?fm=image/gif", "image"],
  ].map(([path, kind]) => [`https://cdn.example.test/media/${path}`, kind]);
  const root = new FixtureElement("html", {}, cases.map(([src]) => new FixtureElement("img", {src})));
  const result = await runWithFixture(new FixtureDocument(root), EmptyMutationObserver, () => scanDocument());
  for (const [url, kind] of cases) {
    assert.equal(result.media.find(item => item.url === url)?.kind, kind, url);
    const [group] = Object.values(groupMediaImages([url]));
    assert.equal(group.label.startsWith("GIF ·"), kind === "gif", url);
  }
});

test("fmt・fmのGIF指定はscript・本文・属性からも収集する", async () => {
  const urls = ["script?fmt=gif", "body?FM=GIF", "attribute?Fmt=GiF"]
    .map(path => `https://cdn.example.test/media/${path}`);
  const root = new FixtureElement("html", {}, [
    new FixtureElement("script", {}, [], {textContent: `const animation = "${urls[0]}";`}),
    new FixtureElement("p", {}, [], {textContent: urls[1]}),
    new FixtureElement("div", {"data-media": urls[2]}),
  ]);
  const result = await runWithFixture(new FixtureDocument(root), EmptyMutationObserver, () => scanDocument());
  assert.deepEqual(new Set(result.media.map(item => item.url)), new Set(urls));
  assert.ok(result.media.every(item => item.kind === "gif"));
});

async function scanWithMutation(root, mutate) {
  let observerCallback;
  let mutated = false;
  class ChangingObserver extends EmptyMutationObserver {
    constructor(callback) {
      super();
      observerCallback = callback;
    }
  }
  return runWithFixture(new FixtureDocument(root), ChangingObserver, () => {
    globalThis.setTimeout = (callback, delay) => {
      if (delay === 800) return 1;
      if (delay === 250 && !mutated) {
        mutated = true;
        observerCallback(mutate());
        return 2;
      }
      callback();
      return 3;
    };
    return scanDocument();
  });
}

test("画像とメディアを同じ表示位置順で返し、位置がない候補は末尾でGIFの種類を保持する", async () => {
  const base = "https://cdn.example.test/media/";
  const bottom = new FixtureElement("img", {src: `${base}bottom.jpg`}, [], {rect: {top: 100, left: 0, width: 10, height: 10}});
  const video = new FixtureElement("video", {src: `${base}movie.mp4`});
  const top = new FixtureElement("img", {src: `${base}top.jpg`}, [], {rect: {top: 0, left: 0, width: 10, height: 10}});
  const gifVideo = new FixtureElement("video", {src: `${base}animation.gif`, type: "video/mp4"});
  const gifImage = new FixtureElement("img", {src: `${base}animation.gif`});
  const unusable = new FixtureElement("img", {src: "mailto:unfetchable"});
  const root = new FixtureElement("html", {}, [bottom, video, top, gifVideo, gifImage, unusable]);
  const result = await runWithFixture(new FixtureDocument(root), EmptyMutationObserver, () => scanDocument());
  assert.deepEqual(result.images, [`${base}top.jpg`, `${base}bottom.jpg`, `${base}animation.gif`, "mailto:unfetchable"]);
  assert.deepEqual(result.media, [
    {url: `${base}top.jpg`, kind: "image"},
    {url: `${base}bottom.jpg`, kind: "image"},
    {url: `${base}movie.mp4`, kind: "video"},
    {url: `${base}animation.gif`, kind: "gif"},
  ]);
});

test("画像の根拠を差し替えても同じURLの動画を残し、最後のGIF根拠の削除を両方に反映する", async () => {
  const base = "https://cdn.example.test/media/";
  const image = new FixtureElement("img", {src: `${base}shared.mp4`});
  const video = new FixtureElement("video", {src: `${base}shared.mp4`});
  const keepGif = new FixtureElement("img", {src: `${base}keep.gif`});
  const removeGif = new FixtureElement("img", {src: `${base}removed.gif`});
  const root = new FixtureElement("html", {}, [image, video, keepGif, removeGif]);
  const result = await scanWithMutation(root, () => {
    image.attributesMap.set("src", `${base}replacement.jpg`);
    image.src = `${base}replacement.jpg`;
    root.children = root.children.filter(child => child !== removeGif);
    removeGif.parentElement = null;
    return [{type: "attributes", target: image}, {type: "childList", addedNodes: [], removedNodes: [removeGif]}];
  });
  assert.deepEqual(result.images, [`${base}keep.gif`, `${base}replacement.jpg`]);
  assert.deepEqual(result.media, [
    {url: `${base}shared.mp4`, kind: "video"},
    {url: `${base}keep.gif`, kind: "gif"},
    {url: `${base}replacement.jpg`, kind: "image"},
  ]);
});

test("共有URLの一つの根拠を削除しても画像と確定済みのメディア種類・検出順を維持する", async () => {
  const base = "https://cdn.example.test/media/";
  const video = new FixtureElement("video", {src: `${base}shared`, type: "video/mp4"});
  const image = new FixtureElement("img", {src: `${base}shared`});
  const later = new FixtureElement("img", {src: `${base}later.jpg`});
  const root = new FixtureElement("html", {}, [video, image, later]);
  const result = await scanWithMutation(root, () => {
    root.children = root.children.filter(child => child !== video);
    video.parentElement = null;
    return [{type: "childList", addedNodes: [], removedNodes: [video]}];
  });
  assert.deepEqual(result.images, [`${base}shared`, `${base}later.jpg`]);
  assert.deepEqual(result.media, [{url: `${base}shared`, kind: "video"}, {url: `${base}later.jpg`, kind: "image"}]);
});

test("同じ要素とURLの画像根拠が動画へ変わると、後から再発見した画像だけ検出順を更新する", async () => {
  const base = "https://cdn.example.test/media/";
  const source = new FixtureElement("source", {src: `${base}shared`, type: "image/png"});
  const later = new FixtureElement("img", {src: `${base}later.jpg`});
  const rediscovered = new FixtureElement("img", {src: `${base}shared`});
  const root = new FixtureElement("html", {}, [source, later]);
  const result = await scanWithMutation(root, () => {
    source.attributesMap.set("type", "video/mp4");
    root.appendChild(rediscovered);
    return [{type: "attributes", target: source}, {type: "childList", addedNodes: [rediscovered], removedNodes: []}];
  });
  assert.deepEqual(result.images, [`${base}later.jpg`, `${base}shared`]);
  assert.deepEqual(result.media, [{url: `${base}shared`, kind: "video"}, {url: `${base}later.jpg`, kind: "image"}]);
});

test("背景の最終照合は未変更要素の本文・属性を再収集しない", async () => {
  const image = new FixtureElement("div", {"data-src": "https://cdn.example.test/attribute.jpg"}, [], {
    backgroundImage: 'url("https://cdn.example.test/stable.gif")',
    textContent: "https://cdn.example.test/text.jpg",
  });
  const root = new FixtureElement("html", {}, [image]);
  let attributeReads = 0;
  const getAttributes = Object.getOwnPropertyDescriptor(FixtureElement.prototype, "attributes").get;
  Object.defineProperty(image, "attributes", {
    get() {
      attributeReads += 1;
      return getAttributes.call(this);
    }
  });
  const result = await runWithFixture(new FixtureDocument(root), EmptyMutationObserver, () => scanDocument());
  assert.equal(attributeReads, 1);
  assert.deepEqual(new Set(result.images), new Set([
    "https://cdn.example.test/stable.gif",
    "https://cdn.example.test/text.jpg",
    "https://cdn.example.test/attribute.jpg",
  ]));
});

test("背景の最終照合中も20秒期限を確認し、部分結果を返さず監視を解放する", async () => {
  const image = new FixtureElement("div", {}, [], {backgroundImage: 'url("https://cdn.example.test/background.jpg")'});
  const root = new FixtureElement("html", {}, [image]);
  let now = 0;
  let backgroundReads = 0;
  let disconnected = false;
  class TrackingObserver extends EmptyMutationObserver {
    disconnect() { disconnected = true; }
  }
  const previousPerformance = globalThis.performance;
  try {
    await runWithFixture(new FixtureDocument(root), TrackingObserver, async () => {
      Object.defineProperty(globalThis, "performance", {configurable: true, value: {now: () => now}});
      globalThis.getComputedStyle = (element, pseudo) => {
        if (!pseudo && element === image && ++backgroundReads === 2) now = 20_001;
        return {backgroundImage: element.backgroundImage};
      };
      await assert.rejects(scanDocument(), /20 second deadline/);
    });
  } finally {
    Object.defineProperty(globalThis, "performance", {configurable: true, value: previousPerformance});
  }
  assert.equal(backgroundReads, 2);
  assert.equal(disconnected, true);
});

test("本文・script・汎用属性の画像URLは最終拡張子と完全なパスを保つ", async () => {
  const paths = ["photo.jpg.webp?token=abc", "album.jpg/pages/001.png", "photo.jpeg.avif?token=abc", "photo.gif.webp?token=abc", "photo.jpg?token=abc&size=large#preview"];
  const rejected = ["photo.jpeg2000", "photo.jpg.txt?token=abc"];
  const urls = paths.map(path => `https://cdn.example.test/${path}`);
  for (const mode of ["text", "script", "data-media", "data-src"]) {
    const children = [...paths, ...rejected].map(path => {
      const url = `https://cdn.example.test/${path}`;
      return new FixtureElement(mode === "script" ? "script" : "div", mode.startsWith("data-") ? {[mode]: url} : {}, [], mode.startsWith("data-") ? {} : {textContent: mode === "script" ? JSON.stringify({image: url}) : url});
    });
    children.push(new FixtureElement("img", {src: urls[0]}));
    const result = await runWithFixture(new FixtureDocument(new FixtureElement("html", {}, children)), undefined, scanDocument);
    assert.deepEqual(new Set(result.images), new Set(urls), mode);
    assert.equal(result.media.find(item => item.url.includes("photo.gif.webp")).kind, "image");
  }
});

test("有効なJSON画像文字列のエスケープを復元し、生文字列の誤候補を残さない", async () => {
  const url = "https://cdn.example.test/photo.jpg?token=abc#preview";
  const plain = JSON.stringify({nested: [{image: url}]});
  const scripts = [plain, plain.replaceAll("/", "\\/"), plain.replaceAll("/", "\\u002f"), plain.replace(".jpg", ".\\u006apg"), plain.replace("token", "\\u0074oken")];
  for (const textContent of scripts) {
    assert.equal(JSON.parse(textContent).nested[0].image, url);
    const script = new FixtureElement("script", {type: "application/json"}, [], {textContent});
    const result = await runWithFixture(new FixtureDocument(new FixtureElement("html", {}, [script])), undefined, scanDocument);
    assert.deepEqual(result.images, [url]);
  }
});

test("JSONの配列・入れ子・重複・エスケープでも元の一覧順を保つ", async () => {
  for (const names of [["001", "002", "003"], ["zeta", "alpha", "middle"]]) {
    const urls = names.map(name => `https://cdn.example.test/${name}.png`);
    const nested = {pages: [{image: urls[0]}, {nested: [urls[1], {image: urls[2]}]}], duplicate: urls[0]};
    for (const textContent of [
      JSON.stringify(urls), JSON.stringify({pages: urls}), JSON.stringify(nested),
      JSON.stringify(nested).replaceAll("/", "\\u002f"),
      `const pages = ${JSON.stringify(urls)};`,
    ]) {
      const script = new FixtureElement("script", {}, [], {textContent});
      const result = await runWithFixture(new FixtureDocument(new FixtureElement("html", {}, [script])), undefined, scanDocument);
      assert.deepEqual(result.images, urls, textContent);
      assert.deepEqual(result.media.map(item => item.url), urls, textContent);
    }
  }
});

test("JSONの更新・削除で古い候補を除き、新しい候補の一覧順を保つ", async () => {
  const url = name => `https://cdn.example.test/${name}.png`;
  const updated = new FixtureElement("script", {}, [], {textContent: JSON.stringify({pages: [url("old")]})});
  const removed = new FixtureElement("script", {}, [], {textContent: JSON.stringify({pages: [url("removed")]})});
  const root = new FixtureElement("html", {}, [updated, removed]);
  let observerCallback, mutated = false;
  class ChangingObserver extends EmptyMutationObserver {
    constructor(callback) { super(); observerCallback = callback; }
  }
  const result = await runWithFixture(new FixtureDocument(root), ChangingObserver, () => {
    globalThis.setTimeout = (callback, delay) => {
      if (delay === 800) return 1;
      if (delay === 250 && !mutated) {
        mutated = true;
        updated.textContent = JSON.stringify({pages: [url("zeta"), {image: url("alpha")}, url("middle"), url("zeta")]});
        root.children = [updated]; removed.parentElement = null; removed.parentNode = null;
        observerCallback([
          {type: "childList", target: updated, removedNodes: [], addedNodes: [{nodeType: 3}]},
          {type: "childList", target: root, removedNodes: [removed], addedNodes: []},
        ]);
        return 2;
      }
      callback(); return 3;
    };
    return scanDocument();
  });
  assert.deepEqual(result.images, ["zeta", "alpha", "middle"].map(url));
});

test("本文の囲み括弧・句読点を区別し、URL自身の括弧とクエリを保持する", async () => {
  const base = "https://cdn.example.test/";
  const cases = [
    ["(photo.jpg)", "photo.jpg"],
    ["photo.jpg,", "photo.jpg"], ["photo.jpg.", "photo.jpg"], ["photo.jpg;", "photo.jpg"],
    ["((photo.jpg)),", "photo.jpg"],
    ["photo(1).jpg", "photo(1).jpg"], ["(photo).jpg", "(photo).jpg"],
    ["photo.jpg?token=(abc)", "photo.jpg?token=(abc)"],
    ["photo.jpg?token=a,b", "photo.jpg?token=a,b"],
    ["photo.jpg?token=abc)", "photo.jpg?token=abc)"],
    ["photo.jpg?token=abc;", "photo.jpg?token=abc;"],
    ["photo.jpg#(preview)", "photo.jpg#(preview)"],
    ["photo.jpg.webp,", "photo.jpg.webp"], ["album.jpg/pages/001.png)", "album.jpg/pages/001.png"],
    ["photo.jpeg2000,", null], ["photo.jpg.txt)", null],
  ];
  for (const [input,expected] of cases) {
    const textContent = input.startsWith("(photo.jpg") ? `(${base}${input.slice(1)}`
      : input.startsWith("((photo.jpg") ? `((${base}${input.slice(2)}` : base + input;
    const root = new FixtureElement("html", {}, [new FixtureElement("div", {}, [], {textContent})]);
    const result = await runWithFixture(new FixtureDocument(root), undefined, scanDocument);
    assert.deepEqual(result.images, expected ? [base + expected] : [], input);
  }
});


test("大量の要素でも疑似要素の照合回数は要素数に比例する", async () => {
  const root = new FixtureElement("html", {}, Array.from({length: 2500}, () => new FixtureElement("div")));
  const counts = new Map();
  const result = await runWithFixture(new FixtureDocument(root), EmptyMutationObserver, async () => {
    globalThis.getComputedStyle = (element, pseudo = "normal") => {
      const key = pseudo;
      counts.set(key, (counts.get(key) ?? 0) + 1);
      return {backgroundImage: "none", content: "none"};
    };
    return scanDocument();
  });
  assert.deepEqual(result.images, []);
  assert.equal(counts.get("::before"), 2 * 2501);
  assert.equal(counts.get("::after"), 2 * 2501);
  assert.equal(counts.get("normal"), 2 * 2501);
});

test("疑似要素の読み取り中も20秒期限で停止し監視を解放する", async () => {
  const root = new FixtureElement("html", {}, [new FixtureElement("div")]);
  let now = 0, disconnected = false;
  class Observer extends EmptyMutationObserver { disconnect() { disconnected = true; } }
  const previous = globalThis.performance;
  try {
    await runWithFixture(new FixtureDocument(root), Observer, async () => {
      Object.defineProperty(globalThis, "performance", {configurable: true, value: {now: () => now}});
      globalThis.getComputedStyle = (_element, pseudo) => {
        if (pseudo === "::before") now = 20_001;
        return {backgroundImage: "none", content: "none"};
      };
      await assert.rejects(scanDocument(), /20 second deadline/);
    });
  } finally { Object.defineProperty(globalThis, "performance", {configurable: true, value: previous}); }
  assert.equal(disconnected, true);
});


test('srcsetは密度の指数・小数とASCII空白を扱い、不正指定を除く', async () => {
  for (const [descriptor, expected] of [
    ['1e1x', 'large.jpg'], ['10x', 'large.jpg'], ['.5x', 'large.jpg'],
    ['0.5x', 'large.jpg'], ['5E-1x', 'large.jpg'], ['2x', 'big%C2%A0picture.jpg'],
    ['1.5w', 'small.jpg'], ['1e3w', 'small.jpg'], ['0w', 'small.jpg'],
    ['+2x', 'small.jpg'], ['1.x', 'small.jpg'], ['Infinityx', 'small.jpg'],
    ['1e999x', 'small.jpg'], ['2x 3x', 'small.jpg'], ['-2x', 'small.jpg'],
  ]) {
    const large = descriptor === '2x' ? 'big\u00a0picture.jpg' : 'large.jpg';
    const image = new FixtureElement('img', {srcset: `/small.jpg 0.1x, /${large} ${descriptor}`}, [], {currentSrc: 'https://example.test/small.jpg'});
    const result = await runWithFixture(new FixtureDocument(new FixtureElement('html', {}, [image])), undefined, () => scanDocument());
    assert.deepEqual(new Set(result.images), new Set(['https://example.test/small.jpg', `https://example.test/${expected}`]), descriptor);
    assert.deepEqual(new Set(result.media.map(item => item.url)), new Set(result.images), descriptor);
  }
});


test('videoの拡張子なしURLは直接候補にし、音声・分割配信・非HTTPは混ぜない', async () => {
  const root = new FixtureElement('html', {}, [
    new FixtureElement('video', {src: '/opaque-one'}),
    new FixtureElement('video', {}, [new FixtureElement('source', {src: '/opaque-two'})]),
    new FixtureElement('video', {}, [new FixtureElement('source', {src: '/opaque-three', type: 'video/mp4'})]),
    new FixtureElement('video', {src: '/movie.mp4'}), new FixtureElement('video', {src: '/movie.webm'}),
    new FixtureElement('audio', {src: '/audio'}, [new FixtureElement('source', {src: '/audio-source'})]),
    new FixtureElement('video', {}, [new FixtureElement('source', {src: '/misleading', type: 'audio/mp4'})]),
    ...['/segment.m4s', '/segment.ts', '/hls.mpd', '/video.mp4?format=dash', '/live.m3u8?format=mp4'].map(src =>
      new FixtureElement('video', {}, [new FixtureElement('source', {src, type: 'video/mp4'})])),
    new FixtureElement('video', {src: '/alternate.mpd?format=webm'}),
    ...['/live.m3u8', '/live.mpd', '/segment.m4s', '/segment.ts', '/live?format=hls', 'blob:https://example.test/id', 'data:video/mp4;base64,AA=='].map(src => new FixtureElement('video', {src})),
    new FixtureElement('video', {}, [new FixtureElement('source', {src: '/manifest', type: 'application/dash+xml'})]),
    new FixtureElement('source', {src: '/unowned'}),
  ]);
  const result = await runWithFixture(new FixtureDocument(root), undefined, () => scanDocument());
  assert.deepEqual(result.images, ['https://example.test/unowned']);
  assert.deepEqual(result.media.map(item => [item.url, item.kind]), [...['opaque-one', 'opaque-two', 'opaque-three', 'movie.mp4', 'movie.webm'].map(path => [`https://example.test/${path}`, 'video']), ['https://example.test/unowned', 'image']]);
});

for(const depth of [100,200,400])test(`親子の同一バッチ変更で同じ部分木を反復走査しない: ${depth}`,async()=>{
  const image=new FixtureElement('img',{src:'https://cdn.example.test/one.jpg'});
  const chain=[image];
  for(let i=0;i<depth;i++)chain.unshift(new FixtureElement('div',{},[chain[0]]));
  const root=new FixtureElement('html',{},[chain[0]]);
  let styleReads=0;
  const original=globalThis.getComputedStyle;
  let callback,mutated=false;
  class Observer extends EmptyMutationObserver {constructor(fn){super();callback=fn;}}
  const result=await runWithFixture(new FixtureDocument(root),Observer,()=>{
    const readStyle=globalThis.getComputedStyle;
    globalThis.getComputedStyle=(...args)=>{styleReads++;return readStyle(...args);};
    globalThis.setTimeout=(fn,delay)=>{
      if(delay===800)return 1;
      if(delay===250&&!mutated){mutated=true;callback(chain.map(target=>({type:'attributes',target,attributeName:'class'})));return 2;}
      fn();return 3;
    };
    return scanDocument();
  });
  assert.deepEqual(result.images,['https://cdn.example.test/one.jpg']);
  assert.ok(styleReads<depth*20,`computed style呼出し: ${styleReads}`);
  assert.equal(globalThis.getComputedStyle,original);
});

for(const src of ['blob:https://contoso.sharepoint.com/fixture','https://contoso.sharepoint.com/play.mpd','https://contoso.sharepoint.com/play.mp4'])test(`SharePointの動画要素の証拠を保存可能URLと分けて渡す: ${src}`,async()=>{
  const video=new FixtureElement('video',{src},[],{src,currentSrc:src});
  const root=new FixtureElement('html',{},[video]);
  const result=await runWithFixture(new FixtureDocument(root),EmptyMutationObserver,()=>{
    globalThis.location.href='https://contoso.sharepoint.com/sites/team/_layouts/15/embed.aspx?UniqueId=12345678-1234-abcd-1234-123456789abc';
    return scanDocument();
  });
  assert.equal(result.hasRecordingPlayer,true);
  if(!src.endsWith('.mp4'))assert.equal(result.media?.length??0,0);
});


test('srcset末尾のNBSPをURLの一部として保持し、誤った追加候補を作らない', async () => {
  for (const suffix of ['\u00a0', '%C2%A0']) for (const current of ['small.jpg', 'large.jpg%C2%A0']) {
    const image = new FixtureElement('img', {srcset: `/small.jpg 1x, /large.jpg${suffix} 2x`}, [], {currentSrc: `https://example.test/${current}`});
    const result = await runWithFixture(new FixtureDocument(new FixtureElement('html', {}, [image])), undefined, () => scanDocument());
    assert.deepEqual(new Set(result.images), new Set([`https://example.test/${current}`, 'https://example.test/large.jpg%C2%A0']));
    assert.deepEqual(new Set(result.media.map(item => item.url)), new Set(result.images));
  }
});

test('単一画像URLのUnicode空白を保持し、ASCIIの周辺空白と空値だけを除く', async () => {
  for (const value of ['/page.jpg\u00a0', '/page.jpg\u3000', '/page.jpg%C2%A0', '/pa\u00a0ge.jpg', '\t /page.jpg \r\n']) {
    const expected = new URL(value, 'https://example.test/').href;
    for (const attribute of ['src', 'data-src', 'data-original']) {
      const image = new FixtureElement('img', {[attribute]: value}, [], {src: '', currentSrc: ''});
      const result = await runWithFixture(new FixtureDocument(new FixtureElement('html', {}, [image])), undefined, () => scanDocument());
      assert.deepEqual(result.images, [expected]);
      assert.deepEqual(result.media.map(item => item.url), [expected]);
    }
  }
  const images = ['', ' \t\r\n', '\u0000\u001f'].map(src => new FixtureElement('img', {src}, [], {src: '', currentSrc: ''}));
  const result = await runWithFixture(new FixtureDocument(new FixtureElement('html', {}, images)), undefined, () => scanDocument());
  assert.deepEqual(result.images, []);
});

test('srcsetの指定省略は密度と比較するとき1xになり、幅と未指定だけの候補を維持する', async () => {
  for (const [srcset, names] of [
    ['/full.png, /half.png 0.5x', ['full']],
    ['/half.png 0.5x, /full.png', ['full']],
    ['/full.png , /half.png 0.5x', ['full']],
    ['/full.png 1x, /half.png 0.5x', ['full']],
    ['/full.png, /double.png 2x', ['double']],
    ['/double.png 2x, /full.png', ['double']],
    ['/full.png, /half.png', ['full', 'half']],
    ['/full.png, /half.png 500w, /wide.png 1000w', ['wide']],
  ]) {
    const source = new FixtureElement('source', {srcset});
    const result = await runWithFixture(new FixtureDocument(new FixtureElement('html', {}, [source])), undefined, () => scanDocument());
    assert.deepEqual(result.images, names.map(name => `https://example.test/${name}.png`), srcset);
  }
});
