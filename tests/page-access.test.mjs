import assert from "node:assert/strict";
import test from "node:test";
import {scanTab, scanUrl} from "../dist/extension/app/browser/page-access.js";

for (const outcome of ['ok', 'denied', 'reload', 'detach', 'timeout', 'abort', 'top-moved']) {
  test(`iframe補完で外側の結果と解析の寿命を保護する: ${outcome}`, async t => {
    const url = 'https://example.com/page';
    const state = fixture(t);
    const controller = new AbortController();
    let resolveFrames;
    let allReads = 0;
    if (outcome === 'timeout') t.mock.timers.enable({apis: ['setTimeout']});
    chrome.scripting.executeScript = async ({target, func}) => {
      if (!target.allFrames) return [{documentId: outcome === 'top-moved' && allReads ? 'new' : 'top',
        result: func.name === 'scanDocument' ? {url, title: 'outer', images: [url + '.jpg'], hasFrames: true} : url}];
      allReads++;
      if (allReads === 1) {
        if (outcome === 'denied') throw new Error('permission denied');
        if (outcome === 'abort' || outcome === 'timeout') return new Promise(resolve => {resolveFrames = resolve;});
        return [2, 1].map(id => ({frameId: id, documentId: `frame${id}`, result: {
          url: `${url}/frame${id}`, title: 'frame', images: [`${url}/${id}.jpg`], framePath: [id - 1],
        }}));
      }
      return outcome === 'detach' ? [] : [1, 2].map(id => ({frameId: id,
        documentId: outcome === 'reload' ? 'new' : `frame${id}`, result: {url: `${url}/frame${id}`}}));
    };
    const work = scanTab(8, controller.signal);
    if (outcome === 'abort' || outcome === 'timeout') {
      for (let i = 0; i < 15 && !resolveFrames; i++) await Promise.resolve();
      assert.ok(resolveFrames);
      if (outcome === 'abort') controller.abort();
      else t.mock.timers.tick(20_000);
    }
    if (outcome === 'abort' || outcome === 'top-moved') await assert.rejects(work, /終了|ページが移動/);
    else {
      const result = await work;
      assert.deepEqual(result.images, [url + '.jpg']);
      assert.deepEqual(result.frames.map(frame => frame.images[0]), outcome === 'ok' ? [`${url}/1.jpg`, `${url}/2.jpg`] : []);
    }
    if (resolveFrames) {
      resolveFrames([]);
      await Promise.resolve();
      await Promise.resolve();
      assert.equal(allReads, 1, '中止・時間切れの後に再注入しない');
    }
    assert.equal(state.removed.size, 0);
  });
}

for (const stop of ["close", "timeout", "abort"]) {
  test(`録画iframeの終了後は遅いHEADから範囲取得へ進まない: ${stop}`, async t => {
    const url = "https://example.com/page";
    const frame = "https://contoso.sharepoint.com/sites/team/_layouts/15/stream.aspx?id=/sites/team/docs/test.mp4";
    let closed = false, allReads = 0;
    const state = fixture(t, {get: async () => {
      if (closed) throw Error("tab closed");
      return {url, status:"complete"};
    }});
    const controller = new AbortController(), head = Promise.withResolvers(), started = Promise.withResolvers();
    if (stop === "timeout") t.mock.timers.enable({apis:["setTimeout"]});
    chrome.scripting.executeScript = async ({target, func}) => {
      if (!target.allFrames) return [{documentId:"outer", result:func.name === "scanDocument"
        ? {url, title:"outer", images:[url + ".png"], hasFrames:true} : url}];
      allReads++;
      return [{frameId:1, documentId:"one", result:{url:frame, title:"frame", images:[], framePath:[0]}}];
    };
    const methods = [];
    t.mock.method(globalThis, "fetch", async (_, options) => {
      methods.push(options.method ?? "GET");
      started.resolve(options.signal);
      return head.promise;
    });
    const scan = scanTab(8, controller.signal, url);
    const signal = await started.promise;
    assert.equal(signal.aborted, false);
    if (stop === "close") {
      closed = true;
      for (const listener of state.removed) listener(8);
      await assert.rejects(scan, /タブが閉じ/);
    } else if (stop === "timeout") {
      t.mock.timers.tick(20_000);
      const page = await scan;
      assert.deepEqual(page.images, [url + ".png"]);
      assert.deepEqual(page.frames, []);
    } else {
      controller.abort();
      await assert.rejects(scan, /終了/);
    }
    assert.equal(signal.aborted, true);
    assert.equal(state.removed.size, 0);
    head.resolve(new Response(null, {status:stop === "close" ? 405 : 501}));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(methods, ["HEAD"]);
    assert.equal(allReads, 1);
  });
}

test("録画iframeは同じURLの検査だけを共有し、拒否・再解析と文書の出典は混ぜない", async t => {
  const url = "https://example.com/page";
  const base = "https://contoso.sharepoint.com/sites/team/_layouts/15/stream.aspx?id=/sites/team/docs/";
  const first = base + "a.mp4", second = base + "b.mp4";
  const state = fixture(t);
  const frames = [first, second, first, first, first].map((page, index) => ({
    frameId:index + 1, documentId:`frame-${index}`,
    result:{url:page, title:`title-${index}`, framePath:[index], images:["https://example.test/player.jpg"],
      media:[{kind:"video", url:"https://example.test/playback.mp4"}]},
  }));
  chrome.scripting.executeScript = async ({target, func}) => {
    if (!target.allFrames) return [{documentId:"main", result:func.name === "scanDocument"
      ? {url, title:"outer", images:[], hasFrames:true} : url}];
    if (func.name === "scanDocument") return [...frames].reverse();
    return frames.map(({frameId, documentId, result}, index) => ({
      frameId, documentId:index === 3 ? "reloaded" : documentId,
      result:{url:index === 4 ? second : result.url, sourcePage:result.url + "#source-" + index},
    }));
  };
  const calls = [];
  let denied = true;
  t.mock.method(globalThis, "fetch", async (target, options) => {
    const file = new URL(target).searchParams.get("SourceUrl").split("/").at(-1);
    calls.push([file, options.method ?? "GET", options.headers?.Range, options.credentials, options.redirect]);
    if (file === "a.mp4") {
      if (denied) return new Response(null, {status:403});
      if (options.method === "HEAD") return new Response(null, {status:405});
      return new Response(null, {status:206, headers:{"content-type":"video/mp4", "content-range":"bytes 0-0/100"}});
    }
    return new Response(null, {headers:{"content-type":"video/mp4", "content-length":"200"}});
  });
  const head = name => [name, "HEAD", undefined, "include", "error"];
  const rejected = await scanTab(8);
  assert.deepEqual(calls, [head("a.mp4"), head("b.mp4")]);
  for (const index of [0, 2]) {
    assert.deepEqual(rejected.frames[index].media, []);
    assert.deepEqual(rejected.frames[index].images, []);
  }
  assert.equal(rejected.frames[1].media[0].stream.bytes, 200);
  calls.length = 0;
  denied = false;
  const scan = await scanTab(8);
  assert.deepEqual(calls, [head("a.mp4"), head("b.mp4"), ["a.mp4", "GET", "bytes=0-0", "include", "error"]]);
  assert.deepEqual(scan.frames.map(frame => frame.title), ["title-0", "title-1", "title-2"]);
  assert.deepEqual(scan.frames.map(frame => frame.sourcePage), [first + "#source-0", second + "#source-1", first + "#source-2"]);
  assert.deepEqual(scan.frames.map(frame => frame.media[0].stream), [
    {pageUrl:first, bytes:100}, {pageUrl:second, bytes:200}, {pageUrl:first, bytes:100},
  ]);
  assert.equal(state.removed.size, 0);
});

function mediaSnapshot(url, candidates = [], observed = []) {
  return {url, limited: false, posts: [{key: 'post:123', postId: '123', observed,
    roots: [{requireIdentity: false, player: false, value: {tweet: {rest_id: '123', legacy: {extended_entities: {
      media: candidates.map(item => item.kind === 'image' ? {type: 'photo', media_url_https: item.url} : {
        type: 'video', media_url_https: item.previewUrl,
        video_info: {variants: [item.url, ...(item.variantUrls ?? [])].map((url, index) => ({url, content_type: 'video/mp4', bitrate: index ? 1 : 10}))},
      }),
    }}}}}]}]};
}

for (const path of ['/home', '/user']) test(`Xの${path}は確認済み写真だけ原寸化し、他のページ候補を保持する`, async t => {
  const url = `https://x.com${path}`;
  fixture(t, {get: async () => ({url})});
  const photo = 'https://pbs.twimg.com/media/photo?format=png&name=small';
  const thumb = 'https://pbs.twimg.com/media/photo?format=png&name=thumb';
  const second = 'https://pbs.twimg.com/media/second.png';
  const unconfirmed = 'https://pbs.twimg.com/media/unconfirmed?format=png&name=small';
  const unknown = 'https://pbs.twimg.com/media/unknown?format=unknownformat&name=small';
  const unknownThumb = unknown.replace('small', 'thumb');
  const outside = 'https://example.test/photo.png';
  const avatar = 'https://pbs.twimg.com/profile_images/1/avatar.jpg';
  const poster = 'https://pbs.twimg.com/media/poster?format=png&name=small';
  const images = [photo, thumb, second, unconfirmed, unknown, unknownThumb, outside, avatar];
  const video = {kind: 'video', url: 'https://video.twimg.com/clip.mp4', previewUrl: poster};
  chrome.scripting.executeScript = async ({func}) => [{result: func.name === 'scanXMedia'
    ? mediaSnapshot(url, [{kind: 'image', url: photo}, {kind: 'image', url: second}, {kind: 'image', url: unknown}, video])
    : {url, title: 'X', images, media: [...images.map(url => ({url, kind: 'image'})), video]}}];
  const scan = await scanTab(8, undefined, url);
  const expected = ['https://pbs.twimg.com/media/photo?format=png&name=orig', 'https://pbs.twimg.com/media/second?format=png&name=orig',
    unconfirmed, unknown, unknownThumb, outside, avatar];
  assert.deepEqual(scan.images, expected);
  assert.deepEqual(scan.media, [...expected.map(url => ({url, kind: 'image'})), video]);
});

for (const path of ['/home', '/user']) test(`Xの${path}は解決済み動画のposterだけを除き、不足メディアを保持する`, async t => {
  const url = `https://x.com${path}`;
  fixture(t, {get: async () => ({url})});
  const poster = 'https://pbs.twimg.com/ext_tw_video_thumb/123/img/poster.jpg?name=small';
  const posterThumb = poster.replace('small', 'thumb');
  const unresolved = 'https://pbs.twimg.com/ext_tw_video_thumb/456/img/poster.jpg';
  const other = 'https://pbs.twimg.com/ext_tw_video_thumb/789/img/poster.jpg';
  const photo = 'https://pbs.twimg.com/media/photo.png';
  const video = {kind: 'video', url: 'https://video.twimg.com/clip.mp4', previewUrl: poster};
  const images = [poster, posterThumb, unresolved, other, photo];
  chrome.scripting.executeScript = async ({func}) => [{result: func.name === 'scanXMedia'
    ? mediaSnapshot(url, [{kind: 'image', url: photo}, video], [{kind: 'image', url: unresolved}])
    : {url, title: 'X', images, media: [...images.map(url => ({url, kind: 'image'})), video]}}];
  const scan = await scanTab(8, undefined, url);
  const expected = [unresolved, other, 'https://pbs.twimg.com/media/photo?format=png&name=orig'];
  assert.deepEqual(scan.images, expected);
  assert.deepEqual(scan.media, [...expected.map(url => ({url, kind: 'image'})), video]);
  assert.equal(scan.xDiagnostics.unresolved, 1, '未解決動画の不足通知を保持する');
});

for (const path of ["/i/history", "/i/bookmarks"]) {
  test(`${path}は取得済み投稿を使い、写真の重複とプロフィールを除いて全メディアを結合する`, async t => {
    const url = `https://x.com${path}`;
    fixture(t, {get: async () => ({url})});
    const avatar = "https://pbs.twimg.com/profile_images/1/person.jpg";
    const photo = "https://pbs.twimg.com/media/first?name=small&format=jpg";
    const extraPhoto = "https://pbs.twimg.com/media/second.jpg";
    const video = {url: "https://video.twimg.com/clip.mp4", kind: "video", previewUrl: "https://pbs.twimg.com/media/poster.jpg"};
    const calls = [];
    let scans = 0;
    chrome.scripting.executeScript = async ({func, args}) => {
      calls.push(func.name);
      if (func.name === "waitForXPage") {
        assert.deepEqual(args, [false, 10_000]);
        return [{result: {status: "ready"}}];
      }
      if (func.name === "scanXMedia") return [{result: mediaSnapshot(url, [
        {url: "https://pbs.twimg.com/media/first.jpg", kind: "image"},
        {url: extraPhoto, kind: "image"},
        {url: "https://pbs.twimg.com/media/second?format=jpg&name=large", kind: "image"},
        video,
      ], [{url: photo, kind: "image"}])}];
      scans++;
      return [{result: {url, title: "History", images: scans === 1 ? [avatar] : [avatar, photo],
        media: [{url: avatar, kind: "image"}, ...(scans === 1 ? [] : [{url: photo, kind: "image"}])]}}];
    };
    const result = await scanTab(8, undefined, url);
    assert.deepEqual(calls, ["scanDocument", "scanXMedia"]);
    assert.deepEqual(result.images, ["https://pbs.twimg.com/media/first?format=jpg&name=orig", "https://pbs.twimg.com/media/second?format=jpg&name=orig"]);
    assert.deepEqual(result.media, [{url: "https://pbs.twimg.com/media/first?format=jpg&name=orig", kind: "image"}, {url: "https://pbs.twimg.com/media/second?format=jpg&name=orig", kind: "image"}, video]);
  });
}

test("履歴画面の投稿が読み込めなければプロフィール画像だけで成功しない", async t => {
  const url = "https://x.com/i/history";
  fixture(t, {get: async () => ({url})});
  chrome.scripting.executeScript = async ({func}) => [{result: func.name === "waitForXPage"
    ? {status: "timeout"} : func.name === "scanXMedia" ? {url, posts: [], limited: false} : {url, title: "X", images: ["https://pbs.twimg.com/profile_images/1/person.jpg"]}}];
  await assert.rejects(scanTab(8), /読み込みが完了しませんでした/);
});

for (const change of ["url", "document"]) {
  test(`Xの追加解析中に${change}が変わった場合は結果を結合しない`, async t => {
    const url = "https://x.com/example/status/123";
    fixture(t, {get: async () => ({url})});
    let scans = 0;
    chrome.scripting.executeScript = async ({func}) => {
      if (func.name === "waitForXPage") return [{result: {status: "ready"}, documentId: "first"}];
      if (func.name === "scanXMedia") throw new Error("changed page must not be read");
      scans++;
      return [{
        result: {url: scans > 1 && change === "url" ? `${url}?page=2` : url, title: "post", images: []},
        documentId: scans > 1 && change === "document" ? "second" : "first"
      }];
    };
    await assert.rejects(scanTab(8, undefined, url), /ページが移動/);
  });
}

test("解析開始前に完了したリダイレクトは移動先を出典にする", async t => {
  fixture(t);
  const result = await scanUrl("https://example.com/redirect");
  assert.equal(result.url, "https://example.com/page");
});

function fixture(t, overrides = {}) {
  const updated = new Set();
  const removed = new Set();
  const closedWindowIds = [], closedTabIds = [];
  const createdWindows = [];
  const previous = globalThis.chrome;
  const {windows: windowOverrides = {}, ...tabOverrides} = overrides;
  globalThis.chrome = {
    tabs: {
      create: async () => { throw new Error("tabs.create should not be called"); },
      get: async () => ({status: "complete", url: "https://example.com/page"}),
      remove: async id => { closedTabIds.push(id); },
      onUpdated: {addListener: fn => updated.add(fn), removeListener: fn => updated.delete(fn)},
      onRemoved: {addListener: fn => removed.add(fn), removeListener: fn => removed.delete(fn)},
      ...tabOverrides,
    },
    windows: {
      create: async options => {
        createdWindows.push(options);
        return {id: 17, tabs: [{id: 8}]};
      },
      remove: async id => { closedWindowIds.push(id); },
      ...windowOverrides,
    },
    scripting: {executeScript: async () => [{result: {url: "https://example.com/page", title: "page", images: []}}]},
  };
  t.after(() => { globalThis.chrome = previous; });
  return {updated, removed, closedWindowIds, closedTabIds, createdWindows};
}

test("一時タブの読み込み完了後に解析し、タブと待機リスナーを解放する", async t => {
  const state = fixture(t);
  assert.equal((await scanUrl("https://example.com/page")).title, "page");
  assert.deepEqual(state.createdWindows, [{url: "https://example.com/page", focused: false, state: "minimized", type: "normal"}]);
  assert.deepEqual(state.closedWindowIds, []);
  assert.deepEqual(state.closedTabIds, [8]);
  assert.equal(state.updated.size + state.removed.size, 0);
});

test("タブが途中で閉じられた場合は時間切れを待たずに失敗し後始末する", async t => {
  const state = fixture(t, {get: async () => ({status: "loading"})});
  const work = scanUrl("https://example.com/page");
  const rejected = assert.rejects(work, /閉じられました/);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.removed.size, 1);
  for (const listener of state.removed) listener(8);
  await rejected;
  assert.deepEqual(state.closedWindowIds, []);
  assert.deepEqual(state.closedTabIds, [8]);
  assert.equal(state.updated.size + state.removed.size, 0);
});

test("一時タブの取得失敗でもリスナーとタブを解放する", async t => {
  const state = fixture(t, {get: async () => { throw new Error("missing tab"); }});
  await assert.rejects(scanUrl("https://example.com/page"), /開けません/);
  assert.deepEqual(state.closedWindowIds, []);
  assert.deepEqual(state.closedTabIds, [8]);
  assert.equal(state.updated.size + state.removed.size, 0);
});

test("読み込みが完了しないタブは時間切れになり解放される", async t => {
  const state = fixture(t, {get: async () => ({status: "loading"})});
  t.mock.timers.enable({apis: ["setTimeout"]});
  const rejected = assert.rejects(scanUrl("https://example.com/page"), /時間切れ/);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.updated.size, 1);
  t.mock.timers.tick(20000);
  await rejected;
  assert.deepEqual(state.closedWindowIds, []);
  assert.deepEqual(state.closedTabIds, [8]);
  assert.equal(state.updated.size + state.removed.size, 0);
});

test("パネル終了による中断は待機を解放し、遅い解析結果を受け取らない", async t => {
  const state = fixture(t);
  let finish;
  chrome.scripting.executeScript = () => new Promise(resolve => { finish = resolve; });
  const controller = new AbortController();
  const rejected = assert.rejects(scanUrl("https://example.com/page", controller.signal), /終了しました/);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(finish);
  controller.abort();
  await rejected;
  finish([{result: {url: "https://example.com/page", title: "late", images: []}}]);
  assert.deepEqual(state.closedWindowIds, []);
  assert.deepEqual(state.closedTabIds, [8]);
  assert.equal(state.updated.size + state.removed.size, 0);
});

test("作成されたウィンドウのタブIDがない場合は他のタブを閉じない", async t => {
  const state = fixture(t, {windows: {create: async () => ({id: 17, tabs: [{}]})}});
  await assert.rejects(scanUrl("https://example.com/page"), /開けません/);
  assert.deepEqual(state.closedWindowIds, []);
  assert.deepEqual(state.closedTabIds, []);
});

test("作成されたウィンドウのIDがない場合は他のウィンドウを閉じずに失敗する", async t => {
  const state = fixture(t, {windows: {create: async () => ({tabs: [{id: 8}]})}});
  await assert.rejects(scanUrl("https://example.com/page"), /開けません/);
  assert.deepEqual(state.closedWindowIds, []);
  assert.deepEqual(state.closedTabIds, [8]);
});

test("作成時のタブが特定できなければ推測して閉じない", async t => {
  const state = fixture(t, {windows: {create: async () => ({id: 17, tabs: [{id: 8}, {id: 9}]})}});
  await assert.rejects(scanUrl("https://example.com/page"), /開けません/);
  assert.deepEqual(state.closedWindowIds, []);
  assert.deepEqual(state.closedTabIds, []);
});

for (const end of ["success", "error", "abort", "closed"]) {
  test(`解析中に一時ウィンドウへ追加した別タブを残す: ${end}`, async t => {
    const tabs = new Set([8]);
    const state = fixture(t, {remove: async id => {
      if (!tabs.delete(id)) throw new Error("already closed");
    }});
    const controller = new AbortController();
    chrome.scripting.executeScript = async () => {
      tabs.add(9);
      if (end === "error") throw new Error("read failed");
      if (end === "abort") controller.abort();
      if (end === "closed") {
        tabs.delete(8);
        for (const listener of state.removed) listener(8);
      }
      return [{result: {url: "https://example.com/page", title: "page", images: []}}];
    };
    const scan = scanUrl("https://example.com/page", controller.signal);
    if (end === "success") await scan;
    else await assert.rejects(scan, /読み取れません|終了しました|閉じられました/);
    assert.deepEqual([...tabs], [9]);
    assert.deepEqual(state.closedWindowIds, []);
  });
}

test("ウィンドウ作成中に中断しても遅れて作成されたウィンドウを閉じる", async t => {
  const state = fixture(t, {windows: {create: () => new Promise(resolve => { state.resolveCreate = resolve; })}});
  const controller = new AbortController();
  const rejected = assert.rejects(scanUrl("https://example.com/page", controller.signal), /終了しました/);
  for (let i = 0; i < 5 && !state.resolveCreate; i++) await Promise.resolve();
  assert.ok(state.resolveCreate);
  controller.abort();
  state.resolveCreate({id: 17, tabs: [{id: 8}]});
  await rejected;
  assert.deepEqual(state.closedWindowIds, []);
  assert.deepEqual(state.closedTabIds, [8]);
});

test("解析中に別ページへ移動したタブの古い結果を採用しない", async t => {
  fixture(t, {get: async () => ({url: "https://example.com/next"})});
  await assert.rejects(scanTab(8), /ページが移動/);
});

test("解析自体が応答しない場合にも時間切れになる", async t => {
  fixture(t);
  t.mock.timers.enable({apis: ["setTimeout"]});
  chrome.scripting.executeScript = () => new Promise(() => {});
  const rejected = assert.rejects(scanTab(8), /時間切れ/);
  t.mock.timers.tick(20000);
  await rejected;
});

test("読み込み後の解析中にタブが閉じられても即座に失敗する", async t => {
  const state = fixture(t);
  chrome.scripting.executeScript = () => new Promise(() => {});
  const rejected = assert.rejects(scanTab(8), /閉じられました/);
  for (const listener of state.removed) listener(8);
  await rejected;
  assert.equal(state.removed.size, 0);
});

test("X動画ページは投稿の読み込みを待って再解析し、MAINでプレイヤー情報を読む", async t => {
  const url = "https://x.com/example/status/123/video/1";
  fixture(t, {get: async () => ({url})});
  const calls = [];
  let pageScans = 0;
  chrome.scripting.executeScript = async injection => {
    calls.push({name: injection.func.name, world: injection.world, args: injection.args});
    if (injection.func.name === "waitForXPage") return [{result: {status: "ready"}}];
    if (injection.func.name === "scanXMedia")
      return [{result: mediaSnapshot(url, [{url: "https://video.twimg.com/example.mp4", kind: "video"}], [{url: "https://pbs.twimg.com/media/photo?format=jpg&name=orig", kind: "image"}])}];
    pageScans++;
    return [{
      result: {
        url,
        title: "post",
        images: pageScans === 1
          ? ["https://pbs.twimg.com/profile_images/1/avatar.jpg"]
          : ["https://pbs.twimg.com/media/photo.jpg", "https://pbs.twimg.com/profile_images/1/avatar.jpg"]
      }
    }];
  };
  const result = await scanTab(8, undefined, url);
  assert.equal(pageScans, 2);
  assert.deepEqual(result.images, ["https://pbs.twimg.com/media/photo?format=jpg&name=orig"]);
  assert.deepEqual(result.media, [{url: "https://video.twimg.com/example.mp4", kind: "video"}, {url: "https://pbs.twimg.com/media/photo?format=jpg&name=orig", kind: "image"}]);
  assert.deepEqual(calls.map(call => call.name), ["scanDocument", "waitForXPage", "scanDocument", "scanXMedia"]);
  assert.deepEqual(calls[1].args, [true, 10_000, "123"]);
  assert.deepEqual(calls[2].args, ["123", false, "post"]);
  assert.deepEqual(calls[3].args, ["123"]);
  assert.equal(calls[3].world, "MAIN");
});

test("Xが投稿を制限している場合、プロフィール画像を成功した結果として返さない", async t => {
  const url = "https://x.com/example/status/123";
  fixture(t, {get: async () => ({url})});
  chrome.scripting.executeScript = async ({func}) => [{result: func.name === "waitForXPage" ? {status: "restricted"} : {url, title: "post", images: ["https://pbs.twimg.com/profile_images/1/avatar.jpg"]}}];
  await assert.rejects(scanTab(8), /表示を制限/);
});

test("X動画ページでMP4を読めない場合は理由を示し、画像だけの成功にしない", async t => {
  const url = "https://x.com/example/status/123/video/1";
  fixture(t, {get: async () => ({url})});
  chrome.scripting.executeScript = async ({func}) => {
    if (func.name === "waitForXPage") return [{result: {status: "ready"}}];
    if (func.name === "scanXMedia") return [{result: mediaSnapshot(url)}];
    return [{result: {url, title: "post", images: []}}];
  };
  await assert.rejects(scanTab(8), /MP4のURLを取得できません/);
});

test("Xの読み込み待機中の中止で遅い結果を採用しない", async t => {
  const url = "https://x.com/example/status/123/video/1";
  fixture(t, {get: async () => ({url})});
  let finish;
  chrome.scripting.executeScript = async ({func}) => {
    if (func.name === "waitForXPage") return new Promise(resolve => { finish = resolve; });
    return [{result: {url, title: "post", images: []}}];
  };
  const controller = new AbortController();
  const work = scanTab(8, controller.signal, url);
  const rejected = assert.rejects(work, /終了しました/);
  for (let index = 0; index < 10 && !finish; index++) await Promise.resolve();
  assert.ok(finish);
  controller.abort();
  await rejected;
  finish([{result: {status: "ready"}}]);
});

for (const failure of ["unavailable", "incomplete"]) test(`Xの${failure}では確定済みの画像集合を置き換えない`, async t => {
  const url = "https://x.com/example/status/123";
  fixture(t, {query: async () => [{id: 8, url}], get: async () => ({url})});
  chrome.i18n = {getUILanguage: () => "ja"};
  const previousDocument = globalThis.document;
  globalThis.document = {documentElement: {setAttribute() {} }, querySelectorAll: () => []};
  t.after(() => { globalThis.document = previousDocument; });
  chrome.scripting.executeScript = async ({func}) => [{
    result: func.name === "waitForXPage"
      ? {status: failure === "unavailable" ? "unavailable" : "ready"}
      : func.name === "scanXMedia"
        ? mediaSnapshot(url, [], [{kind: "video", url: "blob:https://x.com/unresolved"}])
        : {url, title: "post", images: ["https://pbs.twimg.com/media/other.jpg"]}
  }];
  const {ImageCollection} = await import("../dist/extension/core/image-collection.js");
  const {createScanSessionController} = await import("../dist/extension/app/panel/scan-session-controller.js");
  const collection = new ImageCollection();
  collection.replace(["https://previous.test/retained.jpg"], "https://previous.test/page");
  const previousItems = collection.items;
  const messages = [];
  let published = false;
  const controller = createScanSessionController({
    collection,
    getEnteredUrl: () => "",
    getCollectionSession: () => null,
    clearAnalyzedUrl() {},
    markAnalyzedUrl() {},
    isBusy: () => false,
    isDisposed: () => false,
    onHideSourceInput() {},
    onShowSourceInput() {},
    onBusyChange() {},
    onStatus: message => messages.push(message),
    onResults: () => { published = true; },
  });
  await controller.start();
  assert.equal(collection.items, previousItems);
  assert.equal(published, false);
  assert.equal(controller.state, "results");
  assert.match(messages.at(-1), failure === "unavailable" ? /削除|表示できません/ : /一部取得できません/);
});


test("DOMの低画質URLを既知のvariantだけで置き換え、別動画と画像は残す", async t => {
  const url = "https://x.com/example/status/123/video/1";
  fixture(t, {get: async () => ({url})});
  const low = "https://video.twimg.com/one/low/clip.mp4", high = "https://video.twimg.com/one/high/clip.mp4";
  const other = "https://video.twimg.com/two/high/clip.mp4", photo = "https://images.test/photo.jpg";
  chrome.scripting.executeScript = async ({func}) => {
    if (func.name === "waitForXPage") return [{result: {status: "ready"}}];
    if (func.name === "scanXMedia") return [{result: mediaSnapshot(url, [{url: high, kind: "video", variantUrls: [low], previewUrl: "https://pbs.twimg.com/media/poster.jpg"}], [{url: low, kind: "video"}, {url: other, kind: "video"}, {url: photo, kind: "image"}])}];
    return [{result: {url, title: "post", images: [photo], media: [{url: low, kind: "video"}, {url: other, kind: "video"}, {url: photo, kind: "image"}]}}];
  };
  const result = await scanTab(8, undefined, url);
  assert.deepEqual(result.media, [{url: high, kind: "video", previewUrl: "https://pbs.twimg.com/media/poster.jpg"}, {url: other, kind: "video"}, {url: photo, kind: "image"}]);
  assert.deepEqual(result.images, [photo]);
});

for (const stage of ["waitForXPage", "scanPost", "scanXMedia"]) {
  test(`Xの${stage}が別documentへ到達した場合は後続処理と結果公開を止める`, async t => {
    const url = "https://x.com/example/status/123";
    const state = fixture(t, {get: async () => ({url})});
    const calls = [];
    chrome.scripting.executeScript = async ({func, args}) => {
      const name = func.name === "scanDocument" && args?.[0] ? "scanPost" : func.name;
      calls.push(name);
      const result = name === "waitForXPage" ? {status: "ready"}
        : name === "scanXMedia" ? mediaSnapshot(url) : {url, title: "post", images: []};
      return [{result, documentId: name === stage ? "replacement" : "original"}];
    };
    await assert.rejects(scanTab(8), /ページが移動/);
    assert.equal(calls.at(-1), stage);
    assert.equal(state.removed.size, 0);
  });
}

test("初回にdocument IDがない環境では後続のIDを採用せず、hashだけの移動を許容する", async t => {
  const url = "https://x.com/example/status/123";
  fixture(t, {get: async () => ({url: `${url}#details`})});
  let scans = 0;
  chrome.scripting.executeScript = async ({func}) => {
    if (func.name === "waitForXPage") return [{result: {status: "ready"}, documentId: "wait"}];
    if (func.name === "scanXMedia") return [{result: mediaSnapshot(url)}];
    scans += 1;
    return [{result: {url, title: "post", images: []}, ...(scans > 1 ? {documentId: "post"} : {})}];
  };
  const result = await scanTab(8);
  assert.equal(result.url, url);
  assert.deepEqual(result.media, []);
});

test("中止済みの解析はタブへ注入せず、一時ウィンドウも作らない", async t => {
  const state = fixture(t);
  let injections = 0;
  chrome.scripting.executeScript = async () => {
    injections += 1;
    return [];
  };
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(scanTab(8, controller.signal), /終了しました/);
  await assert.rejects(scanUrl("https://example.com/page", controller.signal), /終了しました/);
  assert.equal(injections, 0);
  assert.deepEqual(state.createdWindows, []);
  assert.equal(state.removed.size + state.updated.size, 0);
});

test("各注入段階の失敗理由を保ち、初回の読み取り失敗でも監視を解放する", async t => {
  const url = "https://x.com/example/status/123";
  const state = fixture(t, {get: async () => ({url})});
  for (const [stage, expected] of [
    ["scanDocument", "このページを読み取れませんでした。Chromeで開けるWebページを指定してください。"],
    ["waitForXPage", "Xの投稿を読み取れませんでした。"],
    ["scanPost", "Xの投稿を読み取れませんでした。"],
    ["scanXMedia", "Xの動画情報を読み取れませんでした。"],
  ]) {
    chrome.scripting.executeScript = async ({func, args}) => {
      const name = func.name === "scanDocument" && args?.[0] ? "scanPost" : func.name;
      if (name === stage) throw new Error("Chrome rejected the injection");
      return [{result: name === "waitForXPage" ? {status: "ready"} : {url, title: "post", images: []}}];
    };
    await assert.rejects(scanTab(8), {message: expected});
    assert.equal(state.removed.size, 0);
  }
});

for (const outcome of ['ready', 'incomplete', 'disappeared', 'limited', 'moved', 'aborted']) {
  test(`不足投稿だけの再試行: ${outcome}`, async t => {
    const url = 'https://x.com/i/history';
    fixture(t, {get: async () => ({url})});
    const controller = new AbortController();
    const preview = 'https://pbs.twimg.com/ext_tw_video_thumb/1/img/poster.jpg';
    let reads = 0;
    chrome.scripting.executeScript = async ({func, args}) => {
      if (func.name === 'waitForXPage') return [{result: {status: 'ready'}}];
      if (func.name !== 'scanXMedia') return [{result: {url, title: 'X', images: []}}];
      reads++;
      if (reads === 2) {
        assert.deepEqual(args, [null, ['post:123']]);
        if (outcome === 'ready') return [{result: mediaSnapshot(url, [{url: 'https://video.twimg.com/clip.mp4', kind: 'video', previewUrl: preview}])}];
        if (outcome === 'disappeared') return [{result: mediaSnapshot(url)}];
        if (outcome === 'moved') return [{result: mediaSnapshot(url + '?changed=1')}];
      }
      const result = mediaSnapshot(url, [], [{kind: 'image', url: preview}]);
      if (outcome === 'limited') result.limited = true;
      if (outcome === 'aborted') queueMicrotask(() => controller.abort());
      return [{result}];
    };
    if (outcome === 'ready') assert.equal((await scanTab(8, controller.signal)).media[0].kind, 'video');
    else await assert.rejects(scanTab(8, controller.signal), outcome === 'limited' ? /読み取りきれず/ : outcome === 'moved' ? /ページが移動/ : outcome === 'aborted' ? /終了/ : /一部取得できません/);
    assert.equal(reads, ['limited', 'aborted'].includes(outcome) ? 1 : 2);
  });
}

for (const partial of [false, true]) test(`Xの画像と動画を表示し、部分取得=${partial}を区別する`, async t => {
  const url = 'https://x.com/i/history';
  fixture(t, {query: async () => [{id: 8, url}], get: async () => ({url})});
  const candidates = [{kind: 'image', url: 'https://pbs.twimg.com/media/photo.jpg'},
    {kind: 'video', url: 'https://video.twimg.com/clip.mp4'}];
  chrome.scripting.executeScript = async ({func}) => [{result: func.name === 'waitForXPage' ? {status: 'ready'}
    : func.name === 'scanXMedia' ? {...mediaSnapshot(url, candidates), limited: partial} : {url, title: 'X', images: []}}];
  const {ImageCollection} = await import('../dist/extension/core/image-collection.js');
  const {createScanSessionController} = await import('../dist/extension/app/panel/scan-session-controller.js');
  const collection = new ImageCollection();
  let initialGroup = 'not-published';
  let status = '';
  const controller = createScanSessionController({collection, getEnteredUrl: () => '', getCollectionSession: () => null,
    clearAnalyzedUrl() {}, markAnalyzedUrl() {}, isBusy: () => false, isDisposed: () => false,
    onHideSourceInput() {}, onShowSourceInput() {}, onBusyChange() {}, onStatus(message) {status = message;},
    onResults: (_title, group) => {initialGroup = group;}});
  await controller.start();
  assert.equal(initialGroup, null);
  assert.equal(controller.state, "results");
  assert.equal(status.length > 0, true, "続き取得を確認できない場合は部分取得を通知する");
  assert.equal(collection.items.length, 2);
  assert.equal(controller.diagnostics.normalized, 2);
  assert.equal(controller.diagnostics.rejected, 0);
  assert.equal(controller.diagnostics.scan.posts, 1);
  assert.equal(JSON.stringify(controller.diagnostics).includes('https:'), false);
  controller.reset();
  assert.equal(controller.diagnostics, null);
});

for (const isX of [false, true]) {
  for (const changed of [false, true]) {
    test(`最終応答後の同一URL再読み込みをdocumentで確認する X=${isX} changed=${changed}`, async t => {
      const url = isX ? "https://x.com/example/status/123" : "https://example.com/page";
      let finalCheck = false;
      fixture(t, {get: async () => { finalCheck = true; return {url: `${url}#fragment`, status: "complete"}; }});
      chrome.scripting.executeScript = async ({func}) => {
        if (finalCheck) return [{result: `${url}#fragment`, documentId: changed ? "replacement" : "original"}];
        const result = func.name === "waitForXPage" ? {status: "ready"}
          : func.name === "scanXMedia" ? mediaSnapshot(url, [{kind: "image", url: "https://pbs.twimg.com/media/photo.jpg"}])
          : {url, title: "old", images: ["https://example.com/photo.jpg"]};
        return [{result, documentId: "original"}];
      };
      if (changed) await assert.rejects(scanTab(8, undefined, url), /ページが移動/);
      else assert.equal((await scanTab(8, undefined, url)).title, "old");
    });
  }
}

for (const ending of ['end', 'failed', 'stalled', 'stop', 'cycle', 'changed']) {
  test(`未読み込みブックマークを順次取得し結果を保護する: ${ending}`, async t => {
    const url='https://x.com/i/history';
    fixture(t, {get:async()=>({url})});
    let fetched=0, reads=0;
    const progress=[];
    chrome.scripting.executeScript=async ({func})=> {
      if (func.name==='fetchXBookmarkPage') {
        fetched++;
        return [{result:fetched===1 || ending==='cycle' ? {status:'advanced',cursor:'next'} : {status:ending}}];
      }
      if (func.name==='scanXMedia') {
        reads++;
        // Only the latest page remains in X; Harvest must preserve older pages.
        const id=String(fetched+1);
        const value=mediaSnapshot(url,[{kind:'image',url:`https://pbs.twimg.com/media/image${id}.jpg`}]);
        value.posts[0].key=`post:${id}`;value.posts[0].postId=id;
        value.posts[0].roots[0].value.tweet.rest_id=id;
        if(fetched) value.posts.push({key:'post:1',postId:'1',observed:[],roots:[]});
        value.bookmarkContinuation=true;
        return [{result:value}];
      }
      return [{result:{url,title:'Bookmarks',images:[]}}];
    };
    const scan=scanTab(8,undefined,url,{shouldStop:()=>ending==='stop' && fetched===1,onProgress:n=>progress.push(n)});
    if(ending==='changed') {await assert.rejects(scan,/ページが移動/);return;}
    const result=await scan;
    assert.equal(fetched,ending==='stop'?1:2);
    assert.equal(result.images.length,ending==='stop'?2:3);
    assert.equal(result.xDiagnostics.bookmarkIncomplete,ending==='end'?undefined:true);
    assert.equal(result.xDiagnostics.bookmarkStopped,ending==='stop'?true:undefined);
    assert.deepEqual(progress,[1,2]);
    assert.equal(reads,fetched+1);
  });
}

for (const outcome of ['ok', 'reload', 'detach', 'navigate']) test(`重複画像の取得元も文書の再確認を通ったiframeだけを使う: ${outcome}`, async t => {
  const {collectPageMedia} = await import('../dist/extension/core/page-media.js');
  const {getImageFetchCredentials} = await import('../dist/extension/app/media/image-fetch-policy.js');
  const url = 'https://outer.test/book', frameUrl = 'https://media.test/viewer', image = 'https://media.test/pages/001.jpg';
  fixture(t, {get: async () => ({url})});
  let allReads = 0;
  chrome.scripting.executeScript = async ({target, func}) => {
    if (!target.allFrames) return [{documentId: 'outer', result: func.name === 'scanDocument' ? {url, title: '', images: [image], hasFrames: true} : url}];
    if (++allReads === 1) return [{frameId: 1, documentId: 'frame', result: {url: frameUrl, title: '', images: [image], framePath: [0]}}];
    return outcome === 'detach' ? [] : [{frameId: 1, documentId: outcome === 'reload' ? 'new' : 'frame',
      result: {url: outcome === 'navigate' ? frameUrl + '/new' : frameUrl, sourcePage: frameUrl}}];
  };
  const scan = await scanTab(8);
  const media = collectPageMedia(scan, scan.frames);
  assert.deepEqual(media.urls, [image]);
  assert.equal(getImageFetchCredentials(image, media.initial.sourcePages.get(image)), outcome === 'ok' ? 'include' : 'omit');
});
