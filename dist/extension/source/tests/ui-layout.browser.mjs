import {serveExtension} from "./support/extension-files.mjs";
import {launchBrowser} from "./support/browser.mjs";
import {mp4Bytes} from "./media-fixtures.mjs";
import assert from "node:assert/strict";
import {join, resolve} from "node:path";
import {tmpdir} from "node:os";
import test from "node:test";

const imagePng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j+ioAAAAASUVORK5CYII=", "base64");

function imageFixture(count, groupCount = 1) {
  const images = [];
  for (let group = 0; group < groupCount; group++) {
    for (let item = 0; item < Math.ceil(count / groupCount) && images.length < count; item++) {
      images.push(`https://images${group}.example.test/set-${group}/page-${String(item + 1).padStart(4, "0")}.jpg`);
    }
  }
  return {images, url: "https://source.example.test/gallery", title: "UI layout fixture"};
}

async function inspectLayout(page, width, height, label) {
  const result = await page.evaluate(() => {
    const rect = selector => {
      const element = document.querySelector(selector);
      const box = element.getBoundingClientRect();
      return {
        x: box.x,
        y: box.y,
        right: box.right,
        bottom: box.bottom,
        width: box.width,
        height: box.height,
        scrollHeight: element.scrollHeight,
        clientHeight: element.clientHeight,
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
        scrollbarWidth: element.offsetWidth - element.clientWidth
      };
    };
    return {
      viewport: {width: innerWidth, height: innerHeight, bodyWidth: document.body.scrollWidth, bodyHeight: document.body.scrollHeight},
      header: rect(".app-header"),
      main: rect("main"),
      sidebar: rect(".workspace-sidebar"),
      controls: rect(".results-controls"),
      heading: rect(".results-heading"),
      groupBar: rect(".group-bar"),
      groups: rect("#groups"),
      exportControl: rect(".export-control"),
      saveArea: rect(".save-area"),
      exportFormats: rect(".export-formats"),
      sourceOption: rect(".source-page-option"),
      exportSegments: (() => {
        const control = document.querySelector(".export-control");
        const formats = control.querySelector(".export-formats");
        const save = control.querySelector("#export");
        return {
          role: formats.getAttribute("role"),
          formatBottom: formats.getBoundingClientRect().bottom,
          saveTop: save.getBoundingClientRect().top,
          options: ["pdf", "jpg", "png", "jxl"].map(format => {
            const option = document.querySelector(`#export-format-${format}`);
            const box = option.getBoundingClientRect();
            return {
              format,
              x: box.x,
              y: box.y,
              right: box.right,
              bottom: box.bottom,
              width: box.width,
              height: box.height,
              visible: box.width > 0 && box.height > 0
            };
          }),
        };
      })(),
      viewerControls: rect(".viewer-controls"),
      status: rect("#status"),
      clear: rect("#reset"),
      source: rect("#source-drop"),
      scan: rect("#scan"),
      collect: rect("#collection-toggle"),
      export: rect("#export"),
      viewer: rect("#viewer-toggle"),
      allVisibility: rect("#all-visibility"),
      allSelection: rect(".toolbar-check"),
      resetOrder: rect("#reset-order"),
      headingText: document.querySelector("#images-heading").getBoundingClientRect().toJSON(),
      groupCount: document.querySelectorAll("#groups .group-chip").length,
      firstGroup: document.querySelector("#groups .group-chip")?.getBoundingClientRect().toJSON(),
      firstGroupEye: document.querySelector("#groups .group-chip button")?.getBoundingClientRect().toJSON(),
      firstGroupSelection: document.querySelector("#groups .group-check")?.getBoundingClientRect().toJSON(),
    };
  });
  assert.equal(result.viewport.width, width, `${label}: viewport width`);
  assert.equal(result.viewport.height, height, `${label}: viewport height`);
  assert.ok(result.header.height > 0, `${label}: header must be visible`);
  assert.ok(result.header.bottom <= result.main.y + 1, `${label}: header must not overlap main`);
  assert.ok(result.main.bottom <= height + 1, `${label}: main must remain inside viewport`);
  assert.equal(result.viewport.bodyHeight, height, `${label}: page must not gain vertical scrolling`);
  for (const [name, box] of Object.entries({source: result.source, scan: result.scan, clear: result.clear, collect: result.collect})) {
    assert.ok(box.width > 0 && box.height > 0, `${label}: ${name} must be visible`);
    assert.ok(box.x >= result.header.x && box.right <= result.header.right + 1, `${label}: ${name} must fit within header width`);
    assert.ok(box.y >= result.header.y && box.bottom <= result.header.bottom + 1, `${label}: ${name} must fit within header height`);
  }
  assert.ok(result.source.right <= result.scan.x && result.scan.right <= result.clear.x && result.clear.right <= result.collect.x,
    `${label}: URL, analyze, clear, and collect must stay in this order`);
  assert.ok(Math.abs(result.scan.x - result.exportControl.x) <= 1, `${label}: header actions and format/save control must share the left edge (${result.scan.x}, ${result.exportControl.x})`);
  assert.ok(Math.abs(result.collect.right - result.exportControl.right) <= 1, `${label}: header actions and format/save control must share the right edge (${result.collect.right}, ${result.exportControl.right})`);
  assert.ok(result.exportSegments.formatBottom <= result.exportSegments.saveTop,
    `${label}: format radio group must be above the save button`);
  assert.equal(result.exportSegments.role, "group", `${label}: format choices must be grouped for assistive technology`);
  assert.ok(result.exportFormats.scrollWidth <= result.exportFormats.clientWidth + 1,
    `${label}: format radio group must not scroll horizontally (${result.exportFormats.scrollWidth}/${result.exportFormats.clientWidth})`);
  for (const option of result.exportSegments.options) {
    assert.ok(option.visible, `${label}: ${option.format} format option must be visible`);
    assert.ok(option.x >= result.exportFormats.x && option.right <= result.exportFormats.right + 1,
      `${label}: ${option.format} format option must fit within the radio group`);
  }
  assert.ok(Math.abs(result.source.x - result.main.x) <= 1, `${label}: URL field and gray area must share the left edge (${result.source.x}, ${result.main.x})`);
  assert.ok(Math.abs(result.source.right - result.main.right) <= 1, `${label}: URL field and gray area must share the right edge (${result.source.right}, ${result.main.right})`);
  assert.ok(result.sidebar.x >= result.main.right - 1, `${label}: controls must be to the right of the image`);
  assert.ok(result.sidebar.right <= width + 1, `${label}: sidebar must fit within viewport`);
  assert.ok(result.sidebar.height > 0 && result.sidebar.bottom <= height + 1,
    `${label}: sidebar must fit vertically inside the viewport`);
  assert.ok(result.sidebar.scrollHeight <= result.sidebar.clientHeight + 1,
    `${label}: sidebar content must not overflow vertically (${result.sidebar.scrollHeight}/${result.sidebar.clientHeight})`);
  assert.ok(result.sidebar.scrollWidth <= result.sidebar.clientWidth + 1,
    `${label}: sidebar must not scroll horizontally (${result.sidebar.scrollWidth}/${result.sidebar.clientWidth}; save=${result.saveArea.scrollWidth}/${result.saveArea.clientWidth}; formats=${result.exportFormats.scrollWidth}/${result.exportFormats.clientWidth}; source=${result.sourceOption.scrollWidth}/${result.sourceOption.clientWidth})`);
  for (const [name, box] of Object.entries({heading: result.headingText, pdf: result.exportControl, viewer: result.viewer, resetOrder: result.resetOrder, allVisibility: result.allVisibility, allSelection: result.allSelection})) {
    assert.ok(box.width > 0 && box.height > 0, `${label}: ${name} must be laid out`);
    assert.ok(box.x >= result.sidebar.x && box.right <= result.sidebar.right + 1, `${label}: ${name} must fit in sidebar width`);
    assert.ok(box.y >= result.sidebar.y && box.bottom <= result.sidebar.bottom + 1,
      `${label}: ${name} must remain visible inside the sidebar height (${box.y}-${box.bottom}/${result.sidebar.y}-${result.sidebar.bottom})`);
  }
  assert.ok(result.exportControl.y < result.viewer.y && result.viewer.y < result.headingText.y,
    `${label}: PDF, list toggle, and image groups must be arranged vertically`);
  const compactHeight = height <= 540;
  if (compactHeight) {
    assert.ok(result.headingText.right <= result.resetOrder.x,
      `${label}: short panels must keep heading beside the selection actions without overlap`);
    assert.ok(result.headingText.y < result.resetOrder.bottom && result.resetOrder.y < result.headingText.bottom,
      `${label}: short panels must keep heading and selection actions on the same row`);
  } else {
    assert.ok(result.headingText.bottom <= result.resetOrder.y, `${label}: heading must stay above selection actions`);
  }
  assert.ok(result.resetOrder.right <= result.allVisibility.x && result.allVisibility.right <= result.allSelection.x,
    `${label}: reset, all-images eye, and all-images checkbox must fit in one row`);
  for (const [name, box] of Object.entries({resetOrder: result.resetOrder, allVisibility: result.allVisibility, allSelection: result.allSelection})) {
    assert.ok(Math.abs(box.width - box.height) <= 1, `${label}: ${name} must be a square icon button`);
  }
  assert.ok(result.allSelection.right <= result.sidebar.right + 1, `${label}: selection actions must fit sidebar width`);
  if (result.firstGroup && result.firstGroupEye && result.firstGroupSelection) {
    assert.ok(result.groupBar.width > 0 && result.groupBar.clientHeight >= result.firstGroupEye.height,
      `${label}: group list must have enough height to show a whole group control`);
    assert.ok(result.groupBar.y >= result.heading.bottom && result.groupBar.bottom <= result.sidebar.bottom + 1,
      `${label}: group list must fit below the fixed heading inside the sidebar`);
    assert.ok(Math.abs(result.firstGroup.x - (compactHeight ? result.heading.x : result.resetOrder.x)) <= 1,
      `${label}: group rows must share the fixed heading's left edge`);
    const scrollbarWidth = result.groupBar.scrollbarWidth;
    assert.ok(Math.abs(result.firstGroup.right + scrollbarWidth - result.allSelection.right) <= 1, `${label}: group rows must reserve only the list scrollbar at the right edge`);
    assert.ok(Math.abs(result.firstGroupEye.x + scrollbarWidth - result.allVisibility.x) <= 1, `${label}: group eyes must follow the toolbar columns with room for the list scrollbar`);
    assert.ok(Math.abs(result.firstGroupSelection.x + scrollbarWidth - result.allSelection.x) <= 1, `${label}: group checkboxes must follow the toolbar columns with room for the list scrollbar`);
  }
  assert.ok(result.groupBar.scrollWidth <= result.groupBar.clientWidth + 1, `${label}: group bar must not scroll horizontally`);
  return result;
}

async function assertGroupScrolling(page, label) {
  // Keep Chrome's native input widget larger than the emulated CSS viewport.
  // Otherwise switching between narrow and wide pages can leave wheel input
  // outside the widget even while DOM hit testing reports the correct target.
  await page.bringToFront();
  const resizeSession = await page.context().newCDPSession(page);
  try {
    const chromeWindow = await resizeSession.send("Browser.getWindowForTarget");
    const viewport = page.viewportSize();
    await resizeSession.send("Browser.setWindowBounds", {
      windowId: chromeWindow.windowId,
      bounds: {width: viewport.width + 100, height: viewport.height + 100},
    });
  } finally {
    await resizeSession.detach();
  }
  const list = page.locator(".group-bar");
  const readState = () => page.evaluate(() => {
    const list = document.querySelector(".group-bar");
    const sidebar = document.querySelector(".workspace-sidebar");
    return {
      listTop: list.scrollTop,
      listEnd: list.scrollHeight - list.clientHeight,
      sidebarTop: sidebar.scrollTop,
      mainTop: document.querySelector("main").scrollTop,
      pageTop: document.scrollingElement.scrollTop,
      fixed: [".save-area", "#viewer-toggle", ".results-heading", ".toolbar"].map(selector => {
        const box = document.querySelector(selector).getBoundingClientRect();
        return [box.x, box.y, box.width, box.height];
      }),
    };
  });
  await list.evaluate(element => { element.scrollTop = 0; });
  const initial = await readState();
  assert.ok(initial.listEnd > 0, `${label}: many groups must overflow only the list`);
  const styles = await list.evaluate(element => ({
    overflowY: getComputedStyle(element).overflowY,
    headerOverflow: getComputedStyle(document.querySelector(".app-header")).overflow,
  }));
  assert.equal(styles.overflowY, "auto", `${label}: group list must own vertical scrolling`);
  assert.equal(styles.headerOverflow, "hidden", `${label}: header must not scroll`);
  const assertFixed = state => {
    assert.equal(state.sidebarTop, 0, `${label}: right panel must not move`);
    assert.equal(state.mainTop, initial.mainTop, `${label}: image area must not move`);
    assert.equal(state.pageTop, initial.pageTop, `${label}: page must not move`);
    assert.deepEqual(state.fixed, initial.fixed, `${label}: save, viewer, group heading, and all-group actions must stay fixed`);
  };
  // Re-read the wheel coordinates after layout and compositing settle. Moving
  // outside and back also refreshes Chrome's input target after a previous scan.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const wheelBox = await list.boundingBox();
  const wheelPoint = {x: wheelBox.x + wheelBox.width / 2, y: wheelBox.y + wheelBox.height / 2};
  assert.equal(await page.evaluate(({x, y}) => document.querySelector(".group-bar").contains(document.elementFromPoint(x, y)), wheelPoint),
    true, `${label}: actual wheel coordinates must hit the group list`);
  // A rendered frame synchronizes Chrome's compositor hit test with the
  // measured layout; RAF alone can precede submission of the new scroll layer.
  await page.mouse.move(0, 0);
  await page.mouse.move(wheelPoint.x, wheelPoint.y);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
  await page.evaluate(() => {
    window.__layoutWheel = null;
    document.addEventListener("wheel", event => {
      window.__layoutWheel = {x: event.clientX, y: event.clientY,
        inList: document.querySelector(".group-bar").contains(event.target), trusted: event.isTrusted,
        target: event.target.outerHTML.slice(0, 160)};
      queueMicrotask(() => { window.__layoutWheel.prevented = event.defaultPrevented; });
    }, {once: true, passive: true});
  });
  // Hover changes the painted controls too; capture the final viewport after
  // it and the listener are installed, before Chrome receives the wheel input.
  await page.screenshot();
  await page.mouse.wheel(0, 160);
  await page.waitForFunction(() => window.__layoutWheel !== null, null, {timeout: 3000});
  const wheelEvent = await page.evaluate(() => window.__layoutWheel);
  assert.equal(wheelEvent.trusted, true, `${label}: Chrome must produce a trusted native wheel event`);
  assert.equal(wheelEvent.inList, true, `${label}: dispatched wheel must target the group list`);
  assert.ok(Math.abs(wheelEvent.x - wheelPoint.x) < 1 && Math.abs(wheelEvent.y - wheelPoint.y) < 1,
    `${label}: dispatched wheel must use the measured coordinates`);
  try {
    await page.waitForFunction(() => document.querySelector(".group-bar").scrollTop > 0, null, {timeout: 3000});
  } catch (error) {
    error.message += `\n${label}: wheel=${JSON.stringify(await page.evaluate(() => window.__layoutWheel))}; scroll=${JSON.stringify(await readState())}`;
    console.error(error.message);
    throw error;
  }
  await page.waitForTimeout(150);
  assertFixed(await readState());

  for (const [edge, delta] of [["bottom", 500], ["top", -500]]) {
    await list.evaluate((element, edge) => { element.scrollTop = edge === "bottom" ? element.scrollHeight : 0; }, edge);
    const atEdge = await readState();
    await page.mouse.wheel(0, delta);
    await page.waitForTimeout(150);
    const after = await readState();
    // Wheel scrolling rounds the fractional end offset to a physical pixel.
    assert.ok(Math.abs(after.listTop - atEdge.listTop) <= 1, `${label}: wheel must stop at the list ${edge}`);
    assertFixed(after);
  }

  const heading = await page.locator(".results-heading").boundingBox();
  await page.screenshot({clip: {x: Math.floor(heading.x), y: Math.floor(heading.y), width: 1, height: 1}});
  await page.mouse.move(heading.x + heading.width / 2, heading.y + 2);
  await page.mouse.wheel(0, 500);
  await page.waitForTimeout(150);
  const outside = await readState();
  assert.equal(outside.listTop, 0, `${label}: scrolling over fixed controls must not move the group list`);
  assertFixed(outside);
  await page.locator(".workspace-sidebar").evaluate(element => { element.scrollTop = element.scrollHeight; });
  assertFixed(await readState());

  const lastGroup = page.locator("#groups .group-chip").last();
  const visibility = lastGroup.locator("button");
  const wasVisible = await visibility.getAttribute("aria-pressed");
  await visibility.scrollIntoViewIfNeeded();
  await visibility.click();
  assert.equal(await visibility.getAttribute("aria-pressed"), String(wasVisible !== "true"),
    `${label}: final group visibility must remain operable after scrolling`);
  const selection = lastGroup.locator("input");
  const wasSelected = await selection.isChecked();
  await selection.setChecked(!wasSelected);
  assert.equal(await selection.isChecked(), !wasSelected, `${label}: final group selection must remain operable after scrolling`);
  await visibility.focus();
  await page.keyboard.press("Space");
  assert.equal(await visibility.getAttribute("aria-pressed"), wasVisible,
    `${label}: final group visibility must also work from the keyboard`);
  await page.keyboard.press("Tab");
  assert.equal(await selection.evaluate(element => element === document.activeElement), true,
    `${label}: Tab must reach the final group checkbox`);
  await page.keyboard.press("Space");
  assert.equal(await selection.isChecked(), wasSelected, `${label}: Space must operate the final checkbox`);
  assert.equal((await readState()).sidebarTop, 0, `${label}: focusing final group controls must not scroll the right panel`);
}

async function scan(page, fixture) {
  await page.evaluate(value => { window.__harvestScanFixture = value; }, fixture);
  await page.locator("#scan").click();
  await page.waitForFunction(() => (document.querySelector("#scan").dataset.scanning === "false" && !document.querySelector("#scan").disabled));
  await page.waitForTimeout(280);
}

async function inspectUrlDropZone(page, targetSelector) {
  return page.evaluate(selector => {
    const overlay = document.querySelector("#url-drop-overlay");
    const initiallyHidden = overlay.hidden;
    const transfer = new DataTransfer();
    transfer.setData("text/uri-list", "https://source.example.test/another");
    const drag = new DragEvent("dragover", {bubbles: true, cancelable: true, dataTransfer: transfer});
    document.querySelector(selector).dispatchEvent(drag);
    const box = overlay.getBoundingClientRect();
    const state = {
      initiallyHidden,
      accepted: drag.defaultPrevented,
      visible: !overlay.hidden,
      bounds: [box.x, box.y, box.width, box.height],
      label: overlay.querySelector("span").textContent,
      logoWidth: overlay.querySelector("img").getBoundingClientRect().width,
      underlyingLogoVisibility: getComputedStyle(document.querySelector("#empty-logo")).visibility,
      individualHighlights: document.querySelectorAll(".app-header.drag-over, main.drag-over, #source-drop.drag-over, #source-url.drag-over").length,
    };
    document.dispatchEvent(new DragEvent("dragleave", {dataTransfer: transfer}));
    return {...state, hiddenAfterLeave: overlay.hidden};
  }, targetSelector);
}

async function assertNoBrowserErrors(page, label, errors) {
  assert.deepEqual(errors, [], `${label}: browser reported JavaScript or console errors`);
}

test("real Chrome keeps the large viewer beside vertical controls across panel sizes and content states", async t => {
  const {server, url} = await serveExtension(t);
  const browser = await launchBrowser(t, {ignoreDefaultArgs: ["--hide-scrollbars"]});
  // Cover distinct layout constraints without multiplying every size by every language.
  const cases = [
    {locale: "ja-JP", dimensions: [[1220, 800], [768, 300], [320, 300]]},
    {locale: "en-US", dimensions: [[400, 400]]},
  ];
  for (const {locale, dimensions} of cases) {
    const context = await browser.newContext({locale, reducedMotion: "reduce"});
    await context.addInitScript(() => {
      localStorage.setItem("harvest.exportFormat", "pdf");
      localStorage.setItem("harvest.includeSourcePage", "false");
      window.chrome = {
        runtime: {onConnect: {addListener() {} }},
        i18n: {getUILanguage: () => navigator.language},
        tabs: {
          query: async () => [{id: 7, url: "https://source.example.test/gallery"}],
          get: async () => ({id: 7, url: "https://source.example.test/gallery"}),
          onRemoved: {addListener() {}, removeListener() {} },
        },
        scripting: {
          executeScript: async () => {
            const fixture = window.__harvestScanFixture ?? {images: [], url: "https://source.example.test/gallery", title: "Fixture"};
            if (fixture.error) throw new Error(fixture.error);
            if (fixture.pending) await new Promise(resolve => { window.__releaseScanFixture = resolve; });
            return [{result: fixture}];
          }
        },
      };
    });
    await context.route("https://images*.example.test/**", route => route.fulfill({
      status: 200,
      contentType: route.request().url().endsWith(".mp4") ? "video/mp4" : "image/png",
      body: route.request().url().endsWith(".mp4") ? mp4Bytes : imagePng,
    }));
    for (const [width, height] of dimensions) {
      const caseName = `${locale} ${width}x${height}`;
      await t.test(caseName, async () => {
        const page = await context.newPage();
        const browserErrors = [];
        page.on("pageerror", error => browserErrors.push(`pageerror: ${error.message}`));
        page.on("console", message => { if (message.type() === "error") browserErrors.push(`console: ${message.text()}`); });
        try {
          await page.setViewportSize({width, height});
          await page.goto(url);
          await page.locator("#images-heading").waitFor();
          await page.locator("#export-format-pdf").check();
          assert.equal(await page.locator("#completion").count(), 0, `${caseName}: image list should not have a save-started banner`);
          assert.equal(await page.title(), locale === "ja-JP" ? "Harvest | 画像を集める" : "Harvest | Collect images", `${caseName}: document title should follow browser locale`);
          assert.equal(await page.locator("#images-heading").textContent(), locale === "ja-JP" ? "グループ" : "Groups");
          const resetName = locale === "ja-JP" ? "全部元に戻す" : "Restore order and selection";
          assert.equal(await page.getByRole("button", {name: resetName, exact: true}).count(), 1, `${caseName}: reset action needs an accessible name`);
          assert.equal(await page.locator("#all-visibility").getAttribute("aria-label"), locale === "ja-JP" ? "すべての画像を表示" : "Show all images");
          assert.equal(await page.locator("#all-selection").getAttribute("aria-label"), locale === "ja-JP" ? "すべて選択" : "Select all");
          for (const selector of ["#all-visibility", "#reset-order"]) {
            assert.equal(await page.locator(`${selector} svg`).count(), 1, `${caseName}: action icon must be visible`);
          }
          assert.equal(await page.locator(".workspace-sidebar").getAttribute("aria-label"),
            locale === "ja-JP" ? "画像と保存の操作" : "Image and save controls", `${caseName}: sidebar label should follow browser locale`);
          const empty = await inspectLayout(page, width, height, `${caseName} empty`);
          const initialDrop = await inspectUrlDropZone(page, "#source-drop");
          assert.equal(initialDrop.initiallyHidden, true, `${caseName}: full-screen drop zone starts hidden`);
          assert.equal(initialDrop.accepted, true, `${caseName}: URL field should accept a dragged URL`);
          assert.equal(initialDrop.visible, true, `${caseName}: URL drag should show the full-screen drop zone`);
          assert.deepEqual(initialDrop.bounds, [8, 8, width - 16, height - 16], `${caseName}: drop zone should cover the whole panel`);
          assert.equal(initialDrop.label, locale === "ja-JP" ? "URLをドロップして解析" : "Drop a URL to analyze", `${caseName}: drop zone should show localized guidance`);
          assert.ok(initialDrop.logoWidth > 0, `${caseName}: drop zone should include the logo`);
          assert.equal(initialDrop.underlyingLogoVisibility, "hidden", `${caseName}: background logo should not overlap the drop guidance`);
          assert.equal(initialDrop.individualHighlights, 0, `${caseName}: no individual drop zone should be highlighted`);
          assert.equal(initialDrop.hiddenAfterLeave, true, `${caseName}: drop zone should disappear when the URL leaves`);
          const pendingFixture = {...imageFixture(4, 1), pending: true};
          await page.evaluate(value => { window.__harvestScanFixture = value; }, pendingFixture);
          await page.locator("#scan").click();
          await page.waitForFunction(() => document.querySelector("#status").dataset.state === "busy");
          const spinnerState = await page.evaluate(() => {
            const status = document.querySelector("#status");
            const empty = document.querySelector("#empty");
            const scanButton = document.querySelector("#scan");
            const buttonRing = getComputedStyle(scanButton, "::before");
            const ring = getComputedStyle(document.querySelector("#scan-overlay"), "::before");
            return {
              scanButtonText: scanButton.textContent,
              scanLabelOpacity: getComputedStyle(scanButton.querySelector(".button-label")).opacity,
              scanButtonLabel: scanButton.getAttribute("aria-label"),
              scanButtonState: scanButton.dataset.scanning,
              scanButtonRingContent: buttonRing.content,
              scanButtonRingWidth: buttonRing.width,
              scanButtonRingAnimation: buttonRing.animationName,
              statusText: status.textContent,
              statusLabel: status.getAttribute("aria-label"),
              statusRingContent: getComputedStyle(status, "::before").content,
              statusWidth: status.getBoundingClientRect().width,
              statusContainerHeight: document.querySelector(".viewer-meta").getBoundingClientRect().height,
              overlayRingContent: ring.content,
              overlayRingAnimation: ring.animationName,
              overlayRingColor: ring.backgroundColor,
              appInkColor: getComputedStyle(document.documentElement).color,
              emptyState: empty.dataset.state,
              emptyMessage: document.querySelector("#empty-message").textContent,
              emptyLogoHidden: document.querySelector("#empty-logo").getAttribute("aria-hidden") === "true",
              emptyLogoOpacity: getComputedStyle(document.querySelector("#empty-logo")).opacity,
              scanOverlayHidden: document.querySelector("#scan-overlay").hidden,
              overlayRingWidth: ring.width,
            };
          });
          assert.equal(spinnerState.scanButtonText, locale === "ja-JP" ? "解析停止" : "Stop scan", `${caseName}: analyzing button should offer stop`);
          assert.equal(spinnerState.scanLabelOpacity, "1", `${caseName}: stop label should stay visible`);
          assert.equal(spinnerState.scanButtonLabel, locale === "ja-JP" ? "解析停止" : "Stop scan", `${caseName}: stop button should keep an accessible name`);
          assert.equal(spinnerState.scanButtonState, "true", `${caseName}: analyzing button should enter loading state`);
          assert.equal(spinnerState.scanButtonRingContent, "none", `${caseName}: ring should not cover the stop label`);
          assert.equal(spinnerState.scanButtonRingWidth, "16px", `${caseName}: analyzing ring should fit inside button`);
          assert.equal(spinnerState.scanButtonRingAnimation, "none", `${caseName}: reduced motion should stop button ring`);
          assert.equal(spinnerState.statusText, "", `${caseName}: busy status should not render its message`);
          assert.equal(spinnerState.statusLabel, locale === "ja-JP" ? "ページを調べています…" : "Analyzing the page…", `${caseName}: busy status should remain accessible`);
          assert.equal(spinnerState.statusRingContent, "none", `${caseName}: sidebar should not show a loading icon`);
          assert.equal(spinnerState.statusWidth, 1, `${caseName}: busy status should remain visually hidden`);
          assert.equal(spinnerState.statusContainerHeight, 0, `${caseName}: busy status should leave no sidebar gap`);
          assert.notEqual(spinnerState.overlayRingContent, "none", `${caseName}: scanning overlay should show its spinner`);
          assert.equal(spinnerState.overlayRingColor, spinnerState.appInkColor, `${caseName}: spinner should follow the app ink color`);
          assert.equal(spinnerState.overlayRingAnimation, "none", `${caseName}: reduced motion should stop spinner animation`);
          await page.emulateMedia({reducedMotion: "no-preference"});
          const movingSpinner = await page.locator("#scan-overlay").evaluate(element => {
            const ring = getComputedStyle(element, "::before");
            return {animationName: ring.animationName, animationDuration: ring.animationDuration};
          });
          const movingButtonRing = await page.locator("#scan").evaluate(element => getComputedStyle(element, "::before").animationName);
          assert.equal(movingButtonRing, "none", `${caseName}: stop button stays readable while the overlay animates`);
          assert.notEqual(movingSpinner.animationName, "none", `${caseName}: spinner should animate when motion is allowed`);
          assert.equal(movingSpinner.animationDuration, "0.9s", `${caseName}: spinner should use the specified rotation interval`);
          await page.emulateMedia({reducedMotion: "reduce"});
          assert.equal(spinnerState.emptyState, "scanning", `${caseName}: empty results should expose scanning state`);
          assert.equal(spinnerState.emptyMessage, "", `${caseName}: scanning should hide the empty message`);
          assert.equal(spinnerState.emptyLogoHidden, true, `${caseName}: scanning excludes the logo from accessibility`);
          assert.equal(spinnerState.emptyLogoOpacity, "0", `${caseName}: reduced motion hides the logo immediately`);
          assert.equal(spinnerState.scanOverlayHidden, false, `${caseName}: overlay should be visible while scanning`);
          assert.equal(spinnerState.overlayRingWidth, "64px", `${caseName}: scanning overlay ring should be large`);
          await page.evaluate(() => window.__releaseScanFixture());
          await page.waitForFunction(() => (document.querySelector("#scan").dataset.scanning === "false" && !document.querySelector("#scan").disabled));
          await page.waitForTimeout(280);
          const resultsDrop = await inspectUrlDropZone(page, ".workspace-sidebar");
          assert.equal(resultsDrop.accepted, true, `${caseName}: sidebar should accept a dragged URL after scanning`);
          assert.equal(resultsDrop.visible, true, `${caseName}: sidebar drag should use the same full-screen zone`);
          assert.deepEqual(resultsDrop.bounds, initialDrop.bounds, `${caseName}: drop zone size should not depend on results`);
          assert.equal(resultsDrop.individualHighlights, 0, `${caseName}: results should not restore individual drop zones`);
          assert.equal(await page.locator("#scan").textContent(), locale === "ja-JP" ? "解析" : "Analyze", `${caseName}: button text should return after analysis`);
          assert.equal(await page.locator("#scan").getAttribute("aria-label"), null, `${caseName}: normal button name should return after analysis`);
          assert.equal(await page.locator("#pdf-save-state").count(), 0, `${caseName}: save button should not show a permanent status mark`);
          const saveButtonState = await page.locator("#export").evaluate(button => {
            const normalRing = getComputedStyle(button, "::after").content;
            button.dataset.saving = "true";
            button.disabled = true;
            const style = getComputedStyle(button);
            const ring = getComputedStyle(button, "::after");
            const saving = {
              content: ring.content,
              width: ring.width,
              animation: ring.animationName,
              layout: style.display,
              alignment: style.justifyContent,
              background: style.backgroundColor
            };
            button.dataset.saving = "false";
            button.disabled = false;
            return {
              normalRing,
              saving,
              restoredRing: getComputedStyle(button, "::after").content,
              ink: getComputedStyle(document.documentElement).color
            };
          });
          assert.equal(saveButtonState.normalRing, "none", `${caseName}: idle save button should have no ring`);
          assert.notEqual(saveButtonState.saving.content, "none", `${caseName}: save button should show a ring while saving`);
          assert.equal(saveButtonState.saving.width, "16px", `${caseName}: save ring should fit beside the label`);
          assert.equal(saveButtonState.saving.animation, "none", `${caseName}: reduced motion should stop the save ring`);
          assert.equal(saveButtonState.saving.layout, "flex", `${caseName}: saving label and ring should share the button`);
          assert.equal(saveButtonState.saving.alignment, "center", `${caseName}: saving label and ring should be centered`);
          assert.equal(saveButtonState.saving.background, saveButtonState.ink, `${caseName}: saving button should remain visually prominent`);
          assert.equal(saveButtonState.restoredRing, "none", `${caseName}: save ring should disappear afterward`);
          assert.equal(await page.locator(".results").isVisible(), true, `${caseName}: successful scan opens image list`);
          const groupLines = await page.locator(".group-label").first().evaluate(element => {
            const style = getComputedStyle(element);
            return {lines: element.textContent.split("\n"), height: element.getBoundingClientRect().height, lineHeight: parseFloat(style.lineHeight)};
          });
          assert.equal(groupLines.lines.length, 3, `${caseName}: group name, file type and count must have separate lines`);
          assert.equal(groupLines.lines[1], "JPG", `${caseName}: file type must be on the second line`);
          assert.ok(Math.abs(groupLines.height - groupLines.lineHeight * 3) < 1, `${caseName}: each label line must stay on one line`);

          assert.equal(await page.locator("#viewer").isHidden(), true, `${caseName}: viewer remains closed after scanning`);
          assert.equal(await page.locator("#viewer-toggle").getAttribute("aria-pressed"), "false", `${caseName}: viewer toggle starts unpressed`);
          await page.locator("#viewer-toggle").click();
          assert.equal(await page.locator("#viewer").isVisible(), true, `${caseName}: viewer toggle opens viewer`);
          const thumbnailScroll = await page.locator(".viewer-thumbnails").evaluate(element => {
            const horizontal = getComputedStyle(element).overflowY === "hidden";
            return {
              overflow: horizontal ? element.scrollWidth > element.clientWidth : element.scrollHeight > element.clientHeight,
              scrollbarSpace: horizontal ? element.offsetHeight - element.clientHeight : element.offsetWidth - element.clientWidth,
            };
          });
          assert.equal(thumbnailScroll.overflow, true, `${caseName}: thumbnails should overflow in the scrolling direction`);
          assert.ok(thumbnailScroll.scrollbarSpace >= 10, `${caseName}: thumbnail scrollbar must occupy visible space`);
          const stage = await page.locator("#viewer-stage").boundingBox();
          const imageArea = await page.locator("main").boundingBox();
          const minimumStageWidth = width <= 480 ? Math.min(100, imageArea.width - 24 - 1) : 100;
          assert.ok(stage.width >= minimumStageWidth && stage.height > height * 0.45, `${caseName}: large image must use available space`);
          const exportOverlayState = await page.locator("#export-overlay").evaluate(overlay => {
            const initiallyHidden = overlay.hidden;
            overlay.hidden = false;
            const box = overlay.getBoundingClientRect();
            const stageBox = overlay.parentElement.getBoundingClientRect();
            const ring = getComputedStyle(overlay, "::before");
            const state = {
              initiallyHidden,
              visible: getComputedStyle(overlay).display !== "none",
              bounds: [box.x, box.y, box.width, box.height],
              stageBounds: [stageBox.x, stageBox.y, stageBox.width, stageBox.height],
              ringContent: ring.content,
              ringWidth: ring.width,
              ringAnimation: ring.animationName,
            };
            overlay.hidden = true;
            return state;
          });
          assert.equal(exportOverlayState.initiallyHidden, true, `${caseName}: PDF overlay should be hidden before saving`);
          assert.equal(exportOverlayState.visible, true, `${caseName}: PDF overlay should be visible during saving`);
          assert.deepEqual(exportOverlayState.bounds, exportOverlayState.stageBounds, `${caseName}: PDF overlay should cover the viewer image`);
          assert.notEqual(exportOverlayState.ringContent, "none", `${caseName}: PDF overlay should use the scanning ring`);
          assert.equal(exportOverlayState.ringWidth, "64px", `${caseName}: PDF overlay ring should match the scanning ring`);
          assert.equal(exportOverlayState.ringAnimation, "none", `${caseName}: reduced motion should stop PDF overlay animation`);
          const zoomControl = await page.locator(".viewer-zoom").evaluate(element => ({
            border: getComputedStyle(element).borderTopWidth,
            gap: getComputedStyle(element).columnGap,
            buttonBorders: [...element.querySelectorAll("button")].map(button => getComputedStyle(button).borderTopWidth),
          }));
          assert.equal(zoomControl.border, "1px", `${caseName}: zoom control must have one outer border`);
          assert.equal(zoomControl.gap, "0px", `${caseName}: zoom buttons must form one control`);
          assert.deepEqual(zoomControl.buttonBorders, ["0px", "0px", "0px"], `${caseName}: zoom buttons must not have separate borders`);
          const resetZoom = page.locator("#viewer-zoom-reset");
          const sizes = width === 320 && height === 300 ? [[400, 300], [320, 400], [320, 300]] : [[width, height]];
          for (const [viewerWidth, viewerHeight] of sizes) {
            await page.setViewportSize({width: viewerWidth, height: viewerHeight});
            const size = `${caseName} viewer ${viewerWidth}x${viewerHeight}`;
            for (const selector of ["#viewer-next", "#viewer-zoom-in", "#viewer-thumbnails button[aria-current=true]", "#export"]) {
              assert.ok(await page.locator(selector).evaluate(button => {
                const box = button.getBoundingClientRect();
                return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
              }), `${size}: ${selector} center is reachable`);
            }
            await page.locator("#viewer-zoom-in").click();
            assert.equal(await resetZoom.textContent(), "125%", size);
            await page.locator("#viewer-zoom-out").click();
            assert.equal(await resetZoom.textContent(), "100%", size);
            await page.locator("#viewer-zoom-in").press("Enter");
            await resetZoom.click();
            assert.equal(await resetZoom.textContent(), "100%", size);
            await page.locator("#viewer-thumbnails button").nth(1).click();
            assert.match(await page.locator("#viewer-position").textContent(), /^2 \/ /, size);
            await page.locator("#viewer-previous").press("Space");
            assert.match(await page.locator("#viewer-position").textContent(), /^1 \/ /, size);
          }
          const firstResultCount = await page.locator("#images img").count();
          const secondPendingFixture = {...imageFixture(4, 1), pending: true};
          await page.evaluate(value => { window.__harvestScanFixture = value; }, secondPendingFixture);
          await page.locator("#scan").click();
          await page.waitForFunction(() => document.querySelector("#status").dataset.state === "busy");
          assert.equal(await page.locator("#scan-overlay").isHidden(), false, `${caseName}: overlay should cover thumbnails during re-analysis`);
          assert.equal(await page.locator("#images img").count(), firstResultCount, `${caseName}: thumbnails should remain present under the overlay`);
          await page.evaluate(() => window.__releaseScanFixture());
          await page.waitForFunction(() => (document.querySelector("#scan").dataset.scanning === "false" && !document.querySelector("#scan").disabled));
          assert.equal(await page.locator("#scan-overlay").isHidden(), true, `${caseName}: overlay should hide when re-analysis completes`);
          assert.equal(await page.locator(".results").isVisible(), true, `${caseName}: re-analysis should return to the image list`);
          assert.equal(await page.locator("#viewer").isHidden(), true, `${caseName}: re-analysis should close the viewer`);
          const sourceOption = page.locator(".source-page-option span");
          const originalOption = await sourceOption.textContent();
          await sourceOption.evaluate(element => { element.textContent = "出典ページの追加 Source page"; });
          const wrappedOption = await inspectLayout(page, width, height, `${caseName} wrapped source option`);
          assert.equal(wrappedOption.header.height, empty.header.height, `${caseName}: right-side options must not change header height`);
          await sourceOption.evaluate((element, text) => { element.textContent = text; }, originalOption);
          const few = await inspectLayout(page, width, height, `${caseName} few images`);
          assert.equal(few.header.height, empty.header.height, `${caseName}: image results must not change header height`);
          assert.equal(few.groupCount, 1, `${caseName}: fixture should create one group`);
          const allEye = page.locator("#all-visibility");
          const allSelection = page.locator("#all-selection");
          assert.equal(await allSelection.count(), 1, `${caseName}: toolbar needs an all-images PDF checkbox`);
          assert.equal(await page.locator("#groups .group-chip button svg.eye-icon").count(), few.groupCount,
            `${caseName}: every group row needs a visible eye icon`);
          await allEye.click();
          assert.equal(await page.locator("#images > li").count(), 0, `${caseName}: all-images eye hides the list`);
          assert.equal(await allEye.locator(".eye-slash").count(), 1, `${caseName}: hidden state needs a crossed eye`);
          await allEye.click();
          assert.equal(await page.locator("#images > li").count(), 4, `${caseName}: all-images eye restores the list`);
          await allSelection.uncheck();
          assert.equal(await page.locator("#export").isDisabled(), true, `${caseName}: all-images checkbox clears PDF selection`);
          await allSelection.check();
          assert.equal(await page.locator("#export").isDisabled(), false, `${caseName}: all-images checkbox selects PDF images`);
          await scan(page, imageFixture(120, 36));
          const many = await inspectLayout(page, width, height, `${caseName} many groups`);
          assert.equal(many.header.height, empty.header.height, `${caseName}: group count must not change header height`);
          assert.ok(many.groupCount >= 30, `${caseName}: many-group fixture should create at least 30 groups`);
          await assertGroupScrolling(page, `${caseName} many groups`);
          {
            await scan(page, {
              ...imageFixture(120, 36),
              media: [{url: "https://images-video.example.test/movie.mp4", kind: "video"}],
            });
            assert.equal(await page.locator("#image-export-formats").isVisible(), true, `${caseName}: mixed media must keep image format choices visible`);
            assert.equal(await page.locator("#video-export-formats").isVisible(), true, `${caseName}: mixed media must show video format choices`);
            // A source page only applies to selected stills. The initial mixed group can be video only.
            await page.locator("#all-selection").check();
            // Exhaustive settings cover the changed short panels and the narrow
            // normal-height control; unchanged desktop sizes keep one representative.
            const coverSettings = height <= 540 || width <= 400;
            for (const colorScheme of coverSettings ? ["light", "dark"] : ["light"]) {
              await page.emulateMedia({colorScheme});
              for (const format of coverSettings ? ["pdf", "recommend"] : ["pdf"]) {
                await page.locator(`#export-format-${format}`).check();
                await page.locator("#video-export-format-mp4").check();
                for (const includeSource of coverSettings ? [true, false] : [false]) {
                  await page.locator("#export-format-pdf").check();
                  await page.locator("#include-source-page").setChecked(includeSource);
                  await page.locator(`#export-format-${format}`).check();
                  const label = `${caseName} ${colorScheme} ${format} source=${includeSource}`;
                  await inspectLayout(page, width, height, label);
                  await assertGroupScrolling(page, label);
                  await inspectLayout(page, width, height, `${label} after group operations`);
                }
              }
            }
            await page.locator("#export-format-pdf").check();
            await page.locator("#include-source-page").check();
            if (width <= 400) {
              await page.screenshot({path: join(tmpdir(), `harvest-124-${locale}-${width}x${height}.png`)});
            }
          }
          await page.locator("#reset").click();
          await page.evaluate(message => { window.__harvestScanFixture = {error: message}; }, "A deliberately long scan error used to exercise status rendering. ".repeat(12));
          await page.locator("#scan").click();
          await page.waitForFunction(() => (document.querySelector("#scan").dataset.scanning === "false" && !document.querySelector("#scan").disabled) && Boolean(document.querySelector("#status").textContent));
          await page.waitForTimeout(280);
          const longStatus = await inspectLayout(page, width, height, `${caseName} long status`);
          assert.equal(longStatus.header.height, empty.header.height, `${caseName}: status text must not change header height`);
          assert.ok(longStatus.status.height > 0, `${caseName}: status must remain visible`);
          assert.equal(await page.locator("#status").getAttribute("title"), await page.locator("#status").textContent(), `${caseName}: status title should preserve the full displayed message`);
          // Unknown scan errors are localized to a short fallback. Also stress the actual
          // status element with long content so wrapping regressions cannot pass unnoticed.
          await page.locator("#status").evaluate(element => {
            element.textContent = "Harvest status / 状態を表示するための長い文章です。".repeat(8);
          });
          const wrappedStatus = await inspectLayout(page, width, height, `${caseName} long status content`);
          assert.equal(wrappedStatus.header.height, empty.header.height, `${caseName}: long content must not change header height`);
          assert.ok(wrappedStatus.status.height > 0, `${caseName}: long content must remain visible`);
          await assertNoBrowserErrors(page, caseName, browserErrors);
        } catch (error) {
          const screenshot = join(tmpdir(), `harvest-ui-layout-${locale}-${width}x${height}.png`);
          await page.screenshot({path: screenshot, fullPage: true}).catch(() => {});
          error.message += `\nFailure screenshot: ${screenshot}`;
          throw error;
        } finally {
          await page.close();
        }
      });
    }
    await context.close();
  }
});
