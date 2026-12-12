import assert from "node:assert/strict";
import test from "node:test";
import {fetchVideoSize, createVideoSizeLoader} from "../dist/extension/app/media/video-size.js";
import {formatFileSize} from "../dist/extension/core/file-size.js";
import {streamDownloadUrl} from "../dist/extension/core/stream-recording.js";

const item = {url: "https://media.example.test/movie.mp4", sourcePage: "https://page.example.test/", kind: "video"};

test("動画サイズは本文を読まずHEADで確認し、取得先と認証の制限を守る", async t => {
  const requests = [];
  let length = "12345678";
  t.mock.method(globalThis, "fetch", async (url, options) => {
    requests.push({url, options});
    return new Response(null, {headers: {"content-length": length}});
  });
  assert.equal(await fetchVideoSize(item), 12345678);
  assert.equal(formatFileSize(12345678), "12.3 MB");
  assert.equal(formatFileSize(999), "999 B");
  assert.equal(requests[0].url, item.url);
  assert.equal(requests[0].options.method, "HEAD");
  assert.equal(requests[0].options.credentials, "omit");
  await fetchVideoSize({...item, sourcePage: item.url});
  assert.equal(requests[1].options.credentials, "include");
  assert.equal(requests[1].options.redirect, "error");
  for (length of ["", "0", "-1", "1.5", "9007199254740992"]) assert.equal(await fetchVideoSize(item), null);
  const before = requests.length;
  await assert.rejects(fetchVideoSize({...item, url: "http://127.0.0.1/movie.mp4"}));
  assert.equal(requests.length, before);
});

test("YouTubeとTeams／Streamの容量表示ではサイズ不明でも追加照会しない", async t => {
  const request = t.mock.method(globalThis, "fetch", () => assert.fail("容量表示のための追加通信"));
  const youtube = {videoId: "abcdefghijk", quality: "1080p"};
  const watchPage = "https://www.youtube.com/watch?v=" + youtube.videoId;
  const stream = {pageUrl: "https://contoso.sharepoint.com/_layouts/15/stream.aspx?id=%2FRecordings%2Fmeeting.mp4"};
  for (const bytes of [12345678, undefined]) {
    assert.equal(await fetchVideoSize({...item, url: watchPage, youtube: {...youtube, bytes}}), bytes ?? null);
    assert.equal(await fetchVideoSize({...item, url: streamDownloadUrl(stream.pageUrl), stream: {...stream, bytes}}), bytes ?? null);
  }
  assert.equal(request.mock.callCount(), 0);
});

test("解析結果の切り替えで古い取得を中止し、遅い旧応答で新しいサイズを上書きしない", async t => {
  const requests = [];
  t.mock.method(globalThis, "fetch", (url, options) => new Promise(resolve => requests.push({options, resolve})));
  const loader = createVideoSizeLoader({loading: "loading", unknown: "unknown"});
  const element = {textContent: "", hidden: true};
  loader.set(element, item);
  loader.clear();
  assert.equal(requests[0].options.signal.aborted, true);
  loader.set(element, item);
  assert.equal(requests.length, 2);
  requests[1].resolve(new Response(null, {headers: {"content-length": "2000"}}));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(element.textContent, "2.0 KB");
  requests[0].resolve(new Response(null, {headers: {"content-length": "1000"}}));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(element.textContent, "2.0 KB");
  loader.set(element, item);
  assert.equal(requests.length, 2, "通常の描画では再取得しない");
  loader.clear();
});

test("サイズ取得は同時3件までとし、削除後の結果を表示せず失敗時は不明にする", async t => {
  const pending = [];
  t.mock.method(globalThis, "fetch", (url, options) => new Promise(resolve => pending.push({resolve, options})));
  const loader = createVideoSizeLoader({loading: "Checking size…", unknown: "Size unknown"});
  const elements = Array.from({length: 4}, () => ({textContent: "", hidden: true}));
  for (const element of elements) loader.set(element, item);
  assert.equal(pending.length, 3);
  loader.set(elements[0], item);
  assert.equal(pending.length, 3);
  loader.release(elements[0]);
  const previous = elements[0].textContent;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(pending[0].options.signal.aborted, true);
  assert.equal(pending.length, 4);
  pending[0].resolve(new Response(null, {headers: {"content-length": "1000"}}));
  pending[1].resolve(new Response(null, {headers: {"content-length": "2000"}}));
  pending[2].resolve(new Response(null, {status: 405}));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(elements[0].textContent, previous);
  assert.equal(elements[1].textContent, "2.0 KB");
  assert.match(elements[2].textContent, /Size unknown|サイズ不明/);
  loader.clear();
  assert.equal(pending[3].options.signal.aborted, true);
});

test("大量の即時完了でも待機行だけを線形に探索する", async t => {
  let visited = 0;
  for (const key of [Symbol.iterator, "entries"]) {
    const original = Map.prototype[key];
    t.mock.method(Map.prototype, key, function* () {
      for (const pair of original.call(this)) {
        if (pair[1]?.item && pair[1]?.controller) visited++;
        yield pair;
      }
    });
  }
  const loader = createVideoSizeLoader({loading: "loading", unknown: "unknown"});
  const elements = Array.from({length: 1000}, () => ({textContent: "", hidden: true}));
  for (const element of elements) loader.set(element, {...item, youtube: {bytes: 1000, quality: "720p"}});
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(elements.every(element => element.textContent === "720p · 1.0 KB"));
  assert.ok(visited <= elements.length * 2, `探索行数: ${visited}`);
  loader.clear();
});

test("開始前に除去した行とclearした待機行は取得しない", async t => {
  const pending = [];
  t.mock.method(globalThis, "fetch", (_url, options) => new Promise(resolve => pending.push({resolve, options})));
  const loader = createVideoSizeLoader({loading: "loading", unknown: "unknown"});
  const elements = Array.from({length: 6}, () => ({textContent: "", hidden: true}));
  for (const element of elements) loader.set(element, item);
  loader.release(elements[3]);
  pending[0].resolve(new Response(null, {headers: {"content-length": "1000"}}));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(pending.length, 4);
  assert.equal(elements[3].textContent, "loading");
  loader.clear();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(pending.length, 4);
  assert.ok(pending.slice(1).every(request => request.options.signal.aborted));
});
