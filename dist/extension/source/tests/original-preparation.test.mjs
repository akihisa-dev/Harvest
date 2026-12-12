import assert from "node:assert/strict";
import test from "node:test";
import {prepareMixedExport} from "../dist/extension/app/media/mixed-export-preparation.js";
import {pngBytes} from "./original-fixtures.mjs";

const tick = () => new Promise(resolve => setImmediate(resolve));
const createWork = () => ({
  selected: Array.from({length: 6}, (_, index) => ({url: `https://example.test/${index}.png`, kind: "image", selected: true})),
  imageFormat: "recommend", resolvedImageFormat: "original", videoFormat: "original", includeSourcePage: false,
  prepared: new Map(), failed: new Map(), saved: new Set(),
});

test("原本画像は先頭待ちでも3件に収まり、順序・破損拒否・失敗分だけの再試行を保つ", async t => {
  const work = createWork(), requests = [], progress = [];
  let releaseHead;
  const head = new Promise(resolve => { releaseHead = resolve; });
  let retry = false;
  t.mock.method(globalThis, "fetch", async url => {
    requests.push(url);
    if (url === work.selected[0].url) await head;
    const bytes = Uint8Array.from(pngBytes);
    if (!retry && url === work.selected[2].url) bytes[29] ^= 1; // Corrupt IHDR CRC.
    return new Response(bytes, {headers: {"content-type": "image/png"}});
  });
  const options = {signal: new AbortController().signal, isStopped: () => false, onProgress: (...value) => progress.push(value)};
  const execution = prepareMixedExport(work, options);
  try {
    for (let attempt = 0; requests.length < 3 && attempt < 100; attempt++) await tick();
    await tick();
    assert.deepEqual(requests, work.selected.slice(0, 3).map(item => item.url));
    assert.equal(work.prepared.size, 0, "先頭より前に後続を公開しない");
  } finally {
    releaseHead();
    await execution;
  }
  assert.deepEqual([...work.prepared.keys()], work.selected.filter((_, index) => index !== 2));
  assert.deepEqual([...work.failed.keys()], [work.selected[2]]);
  assert.deepEqual(progress, Array.from({length: 6}, (_, index) => [index + 1, 6]));
  for (const {blob} of work.prepared.values()) assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), Uint8Array.from(pngBytes));
  const retained = new Map(work.prepared);
  requests.length = 0; retry = true;
  await prepareMixedExport(work, options);
  assert.deepEqual(requests, [work.selected[2].url]);
  assert.equal(work.prepared.size, 6);
  assert.equal(work.failed.size, 0);
  for (const [item, prepared] of retained) assert.equal(work.prepared.get(item), prepared);
});

async function checkPendingFetches(t, format, lastKind, retained, expected) {
  const work = createWork(), controller = new AbortController(), requested = [], aborted = [];
  work.resolvedImageFormat = format;
  const last = work.selected.at(-1);
  last.kind = lastKind;
  if (retained) work.prepared.set(last, {blob: new Blob([pngBytes])});
  t.mock.method(globalThis, "fetch", (url, {signal}) => {
    requested.push(url);
    return new Promise((_, reject) => signal.addEventListener("abort", () => {
      aborted.push(url);
      reject(signal.reason);
    }, {once: true}));
  });
  const execution = prepareMixedExport(work, {
    signal: controller.signal, isStopped: () => controller.signal.aborted,
    onProgress() { assert.fail("中止した結果を通知しない"); },
  });
  const settled = execution.catch(error => { if (error.name !== "AbortError") throw error; });
  try {
    for (let attempt = 0; requested.length < expected && attempt < 100; attempt++) await tick();
    await tick();
    assert.deepEqual(requested, work.selected.slice(0, expected).map(item => item.url));
  } finally {
    controller.abort();
    await settled;
  }
  assert.deepEqual(aborted, requested);
  assert.equal(requested.length, expected);
  assert.equal(work.prepared.size, retained ? 1 : 0);
  assert.equal(work.failed.size, 0);
}

for (const format of ["original", "pdf", "jpg", "png", "jxl"]) {
  test(format + "の中止で3件の取得を止め、待機中の後続を開始しない",
    t => checkPendingFetches(t, format, "image", false, 3));
}
for (const kind of ["video", "gif"]) {
  test(kind + "が未処理なら1件ずつ取得する", t => checkPendingFetches(t, "original", kind, false, 1));
  test(kind + "の準備済みデータを再利用する再試行は画像3件を並行取得する",
    t => checkPendingFetches(t, "original", kind, true, 3));
}

for (const videoFormat of ["original", "mp4", "recommend", "mp3"]) {
  test(`曲名のために選択一覧を再検索せず、混在再試行でも元の連番を保つ: ${videoFormat}`, async t => {
    const {mp4Bytes} = await import("./media-fixtures.mjs");
    const {baselineJpeg} = await import("./jpeg-fixtures.mjs");
    const {readCover} = await import("./support/mp3-cover.mjs");
    const work = createWork(), options = {signal:new AbortController().signal,isStopped:()=>false,onProgress() {}};
    const previewUrl = "https://example.test/cover.jpg";
    work.videoFormat = videoFormat;
    work.selected = [work.selected[0], ...[1, 2].map(i => ({
      url:`https://example.test/${i}.mp4`, kind:"video", selected:true, previewUrl,
    }))];
    const previous = {Worker:globalThis.Worker,createImageBitmap:globalThis.createImageBitmap};
    t.after(() => {
      for (const [key,value] of Object.entries(previous)) {
        if (value === undefined) delete globalThis[key];
        else globalThis[key] = value;
      }
    });
    globalThis.Worker = class {
      postMessage() { this.onmessage({data:{blob:new Blob(["audio"], {type:"audio/mpeg"})}}); }
      terminate() {}
    };
    globalThis.createImageBitmap = async () => ({width:3, height:2, close() {}});
    let failedOnce = false, titleReads = 0;
    Object.defineProperty(work, "audioFilename", {get() {titleReads++; return "batch.zip";}});
    const lookup = t.mock.fn(Array.prototype.indexOf);
    work.selected.indexOf = lookup;
    t.mock.method(globalThis, "fetch", async url => {
      if (url === work.selected[0].url) return new Response(pngBytes,{headers:{"content-type":"image/png"}});
      if (url === previewUrl) return new Response(baselineJpeg,{headers:{"content-type":"image/jpeg"}});
      if (url === work.selected[1].url && !failedOnce) { failedOnce = true; return new Response(null,{status:503}); }
      return new Response(mp4Bytes,{headers:{"content-type":"video/mp4"}});
    });
    await prepareMixedExport(work, options);
    assert.deepEqual([...work.failed.keys()], [work.selected[1]]);
    const retained = work.prepared.get(work.selected[2]);
    await prepareMixedExport(work, options);
    assert.equal(work.failed.size, 0);
    assert.equal(work.prepared.size, 3);
    assert.equal(work.prepared.get(work.selected[2]), retained);
    assert.equal(lookup.mock.callCount(), 0);
    assert.equal(titleReads, videoFormat === "mp3" ? 2 : 0);
    if (videoFormat === "mp3") {
      for (const index of [1, 2]) {
        const bytes = await work.prepared.get(work.selected[index]).blob.arrayBuffer();
        assert.equal(readCover(Buffer.from(bytes)).title, `batch_00${index + 1}`);
      }
    }
  });
}
