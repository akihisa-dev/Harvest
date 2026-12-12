import {extensionFile} from "./support/extension-files.mjs";
import {startServer, launchBrowser} from "./support/browser.mjs";
import assert from "node:assert/strict";
import test from "node:test";


async function serve(t, {sharedPoster = false} = {}) {
  const server = await startServer(t, async (request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
      if (pathname === "/test.html") {
        response.writeHead(200, {"content-type": "text/html"});
        response.end(`<!doctype html><html><head><link rel="stylesheet" href="/app/style.css"><link rel="stylesheet" href="/app/viewer-motion.css"></head><body>
          <main><section id="results" class="results"></section>
            <section id="viewer" class="viewer" hidden><p id="empty"></p><div id="page"><div id="stage" class="viewer-stage"><img id="image"></div><button id="previous"></button><button id="next"></button><span id="position"></span><p id="filename"></p><ol id="thumbnails"></ol><button id="zoom-in"></button><button id="zoom-out"></button><button id="zoom-reset"></button></div></section>
          </main><button id="toggle"></button>
          <script type="module">
            import {createViewerController} from "/app/panel/viewer-controller.js";
            import {createImagePreviewLoader} from "/app/media/image-preview.js";
            const png = "data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=";
            const pages = [1, 2].map(index => ({url: "https://images.example.test/" + index + ".jpg", sourcePage: "https://source.example.test"}));
            if (${sharedPoster}) {
              pages.forEach((item, index) => {
                item.url = "https://images.example.test/" + (index + 1) + ".mp4";
                item.kind = "video";
                item.previewUrl = "https://images.example.test/shared.gif";
              });
            }
            const get = selector => document.querySelector(selector);
            const bindings = new Map();
            let pendingLoads = 0;
            const eagerBindings = new Map();
            const actualPreviewLoader = ${sharedPoster} ? createImagePreviewLoader() : null;
            const previewLoader = actualPreviewLoader ? {
              set(image, item, eager = false) {
                actualPreviewLoader.set(image, item, eager);
                bindings.set(image, item.url);
                eagerBindings.set(image, eager);
              },
              clearImage(image) {
                actualPreviewLoader.clearImage(image);
                bindings.delete(image);
                eagerBindings.delete(image);
              },
            } : {
              set(image, item) {
                bindings.set(image, item.url);
                delete image.dataset.previewFailed;
                const value = item.url.endsWith("/1.jpg") ? png : "delay";
                if (value === png) image.src = png;
                else {
                  pendingLoads++;
                  setTimeout(() => {
                    pendingLoads--;
                    if (bindings.get(image) === item.url) image.src = png;
                  }, 350);
                }
                image.dataset.previewUrl = item.url;
              },
              clearImage(image) { bindings.delete(image); image.removeAttribute("src"); },
            };
            const elements = {
              toggle: get("#toggle"), viewer: get("#viewer"), empty: get("#empty"), page: get("#page"),
              previous: get("#previous"), next: get("#next"), position: get("#position"), stage: get("#stage"),
              image: get("#image"), filename: get("#filename"), thumbnails: get("#thumbnails"),
              zoomIn: get("#zoom-in"), zoomOut: get("#zoom-out"), zoomReset: get("#zoom-reset"), results: get("#results"),
            };
            let controller;
            controller = createViewerController({
              elements, getPages: () => {window.__pageReads=(window.__pageReads??0)+1;return [...pages];}, getPageLabel: item => item.url, isBusy: () => false,
              getImageCount: () => pages.length, previewLoader, onChange: () => controller.render(),
            });
            window.__viewerReady = controller;
            window.__viewerFixture = {pages, bindings, eagerBindings, actualPreviewLoader, get pendingLoads() { return pendingLoads; }};
            controller.setOpen(true);
            controller.render();
          </script>
        </body></html>`);
        return;
      }
      const file = await extensionFile(pathname);
      response.writeHead(200, {"content-type": file.contentType});
      response.end(file.body);
    } catch {
      if (!response.headersSent) response.writeHead(404).end();
    }
  });

  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  return {server, url: `${baseUrl}/test.html`};
}

test("shared video posters finish transitions without another load or retained bindings", async (t) => {
  const {server, url} = await serve(t, {sharedPoster: true});
  const browser = await launchBrowser(t);
  const page = await browser.newPage({reducedMotion: "no-preference"});
  const errors = [], requests = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("https://images.example.test/**", async route => {
    requests.push(route.request().url());
    if (route.request().url().endsWith("shared.gif")) {
      await route.fulfill({status: 200, contentType: "image/gif",
        body: Buffer.from("R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=", "base64"),
        headers: {"access-control-allow-origin": "*"}});
    } else {
      await route.fulfill({status: 404, headers: {"access-control-allow-origin": "*"}});
    }
  });
  await page.goto(url);
  await page.waitForFunction(() => window.__viewerReady && document.querySelector("#image").naturalWidth > 0);
  const originalSrc = await page.locator("#image").getAttribute("src");
  await page.locator("#image").evaluate(image => {
    window.__posterLoads = 0;
    image.addEventListener("load", () => window.__posterLoads++);
  });
  const bindings = () => page.evaluate(() => ({
    total: window.__viewerFixture.bindings.size,
    eager: [...window.__viewerFixture.eagerBindings.values()].filter(Boolean).length,
    detached: [...window.__viewerFixture.bindings.keys()].filter(image => !image.isConnected).length,
  }));
  const waitForTransition = () => page.waitForFunction(() => !document.querySelector(".viewer-motion-image"), null, {timeout: 3000});
  for (const direction of ["next", "previous", "next", "previous", "next", "previous"]) {
    const motion = await page.evaluate(direction => {
      document.querySelector("#" + direction).click();
      const image = document.querySelector("#image");
      return {motion: image.dataset.motion, direction: image.dataset.direction};
    }, direction);
    assert.deepEqual(motion, {motion: "incoming", direction}, "a ready shared poster uses the normal directional transition");
    await waitForTransition();
    assert.deepEqual(await bindings(), {total: 3, eager: 2, detached: 0});
    assert.equal(await page.locator("#image").getAttribute("data-motion"), null);
    assert.equal(await page.locator("#image").getAttribute("src"), originalSrc);
  }
  assert.equal(await page.evaluate(() => window.__posterLoads), 0);
  assert.deepEqual(requests, ["https://images.example.test/shared.gif"], "switching does not fetch posters again or request video data");

  await page.evaluate(() => {
    document.querySelector("#next").click();
    document.querySelector("#previous").click();
    document.querySelector("#next").click();
    document.querySelector("#previous").click();
  });
  await waitForTransition();
  assert.deepEqual(await bindings(), {total: 3, eager: 2, detached: 0}, "rapid switching releases superseded and completed layers");

  await page.evaluate(() => {
    window.__viewerFixture.pages[1].previewUrl = "https://images.example.test/failed.gif";
    document.querySelector("#next").click();
  });
  await page.waitForFunction(() => document.querySelector("#image").dataset.previewFailed === "true");
  await waitForTransition();
  assert.deepEqual(await bindings(), {total: 3, eager: 2, detached: 0}, "fetch failure releases every outgoing binding");
  await page.evaluate(() => {
    window.__viewerFixture.pages[1].previewUrl = "https://images.example.test/shared.gif";
    document.querySelector("#previous").click();
  });
  await page.waitForFunction(() => document.querySelector("#image").naturalWidth > 0);
  await waitForTransition();
  await page.emulateMedia({reducedMotion: "reduce"});
  await page.locator("#next").evaluate(button => button.click());
  assert.equal(await page.locator(".viewer-motion-image").count(), 0);
  assert.deepEqual(await bindings(), {total: 3, eager: 2, detached: 0});
  assert.deepEqual(requests, ["https://images.example.test/shared.gif", "https://images.example.test/failed.gif"]);

  await page.emulateMedia({reducedMotion: "no-preference"});
  const cleared = await page.evaluate(() => {
    document.querySelector("#previous").click();
    const ghostsBeforeClear = document.querySelectorAll(".viewer-motion-image").length;
    window.__viewerReady.clearCurrentPage();
    window.__viewerFixture.pages.length = 0;
    window.__viewerReady.render();
    return {ghostsBeforeClear, diagnostics: window.__viewerFixture.actualPreviewLoader.diagnostics};
  });
  assert.ok(cleared.ghostsBeforeClear > 0);
  assert.deepEqual(cleared.diagnostics, {bound: 0, ready: 0, failed: 0, pending: 0});
  await waitForTransition();
  assert.deepEqual(await bindings(), {total: 0, eager: 0, detached: 0});
  assert.equal(await page.locator("#image").getAttribute("src"), null);
  assert.deepEqual(errors, []);
});

test("viewer drag follows zoom changes and ends at 100%, page changes, and pointercancel", async (t) => {
  const {server, url} = await serve(t);
  const browser = await launchBrowser(t);
  const page = await browser.newPage({reducedMotion: "reduce"});
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(url);
  await page.waitForFunction(() => Boolean(window.__viewerReady));
  await page.locator("#stage").evaluate(stage => {
    stage.style.width = "500px";
    stage.style.height = "300px";
    window.__wheels = 0;
    stage.addEventListener("wheel", () => window.__wheels++);
    stage.addEventListener("pointerdown", event => window.__pointerId = event.pointerId);
  });
  const box = await page.locator("#stage").boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const state = () => page.locator("#stage").evaluate(stage => {
    const matrix = new DOMMatrix(document.querySelector("#image").style.transform);
    return {x: matrix.e, y: matrix.f, zoom: matrix.a,
      captured: stage.hasPointerCapture(window.__pointerId), panning: stage.dataset.panning ?? null};
  });
  const wheel = async delta => {
    const count = await page.evaluate(() => window.__wheels);
    await page.mouse.wheel(0, delta);
    await page.waitForFunction(previous => window.__wheels > previous, count);
  };
  await page.locator("#zoom-in").click();
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 30, y + 20);
  assert.deepEqual(await state(), {x: 30, y: 20, zoom: 1.25, captured: true, panning: "true"});
  await wheel(2000);
  assert.deepEqual(await state(), {x: 0, y: 0, zoom: 1, captured: false, panning: null}, "100% ends the captured drag immediately");
  await page.mouse.move(x + 80, y + 40);
  assert.deepEqual(await state(), {x: 0, y: 0, zoom: 1, captured: false, panning: null});
  await wheel(-300);
  const enlarged = await state();
  assert.ok(enlarged.zoom > 1);
  await page.mouse.move(x + 90, y + 50);
  assert.deepEqual(await state(), enlarged, "zooming back in while held does not revive the old drag");
  await page.mouse.up();

  await page.locator("#zoom-reset").click();
  await page.locator("#zoom-in").click();
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 30, y + 20);
  for (const delta of [-300, 100]) {
    await wheel(delta);
    const afterZoom = await state();
    assert.ok(afterZoom.zoom > 1);
    assert.equal(afterZoom.captured, true);
    await page.mouse.move(x + 40, y + 25);
    const afterMove = await state();
    assert.ok(Math.abs(afterMove.x - afterZoom.x - 10) < 1e-8);
    assert.ok(Math.abs(afterMove.y - afterZoom.y - 5) < 1e-8);
    assert.equal(afterMove.zoom, afterZoom.zoom);
    await page.mouse.move(x + 30, y + 20);
  }
  await page.mouse.up();
  const released = await state();
  assert.equal(released.captured, false);
  assert.equal(released.panning, null);
  await page.mouse.move(x + 50, y + 30);
  assert.deepEqual(await state(), released, "pointerup preserves the final position and ends dragging");

  await page.mouse.down();
  await page.mouse.move(x + 60, y + 35);
  await page.locator("#stage").evaluate(stage => stage.dispatchEvent(new PointerEvent("pointercancel", {pointerId: window.__pointerId})));
  const canceled = await state();
  assert.equal(canceled.captured, false);
  assert.equal(canceled.panning, null);
  await page.mouse.move(x + 70, y + 40);
  assert.deepEqual(await state(), canceled);
  await page.mouse.up();

  await page.mouse.down();
  await page.mouse.move(x + 80, y + 45);
  await page.locator("#next").evaluate(button => button.click());
  assert.equal(await page.locator("#position").textContent(), "2 / 2");
  assert.deepEqual(await state(), {x: 0, y: 0, zoom: 1, captured: false, panning: null});
  await page.mouse.move(x + 90, y + 50);
  assert.deepEqual(await state(), {x: 0, y: 0, zoom: 1, captured: false, panning: null});
  await page.mouse.up();
  assert.deepEqual(errors, []);
});

test("viewer waits for the next preview before its directional transition and honors reduced motion", async (t) => {
  const {server, url} = await serve(t);
  const browser = await launchBrowser(t);
  const page = await browser.newPage();
  await page.goto(url);
  await page.waitForFunction(() => Boolean(window.__viewerReady));
  const modeTransition = await page.locator("#viewer").evaluate(element => getComputedStyle(element).transitionProperty);
  assert.match(modeTransition, /opacity/);
  assert.match(modeTransition, /display/);
  await page.waitForFunction(() => document.querySelector("#image").complete && document.querySelector("#image").naturalWidth > 0);
  await page.locator("#next").click();
  assert.equal(await page.locator(".viewer-motion-image[data-motion='holding']").count(), 1, "the previous image stays visible while the next preview loads");
  await page.waitForFunction(() => document.querySelector("#image").dataset.motion === "incoming");
  assert.equal(await page.locator("#image").getAttribute("data-direction"), "next");
  assert.equal(await page.locator(".viewer-motion-image[data-motion='outgoing']").count(), 1);
  await page.waitForFunction(() => !document.querySelector(".viewer-motion-image"));

  const retargeted = await page.evaluate(() => {
    const viewer = document.querySelector("#viewer");
    window.__viewerReady.setOpen(false);
    window.__viewerReady.render();
    getComputedStyle(viewer).opacity;
    const outgoing = viewer.getAnimations();
    outgoing.forEach(a => {
      a.pause();
      a.currentTime = 80;
    });
    const mid = Number(getComputedStyle(viewer).opacity);
    window.__viewerReady.setOpen(true);
    window.__viewerReady.render();
    getComputedStyle(viewer).opacity;
    return {mid, active: viewer.getAnimations().length};
  });
  assert.ok(retargeted.mid > 0 && retargeted.mid < 1, JSON.stringify(retargeted));
  assert.ok(retargeted.active > 0, "rapid mode changes retarget the current CSS transition");
  await page.emulateMedia({reducedMotion: "reduce"});
  await page.locator("#previous").click();
  assert.equal(await page.locator(".viewer-motion-image").count(), 0, "reduced motion skips the image transition");
});

test("viewer retargeting, failed previews and clearing release obsolete image bindings", async (t) => {
  const {server, url} = await serve(t);
  const browser = await launchBrowser(t);
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(url);
  await page.waitForFunction(() => window.__viewerReady && document.querySelector("#image").naturalWidth > 0);
  await page.evaluate(() => {
    document.querySelector("#next").click();
    document.querySelector("#previous").click();
  });
  await page.waitForFunction(() => document.querySelector("#image").dataset.direction === "previous");
  const retargeted = await page.evaluate(async () => {
    const image = document.querySelector("#image");
    for (const element of [image, ...document.querySelectorAll(".viewer-motion-image")]) {
      for (const animation of element.getAnimations()) {
        animation.pause();
        animation.currentTime = 80;
      }
    }
    document.querySelector("#next").click();
    await Promise.resolve();
    await Promise.resolve();
    const ghosts = [...document.querySelectorAll(".viewer-motion-image")];
    return {
      ghosts: ghosts.length,
      holding: ghosts.every(ghost => ghost.dataset.motion === "holding"),
      detached: [...window.__viewerFixture.bindings.keys()].filter(element => !element.isConnected).length
    };
  });
  assert.ok(retargeted.ghosts > 0 && retargeted.ghosts <= 4, JSON.stringify(retargeted));
  assert.equal(retargeted.holding, true, "interrupted animation completion does not remove the new holding images");
  assert.equal(retargeted.detached, 0, "superseded visual layers release their preview bindings");

  await page.evaluate(() => { document.querySelector("#image").dataset.previewFailed = "true"; });
  await page.waitForFunction(() => !document.querySelector(".viewer-motion-image"));
  assert.equal(await page.evaluate(() => window.__viewerFixture.bindings.size), 3,
    "failure releases outgoing images while keeping the active image and two thumbnails");

  const cleared = await page.evaluate(() => {
    document.querySelector("#previous").click();
    document.querySelector("#next").click();
    const pendingGhosts = document.querySelectorAll(".viewer-motion-image").length;
    window.__viewerReady.clearCurrentPage();
    const clearedPage = {
      ghosts: document.querySelectorAll(".viewer-motion-image").length,
      bindings: window.__viewerFixture.bindings.size,
      src: document.querySelector("#image").getAttribute("src")
    };
    window.__viewerFixture.pages.length = 0;
    window.__viewerReady.render();
    return {pendingGhosts, clearedPage, bindings: window.__viewerFixture.bindings.size};
  });
  assert.ok(cleared.pendingGhosts > 0, "the collection is cleared while an image transition is pending");
  assert.deepEqual(cleared.clearedPage, {ghosts: 0, bindings: 2, src: null},
    "clearing the current page releases its active and outgoing bindings before another render");
  assert.equal(cleared.bindings, 0);
  await page.waitForFunction(() => window.__viewerFixture.pendingLoads === 0);
  assert.equal(await page.locator(".viewer-motion-image").count(), 0);
  assert.equal(await page.locator("#image").getAttribute("src"), null, "late preview loads cannot restore cleared content");
  assert.equal(await page.locator("#image").getAttribute("data-motion"), null);
  assert.deepEqual(errors, []);
});

for (const input of ["click", "Enter"]) test(`enabled navigation preserves focus after ${input}`, async t => {
  const {url}=await serve(t),browser=await launchBrowser(t),page=await browser.newPage();
  await page.goto(url);await page.waitForFunction(()=>Boolean(window.__viewerReady));
  await page.evaluate(()=>{
    window.__viewerFixture.pages.push({...window.__viewerFixture.pages[1],url:'https://images.example.test/3.jpg'});
    window.__viewerReady.render();window.__pageReads=0;
  });
  await page.locator('#zoom-in').click();
  await page.locator('#next').focus();
  if(input==='click')await page.locator('#next').click();else await page.locator('#next').press('Enter');
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.deepEqual(await page.evaluate(()=>({reads:window.__pageReads,position:document.querySelector('#position').textContent,
    disabled:document.querySelector('#next').disabled,focus:document.activeElement?.id,zoom:document.querySelector('#zoom-reset').textContent})),
    {reads:1,position:'2 / 3',disabled:false,focus:'next',zoom:'100%'});
});

test("navigation reuses one fresh page snapshot and preserves Source and zoom reset at boundaries", async t => {
  const {url}=await serve(t),browser=await launchBrowser(t),page=await browser.newPage();
  await page.goto(url);await page.waitForFunction(()=>Boolean(window.__viewerReady));
  const read=()=>page.evaluate(()=>({reads:window.__pageReads,position:document.querySelector('#position').textContent,url:document.querySelector('#image').dataset.previewUrl,zoom:document.querySelector('#zoom-reset').textContent,nextDisabled:document.querySelector('#next').disabled,previousDisabled:document.querySelector('#previous').disabled}));
  await page.locator('#zoom-in').click();assert.equal((await read()).zoom,'125%');
  await page.evaluate(()=>window.__pageReads=0);await page.locator('#next').click();
  assert.deepEqual(await read(),{reads:1,position:'2 / 2',url:'https://images.example.test/2.jpg',zoom:'100%',nextDisabled:true,previousDisabled:false});
  await page.evaluate(()=>window.__pageReads=0);await page.locator('#previous').click();
  assert.equal((await read()).reads,1);assert.equal((await read()).position,'1 / 2');
  assert.equal((await read()).previousDisabled,true);assert.equal((await read()).nextDisabled,false);
  await page.evaluate(()=>{
    window.__viewerFixture.pages.push({url:'data:image/svg+xml,Source',sourcePage:'https://source.example.test/',selected:false});
    window.__pageReads=0;
  });
  await page.locator('#next').click();assert.equal((await read()).position,'2 / 3');assert.equal((await read()).reads,1);
  await page.evaluate(()=>window.__pageReads=0);await page.locator('#next').click();
  assert.equal((await read()).position,'3 / 3');assert.equal((await read()).url,'data:image/svg+xml,Source');assert.equal((await read()).reads,1);
  await page.evaluate(()=>{window.__viewerFixture.pages.shift();window.__pageReads=0;});
  await page.locator('#previous').click();assert.equal((await read()).position,'1 / 2');assert.equal((await read()).reads,1);
  await page.waitForTimeout(350);await page.evaluate(()=>window.__pageReads=0);
  await page.locator('#thumbnails img').first().hover();await page.mouse.wheel(0,160);
  await page.waitForFunction(()=>document.querySelector('#position').textContent==='2 / 2');
  assert.equal((await read()).reads,1);assert.equal((await read()).url,'data:image/svg+xml,Source');
});

test("failed previews opened during cooldown clear old layers and retry from the same thumbnail", async t => {
  const {url} = await serve(t, {sharedPoster: true});
  const browser = await launchBrowser(t);
  const page = await browser.newPage({reducedMotion: "no-preference"});
  let failures = 0;
  await page.route("https://images.example.test/**", async route => {
    if (route.request().url().endsWith("failed.gif") && ++failures === 1) {
      await route.fulfill({status: 503, headers: {"access-control-allow-origin": "*"}});
    } else {
      await route.fulfill({status: 200, contentType: "image/gif",
        body: Buffer.from("R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=", "base64"),
        headers: {"access-control-allow-origin": "*"}});
    }
  });
  await page.goto(url);
  await page.waitForFunction(() => window.__viewerReady && document.querySelector("#image").naturalWidth > 0);
  await page.evaluate(() => {
    const fixture = window.__viewerFixture;
    fixture.pages[1].previewUrl = "https://images.example.test/failed.gif";
    fixture.listImage = document.createElement("img");
    fixture.actualPreviewLoader.set(fixture.listImage, fixture.pages[1], true);
  });
  await page.waitForFunction(() => window.__viewerFixture.listImage.dataset.previewFailed === "true");
  await page.locator("#next").click();
  await page.waitForFunction(() => document.querySelector("#image").dataset.previewFailed === "true"
    && !document.querySelector(".viewer-motion-image"));
  assert.equal(failures, 1, "cooldown does not cause another request");
  await page.waitForTimeout(1050);
  await page.locator("#thumbnails button").nth(1).click();
  await page.waitForFunction(() => document.querySelector("#image").naturalWidth > 0
    && !document.querySelector("#image").dataset.previewFailed);
  assert.equal(failures, 2);
  await page.evaluate(() => {
    window.__viewerFixture.actualPreviewLoader.clearImage(window.__viewerFixture.listImage);
    window.__viewerReady.setOpen(false);
    window.__viewerReady.render();
  });
  assert.equal(await page.locator(".viewer-motion-image").count(), 0);
  assert.equal(await page.evaluate(() => [...window.__viewerFixture.bindings.keys()].filter(image => !image.isConnected).length), 0);
});

test("viewer boundary navigation moves focus to the enabled direction", async t => {
  const {url} = await serve(t), browser = await launchBrowser(t), page = await browser.newPage();
  await page.goto(url);
  await page.waitForFunction(() => Boolean(window.__viewerReady));
  await page.locator("#next").focus();
  for (const key of ["Enter", "Space"]) {
    for (const [button, opposite] of [["next", "previous"], ["previous", "next"]]) {
      await page.keyboard.press(key);
      assert.equal(await page.locator("#" + button).isDisabled(), true);
      assert.equal(await page.evaluate(() => document.activeElement.id), opposite);
      await page.keyboard.press("Tab");
      assert.equal(await page.evaluate(() => document.activeElement === document.body), false);
      await page.keyboard.press("Shift+Tab");
      assert.equal(await page.evaluate(() => document.activeElement.id), opposite);
    }
  }
  await page.locator("#zoom-in").focus();
  await page.locator("#next").evaluate(button => button.click());
  assert.equal(await page.evaluate(() => document.activeElement.id), "zoom-in");
  await page.evaluate(() => {
    window.__viewerFixture.pages.push({...window.__viewerFixture.pages[1], url:"https://images.example.test/3.jpg"});
    window.__viewerReady.render();
  });
  await page.locator("#previous").click();
  await page.locator("#next").focus();
  for (const direction of ["next", "previous"]) {
    const forward = direction === "next";
    assert.equal(await page.evaluate(() => document.activeElement.id), direction);
    for (const expected of [2, ...Array(3).fill(forward ? 3 : 1)]) {
      await page.keyboard.down("Enter");
      assert.equal(await page.locator("#position").textContent(), expected + " / 3");
    }
    await page.keyboard.up("Enter");
  }
});

test("long drags keep the fitted image visible on both axes and allow immediate reversal", async t => {
  const {url} = await serve(t), browser = await launchBrowser(t);
  const page = await browser.newPage({reducedMotion: "reduce"});
  await page.goto(url);
  await page.waitForFunction(() => window.__viewerReady && document.querySelector("#image").naturalWidth);
  const stage = page.locator("#stage");
  for (const [width, height] of [[212, 419], [419, 212]]) {
    await stage.evaluate((element, [w, h]) => {
      element.style.width = w + "px";
      element.style.height = h + "px";
      element.tabIndex = 0;
    }, [width, height]);
    await page.locator("#zoom-in").click();
    const box = await stage.boundingBox();
    await page.mouse.move(box.x + width - 3, box.y + height - 3);
    await page.mouse.down();
    await page.mouse.move(box.x + 3, box.y + 3);
    const pan = () => page.locator("#image").evaluate(image => {
      const m = new DOMMatrix(image.style.transform);
      return [m.e, m.f];
    });
    const [x, y] = await pan();
    const fitted = Math.min(width, height) * 1.25;
    assert.ok(x < 0 && x + fitted / 2 > -width / 2);
    assert.ok(y < 0 && y + fitted / 2 > -height / 2);
    await page.mouse.move(box.x + 13, box.y + 13);
    assert.deepEqual(await pan(), [x + 10, y + 10]);
    await page.mouse.up();
    await stage.press("Home");
    assert.deepEqual(await pan(), [0, 0]);
    await page.locator("#zoom-reset").click();
  }
});

test("zoomed image stays in view after stage resizing and releases its resize observer", async t => {
  const {url} = await serve(t), browser = await launchBrowser(t);
  const page = await browser.newPage({reducedMotion: "reduce"});
  await page.addInitScript(() => {
    const observers = new Set();
    window.stageObservers = observers;
    window.ResizeObserver = class extends ResizeObserver {
      observe(node, options) {
        if (node.id === "stage") observers.add(this);
        super.observe(node, options);
      }
      disconnect() { observers.delete(this); super.disconnect(); }
    };
  });
  await page.goto(url);
  await page.waitForFunction(() => window.__viewerReady && document.querySelector("#image").naturalWidth);
  const stage = page.locator("#stage");
  const observed = () => page.evaluate(() => window.stageObservers.size);
  const resize = async (width, height) => stage.evaluate((node, [w, h]) => {
    node.style.width = w + "px";
    node.style.height = h + "px";
    node.tabIndex = 0;
  }, [width, height]);
  for (const [width, height] of [[212, 508], [508, 212]]) {
    await resize(width, height);
    assert.equal(await observed(), 0);
    await page.locator("#zoom-in").click();
    assert.equal(await observed(), 1);
    const box = await stage.boundingBox();
    await page.mouse.move(box.x + width - 3, box.y + height - 3);
    await page.mouse.down();
    await page.mouse.move(box.x + 3, box.y + 3);
    await page.mouse.up();
    await resize(126, 126);
    await page.waitForFunction(() => {
      const {e, f} = new DOMMatrix(document.querySelector("#image").style.transform);
      return Math.abs(e) <= 126 * 1.25 / 2 && Math.abs(f) <= 126 * 1.25 / 2;
    });
    const transform = () => page.locator("#image").evaluate(image => {
      const {a, e, f} = new DOMMatrix(image.style.transform);
      return [a, e, f];
    });
    assert.deepEqual(await transform(), [1.25, -78.75, -78.75]);
    await stage.press("Home");
    assert.deepEqual(await transform(), [1.25, 0, 0]);
    await page.locator("#zoom-reset").click();
    assert.equal(await observed(), 0);
  }
  await page.locator("#zoom-in").click();
  await page.evaluate(() => { window.__viewerReady.setOpen(false); window.__viewerReady.render(); });
  assert.equal(await observed(), 0);
  await page.evaluate(() => { window.__viewerReady.setOpen(true); window.__viewerReady.render(); });
  assert.equal(await observed(), 1);
  await page.locator("#next").click();
  assert.equal(await observed(), 0);
  assert.equal(await page.locator("#zoom-reset").textContent(), "100%");
});
