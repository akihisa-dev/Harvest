import assert from "node:assert/strict";
import test from "node:test";
import {prepareMixedExport} from "../dist/extension/app/media/mixed-export-preparation.js";
import {videoId, url, video, audio, template, initialization, join, segment} from "./support/youtube-fixture.mjs";

test("YouTubeの音声取得・組み立て90秒とMP3変換70秒は別の期限を使う", {timeout: 3000}, async t => {
  const previous = {chrome: globalThis.chrome, Worker: globalThis.Worker};
  t.after(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete globalThis[name];
      else globalThis[name] = value;
    }
  });
  t.mock.timers.enable({apis: ["setTimeout"]});
  const address = "https://www.youtube.com/watch?v=" + videoId;
  const evidence = {videoId, title: "fixture", previewUrl: "", formats: [video, audio], capture: {url, body: [...template]}};
  globalThis.chrome = {
    tabs: {query: async () => [{id: 1, url: address}], onRemoved: {addListener() {}, removeListener() {}}},
    scripting: {executeScript: async ({func}) => [{documentId: "player", result: func.name === "readYoutubePage" ? evidence : address}]},
  };
  const bytes = join([initialization(audio), ...[0, 1, 2].map(i => segment(audio, 1, i))]);
  t.mock.method(globalThis, "fetch", async () => new Response(bytes, {headers: {"content-type": "application/vnd.yt-ump"}}));
  const workers = [];
  globalThis.Worker = class {
    postMessage() { workers.push(this); }
    terminate() { this.terminated = true; }
  };
  const item = {url: address, kind: "video", youtube: {videoId, quality: "1080p"}, selected: true};
  const work = {selected: [item], videoFormat: "mp3", resolvedImageFormat: "original", prepared: new Map(), failed: new Map()};
  const run = prepareMixedExport(work, {signal: new AbortController().signal, isStopped: () => false, onProgress() {}});
  const flush = () => new Promise(resolve => setImmediate(resolve));
  await flush();
  t.mock.timers.tick(90_000);
  workers[0].onmessage({data: {blob: new Blob(["aac"], {type: "video/mp4"})}});
  await flush();
  t.mock.timers.tick(30_000);
  await flush();
  assert.equal(work.failed.size, 0);
  assert.equal(work.prepared.size, 0);
  assert.ok(!workers[1].terminated);
  t.mock.timers.tick(40_000);
  const audioOutput = new Blob(["mp3"], {type: "audio/mpeg"});
  workers[1].onmessage({data: {blob: audioOutput}});
  await run;
  assert.equal(work.prepared.get(item).blob, audioOutput);
  assert.ok(workers.every(worker => worker.terminated));
});
