import assert from "node:assert/strict";
import test from "node:test";
import {animationPanel} from "./support/animation-panel.mjs";
import {baselineJpeg} from "./jpeg-fixtures.mjs";
import {decodeJxl} from "./support/jxl-decoder.mjs";

for (const alpha of [255,128]) test(`実Workerを通ったJXL保存結果の寸法と全RGBAが元PNGに一致する: alpha=${alpha}`, {timeout:60_000}, async t => {
  const assets = new Map();
  const {page,scan,saved} = await animationPanel(t,assets);
  // Saturated channels remain exact through Canvas premultiplication.
  const rgba = [255,0,0,255, 0,255,0,alpha, 0,0,255,alpha, 255,255,0,alpha, 0,255,255,255, 255,0,255,alpha];
  const input = await page.evaluate(rgba => {
    const canvas = document.createElement("canvas");canvas.width=3;canvas.height=2;
    canvas.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(rgba),3,2),0,0);
    return canvas.toDataURL("image/png").split(",")[1];
  },rgba);
  assets.set('/uploads/pixels.png',[Buffer.from(input,'base64'),'image/png']);
  await scan(['/uploads/pixels.png'],'pixels');
  const output = await saved('jxl');
  assert.ok(output.filename.endsWith('.jxl'));
  const decoded = await decodeJxl(output.bytes);
  assert.deepEqual([decoded.width,decoded.height],[3,2]);
  assert.deepEqual([...decoded.data],rgba,'saved JXL pixels must match the source, including alpha');
});

test("JPEGからPNG・JXLへ保存するときは検証と変換で画素を一度だけ展開し、全画素を保つ", async t => {
  const path = "/uploads/pixels.jpg";
  const {page, scan, saved} = await animationPanel(t, new Map([[path, [baselineJpeg, "image/jpeg"]]]));
  await scan([path], "jpeg");
  const pixels = bytes => page.evaluate(async bytes => {
    const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)]));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d");
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    return [...context.getImageData(0, 0, canvas.width, canvas.height).data];
  }, [...bytes]);
  const expected = await pixels(baselineJpeg);
  await page.evaluate(() => {
    const decode = window.createImageBitmap.bind(window);
    window.counts = {decoded: 0, closed: 0};
    window.createImageBitmap = async (...args) => {
      const bitmap = await decode(...args);
      if (args[0].type === "image/jpeg") {
        const close = bitmap.close.bind(bitmap);
        window.counts.decoded++;
        bitmap.close = () => { window.counts.closed++; close(); };
      }
      return bitmap;
    };
  });
  const png = await saved("png");
  assert.deepEqual(await page.evaluate(() => window.counts), {decoded: 1, closed: 1});
  assert.deepEqual(await pixels(png.bytes), expected);
  const jxl = await saved("jxl");
  assert.deepEqual(await page.evaluate(() => window.counts), {decoded: 2, closed: 2});
  const decoded = await decodeJxl(jxl.bytes);
  assert.deepEqual([decoded.width, decoded.height], [3, 2]);
  assert.deepEqual([...decoded.data], expected);
});
