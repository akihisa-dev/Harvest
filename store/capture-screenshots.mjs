import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {join} from "node:path";
import test from "node:test";
import {animationPanel} from "../tests/support/animation-panel.mjs";

const directory = process.argv[2];
const assets = new Map();
for (let number = 1; number <= 6; number++) {
  const name = "landscape-0" + number + ".png";
  assets.set("/" + name, [await readFile(join(directory, name)), "image/png"]);
}

for (const locale of ["ja-JP", "en-US"]) {
  test("Store screenshot " + locale, {timeout: 60000}, async t => {
    const japanese = locale === "ja-JP";
    const {page, scan} = await animationPanel(t, assets, {locale});
    await page.setViewportSize({width: 1280, height: 800});
    await page.emulateMedia({colorScheme: "light"});
    const title = japanese ? "Harvest - 風景の記録" : "Harvest - Landscape Notes";
    // The fixture serves HTML without a declared charset. Keep its markup ASCII.
    await scan([...assets.keys()], Array.from(title, char => "&#" + char.codePointAt(0) + ";").join(""));
    assert.equal(await page.locator("#source-drop").textContent(), title + ".pdf");
    await page.waitForFunction(() => {
      const images = [...document.querySelectorAll("#images img")];
      return images.length === 6 && images.every(image => image.naturalWidth > 0);
    });
    await page.locator("#viewer-toggle").click();
    await page.waitForFunction(() => document.querySelector("#viewer-image").naturalWidth === 960);
    const formats = page.locator("#image-export-formats input");
    assert.deepEqual(await formats.evaluateAll(items => items.map(item => item.value)),
      ["original", "recommend", "pdf", "jpg", "png", "jxl"]);
    assert.ok(await page.locator("#export-format-recommend").isChecked());
    assert.equal(await page.locator("#export-recommend-extension").textContent(), "(PDF)");
    assert.ok(await page.locator("#video-export-formats").isHidden());
    assert.equal(await page.locator("#export").innerText(), japanese ? "6件を保存" : "Save 6 items");
    await page.mouse.move(0, 0);
    await page.evaluate(() => document.fonts.ready);
    const path = join(directory, japanese ? "screenshot-ja.png" : "screenshot-global.png");
    const png = await page.screenshot({path, animations: "disabled", scale: "css"});
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20), png[25]], [1280, 800, 2]);
  });
}
