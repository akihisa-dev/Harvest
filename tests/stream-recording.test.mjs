import assert from 'node:assert/strict';
import test from 'node:test';
import {streamDownloadUrl, isStreamRecording, isStreamRecordingPage, streamRecordingFilename} from '../dist/extension/core/stream-recording.js';
import {inspectStreamRecording} from '../dist/extension/app/browser/stream-recording.js';
import {scanTab} from '../dist/extension/app/browser/page-access.js';
import {ImageCollection} from '../dist/extension/core/image-collection.js';
import {isPageScan} from '../dist/extension/app/contracts/page-contracts.js';
import {createMixedExportController} from '../dist/extension/app/panel/mixed-export-controller.js';
import {downloadManagedRecording} from '../dist/extension/app/browser/managed-download.js';

const pageUrl = 'https://contoso-my.sharepoint.com/personal/user/_layouts/15/stream.aspx?id=' + encodeURIComponent('/personal/user/Documents/Recordings/定例 会議.mp4');
const url = streamDownloadUrl(pageUrl), bytes = 3 * 1024 ** 3;
const tick = () => new Promise(resolve => setImmediate(resolve));
function install(t, key, value) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, {configurable: true, writable: true, value});
  t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key]);
}
function head(t, handler = () => new Response(null, {headers: {'content-type': 'video/mp4', 'content-length': String(bytes)}})) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (target, options) => {
    calls.push({target, options});
    assert.equal(target, url);assert.equal(options.method, 'HEAD');
    assert.equal(options.credentials, 'include');assert.equal(options.redirect, 'error');
    return handler(target, options);
  });
  return calls;
}
function chromeApi(t) {
  const items = new Map(), listeners = new Set(), starts = [], cancelled = [];
  const api = {
    i18n: {getUILanguage: () => 'ja'},
    downloads: {
      async download(options) {const id = starts.length + 1;starts.push(options);items.set(id, {id, state: 'in_progress'});return id;},
      async search({id}) {return items.has(id) ? [items.get(id)] : [];},
      async cancel(id) {cancelled.push(id);finish(id, 'interrupted', {error: 'USER_CANCELED'});},
      onChanged: {addListener: listener => listeners.add(listener), removeListener: listener => listeners.delete(listener)},
    },
  };
  const finish = (id, state, extra = {}) => {
    items.set(id, {id, state, mime: 'video/mp4', fileSize: bytes, ...extra});
    for (const listener of listeners) listener({id, state: {current: state}, ...(extra.error ? {error: {current: extra.error}} : {})});
  };
  install(t, 'chrome', api);
  return {api, finish, starts, cancelled, listeners};
}

test('録画ライブラリーを要素単位で照合し、表記だけの違いと別のパスを区別する', () => {
  for (const [encoded, library] of [['%e8%a8%98%e9%8c%b2', '記録'], ['A&B', 'A&B'], ['A%26B', 'A&B'], ['A%252FB', 'A%2FB']]) {
    const page = new URL('https://contoso.sharepoint.com/sites/team/' + encoded + '/Forms/AllItems.aspx');
    page.searchParams.set('id', '/sites/team/' + library + '/Recordings/50%20.MP4');
    assert.ok(isStreamRecordingPage(page.href));
    assert.equal(streamRecordingFilename({pageUrl: page.href}), '50%20.MP4');
    page.searchParams.set('id', '/sites/team/' + library + '-other/file.mp4');
    assert.equal(streamDownloadUrl(page.href), null);
  }
  const page = new URL('https://contoso.sharepoint.com/sites/team/A%2FB/Forms/AllItems.aspx');
  page.searchParams.set('id', '/sites/team/A/B/file.mp4');
  assert.equal(streamDownloadUrl(page.href), null);
});

test('一覧型の録画は同一ライブラリーの選択MP4だけを取得し、通常の一覧は録画と判定しない', () => {
  for (const prefix of ['', '/sites/team', '/teams/team/subsite', '/personal/user']) {
    const library = `${prefix}/Shared Documents`;
    const page = new URL(`https://contoso.sharepoint.com${prefix}/Shared%20Documents/Forms/AllItems.aspx`);
    for (const file of [null, library, `${library}/preview.png`, '/sites/other/movie.mp4', `${prefix}/Other/movie.mp4`, `${library}/../Other/movie.mp4`]) {
      page.search = '';
      if (file !== null) page.searchParams.set('id', file);
      assert.equal(streamDownloadUrl(page.href), null, page.href);
      assert.equal(isStreamRecordingPage(page.href), false, page.href);
    }
    page.searchParams.set('id', `${library}/Recordings/定例.mp4`);
    assert.equal(isStreamRecordingPage(page.href), true);
    const download = new URL(streamDownloadUrl(page.href));
    assert.equal(download.pathname, `${prefix}/_layouts/15/download.aspx`);
    assert.equal(new URL(download.searchParams.get('SourceUrl')).pathname, `${prefix}/Shared%20Documents/Recordings/%E5%AE%9A%E4%BE%8B.mp4`);
  }
});

test('Streamの会議録画を同一サイトの通常のダウンロード先に限定する', () => {
  assert.equal(new URL(url).pathname, '/personal/user/_layouts/15/download.aspx');
  assert.equal(new URL(url).searchParams.get('SourceUrl'), 'https://contoso-my.sharepoint.com/personal/user/Documents/Recordings/%E5%AE%9A%E4%BE%8B%20%E4%BC%9A%E8%AD%B0.mp4');
  assert.equal(streamRecordingFilename({pageUrl}), '定例 会議.mp4');
  const guid = '12345678-1234-abcd-1234-123456789abc';
  assert.equal(new URL(streamDownloadUrl(`https://contoso.sharepoint.com/sites/team/_layouts/15/stream.aspx?sourcedoc={${guid}}`)).searchParams.get('UniqueId'), guid);
  assert.ok(streamDownloadUrl(pageUrl.replace('stream.aspx', 'onedrive.aspx')));
  for (const invalid of [pageUrl.replace('.sharepoint.com', '.sharepoint.com.evil.test'), pageUrl.replace('https:', 'http:'),
    pageUrl.replace('https://', 'https://user:secret@'), pageUrl + '&ID=other',
    pageUrl.replace(/id=.*/, 'id=' + encodeURIComponent('//evil.test/file.mp4')),
    pageUrl.replace(/id=.*/, 'id=' + encodeURIComponent('/sites/another/file.mp4')),
    pageUrl.replace(/id=.*/, 'id=' + encodeURIComponent('/personal/user/../../private/file.mp4')),
    pageUrl.replace(/id=.*/, 'id=' + encodeURIComponent('/personal/user/a\\file.mp4')),
    pageUrl.replace(/id=.*/, 'id=' + encodeURIComponent('/personal/user/file.m3u8'))]) assert.equal(streamDownloadUrl(invalid), null, invalid);
});

test('3 GiBの録画は本文を読まず容量と録画情報を動画一覧まで引き継ぐ', async t => {
  head(t, () => {
    const response = new Response(null, {headers: {'content-type': 'video/mp4', 'content-length': String(bytes)}});
    for (const name of ['blob', 'arrayBuffer', 'text']) response[name] = () => {throw new Error('Do not buffer recording');};
    return response;
  });
  const stream = await inspectStreamRecording(pageUrl);
  assert.deepEqual(stream, {pageUrl, bytes});
  const media = [{url, kind: 'video', stream}];
  assert.equal(isPageScan({url: pageUrl, title: 'meeting', images: [], media}), true);
  assert.equal(isStreamRecording({...stream, pageUrl: pageUrl.replace('contoso', 'other')}, url), false);
  assert.equal(isStreamRecording({...stream, bytes: -1}, url), false);
  const collection = new ImageCollection();collection.replace([url], pageUrl, media);
  assert.deepEqual(collection.items[0].stream, stream);
  collection.restoreInitialOrderAndSelection();
  assert.equal(Object.values(collection.groups)[0].label, 'MP4 (1件)');
});

const failureMessages = {401: /HTTP 401/, 403: /HTTP 403/, 404: /HTTP 404/, 302: /エラーを返し/, html: /動画以外/, manifest: /動画以外/, empty: /形式または容量/, redirect: /通信または転送先/};
for (const failure of Object.keys(failureMessages).map(value => /^\d+$/.test(value) ? Number(value) : value)) test(`録画の権限・認証・応答が不適切なら取得を拒否する: ${failure}`, async t => {
  head(t, () => {
    if (failure === 'redirect') throw new TypeError('redirect rejected');
    if (typeof failure === 'number') return new Response(null, {status: failure});
    return new Response(null, {headers: {'content-type': failure === 'html' ? 'text/html' : failure === 'manifest' ? 'application/dash+xml' : 'video/mp4',
      'content-length': failure === 'empty' ? '0' : '10'}});
  });
  await assert.rejects(inspectStreamRecording(pageUrl), failureMessages[failure]);
});

for (const status of [405, 501]) for (const partial of [true, false]) test(`HEAD非対応${status}でも同じ取得先のGETから容量を確認し、本文を読み込まない: partial=${partial}`, async t => {
  const calls = [];let cancelled = 0;
  t.mock.method(globalThis, 'fetch', async (target, options) => {
    calls.push(options);assert.equal(target, url);
    assert.equal(options.credentials, 'include');assert.equal(options.redirect, 'error');assert.equal(options.cache, 'no-store');
    if (options.method === 'HEAD') return new Response(null, {status});
    assert.equal(options.headers.Range, 'bytes=0-0');
    const response = new Response(new ReadableStream({cancel() {cancelled++;}}), {status: partial ? 206 : 200,
      headers: {'content-type': 'video/mp4', 'content-length': partial ? '1' : String(bytes), ...(partial ? {'content-range': `bytes 0-0/${bytes}`} : {})}});
    for (const name of ['blob', 'arrayBuffer', 'text']) response[name] = () => {throw new Error('Do not buffer recording');};
    return response;
  });
  assert.deepEqual(await inspectStreamRecording(pageUrl), {pageUrl, bytes});
  assert.equal(calls.length, 2);assert.equal(calls[0].signal, calls[1].signal);assert.equal(cancelled, 1);
});

for (const failure of [403, 405, 'bad-range', 'html']) test(`HEAD非対応後もGETの不正な応答を成功にしない: ${failure}`, async t => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    if (++calls === 1) return new Response(null, {status: 405});
    if (typeof failure === 'number') return new Response(null, {status: failure});
    return new Response(null, {status: 206, headers: {'content-type': failure === 'html' ? 'text/html' : 'video/mp4',
      'content-range': failure === 'bad-range' ? 'bytes 1-2/100' : 'bytes 0-0/100', 'content-length': '1'}});
  });
  await assert.rejects(inspectStreamRecording(pageUrl), failure === 403 ? /HTTP 403/ : failure === 405 ? /エラーを返し/ : failure === 'html' ? /動画以外/ : /形式または容量/);
  assert.equal(calls, 2);
});

test('通信障害と時間切れを権限不足と表示せず、中止はそのまま返す', async t => {
  head(t, () => {throw new TypeError('Failed to fetch');});
  await assert.rejects(inspectStreamRecording(pageUrl), /通信または転送先/);
  t.mock.method(AbortSignal, 'timeout', () => AbortSignal.abort(new DOMException('Expired', 'TimeoutError')));
  await assert.rejects(inspectStreamRecording(pageUrl), /取得先の確認が時間切れ/);
  const controller = new AbortController();controller.abort();
  await assert.rejects(inspectStreamRecording(pageUrl, controller.signal), {name: 'AbortError'});
});

test('録画の汎用バイナリでは添付名の末尾だけでMP4を認識する', async t => {
  const fake = chromeApi(t);
  let name;
  head(t, () => new Response(null, {headers: {'content-type': 'application/octet-stream', 'content-disposition': 'attachment; ' + name}}));
  for (name of ['filename="Team meeting.mp4 minutes.pdf"', 'filename="Team meeting.mp4; minutes.pdf"',
    'filename="meeting.pdf"; note="other.mp4"', 'filename="movie.mp4"; filename*=UTF-8\'\'minutes.pdf',
    'filename="first.mp4"; filename="second.mp4"', 'filename="broken.mp4']) {
    await assert.rejects(downloadManagedRecording({pageUrl}, 'movie.mp4', new AbortController().signal), /動画以外/);
    assert.equal(fake.starts.length, 0);
  }
  for (name of ['filename="Team; meeting.MP4"; size=123', 'filename=meeting.mp4', 'filename="Team \\"A\\".mp4"',
    "filename*=UTF-8''%E4%BC%9A%E8%AD%B0%2Emp4", "filename=abc.mp4; filename*=UTF-8''Team%20meeting.mp4"]) {
    assert.deepEqual(await inspectStreamRecording(pageUrl), {pageUrl});
  }
});

test('MP4添付名のある汎用バイナリだけを録画として扱い、不明な容量は推定しない', async t => {
  head(t, () => new Response(null, {headers: {'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="meeting.mp4"'}}));
  assert.deepEqual(await inspectStreamRecording(pageUrl), {pageUrl});
  t.mock.method(globalThis, 'fetch', async () => new Response(null, {headers: {'content-type': 'application/octet-stream'}}));
  await assert.rejects(inspectStreamRecording(pageUrl), /動画以外/);
});

test('動画要素なしの録画でIDとFileの表記揺れを許容し、重複指定は拒否する', async t => {
  const event = {addListener() {}, removeListener() {}};
  let current;
  install(t, 'chrome', {tabs: {onRemoved: event, get: async () => ({url: current})},
    scripting: {executeScript: async ({func}) => [{documentId: 'doc', result: func.name === 'scanDocument'
      ? {url: current, title: 'meeting', images: []} : current}]}});
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (target, options) => {
    assert.equal(target, streamDownloadUrl(current));
    calls.push(options.method);
    return new Response(null, {headers: {'content-type': 'video/mp4'}});
  });
  for (const key of ['ID', 'iD', 'File', 'FILE']) {
    const file = 'Original%20Name.MP4';
    const id = key.toLowerCase() === 'id';
    const page = new URL('https://contoso.sharepoint.com/sites/team/_layouts/15/' +
      (id ? 'onedrive.aspx' : 'embed.aspx?UniqueId=12345678-1234-abcd-1234-123456789abc'));
    page.searchParams.set(key, id ? '/sites/team/docs/' + file : file);
    current = page.href;
    const scan = await scanTab(1);
    assert.equal(streamRecordingFilename(scan.media[0].stream), file);
    page.searchParams.set(key.toLowerCase(), file);
    current = page.href;
    assert.equal(streamDownloadUrl(current), null);
    assert.deepEqual((await scanTab(1)).images, []);
    page.searchParams.delete(key.toLowerCase());
    page.searchParams.set(key, 'minutes.pdf');
    current = page.href;
    assert.deepEqual((await scanTab(1)).images, []);
  }
  assert.deepEqual(calls, ['HEAD', 'HEAD', 'HEAD', 'HEAD']);
});

test('解析途中の移動を検出し、以前の文書の録画を公開しない', async t => {
  let moved = false;head(t, () => {moved = true;return new Response(null, {headers: {'content-type': 'video/mp4'}});});
  const event = {addListener() {}, removeListener() {}};
  install(t, 'chrome', {tabs: {onRemoved: event, get: async () => ({url: moved ? 'https://elsewhere.test/' : pageUrl})},
    scripting: {executeScript: async ({func}) => [{documentId: 'doc', result: func.name === 'scanDocument'
      ? {url: pageUrl, title: '会議録画', images: ['https://example.test/logo.png']} : pageUrl}]}});
  await assert.rejects(scanTab(1), /ページが移動/);
});

test('録画再生ページを一つの動画として解析し、ロゴや再生用候補を混ぜない', async t => {
  head(t);const event = {addListener() {}, removeListener() {}};
  install(t, 'chrome', {tabs: {onRemoved: event, get: async () => ({url: pageUrl})},
    scripting: {executeScript: async ({func}) => [{documentId: 'doc', result: func.name === 'scanDocument'
      ? {url: pageUrl, title: '会議録画', images: ['https://example.test/logo.png'], hasFrames: true} : pageUrl}]}});
  const result = await scanTab(1);
  assert.deepEqual(result.media, [{url, kind: 'video', stream: {pageUrl, bytes}}]);
  assert.deepEqual(result.images, []);assert.equal(result.hasFrames, false);
});

for (const extra of [{mime: 'text/html'}, {fileSize: 10}, {fileSize: 0}]) test(`Chromeが完了しても録画の形式・サイズが違えば成功にしない: ${JSON.stringify(extra)}`, async t => {
  head(t);const fake = chromeApi(t);
  const promise = downloadManagedRecording({pageUrl}, 'meeting.mp4', new AbortController().signal);
  const rejected = assert.rejects(promise, /形式または容量/);
  await tick();fake.finish(1, 'complete', extra);await rejected;
  assert.equal(fake.listeners.size, 0);
});

test('権限確認中の中止はダウンロードを開始せず、通信も中止する', async t => {
  const fake = chromeApi(t), controller = new AbortController();
  let requestSignal;
  head(t, (_, options) => new Promise((_, reject) => {requestSignal = options.signal;requestSignal.addEventListener('abort', () => reject(requestSignal.reason), {once: true});}));
  const promise = downloadManagedRecording({pageUrl}, 'meeting.mp4', controller.signal);
  const rejected = assert.rejects(promise, {name: 'AbortError'});
  controller.abort();await rejected;
  assert.equal(requestSignal.aborted, true);assert.equal(fake.starts.length, 0);
});

function singleRecordingController(item) {
  return createMixedExportController({
    getSelectedItems: () => [item], getZipFilename: () => 'meeting.zip', getPdfFilename: () => 'meeting.pdf',
    isBusy: () => false, isDisposed: () => false, onBusyChange() {}, onCloseViewer() {},
    onClearSourceUrl() {}, onScrollToFailures() {}, onStatus() {},
  });
}

test('録画1件の保存確認は1回で、拒否後の再試行では最新の容量と照合する', async t => {
  const fake = chromeApi(t), requests = [];
  const item = {url, sourcePage: pageUrl, selected: true, kind: 'video', stream: {pageUrl, bytes}};
  const controller = singleRecordingController(item);
  const settings = {imageFormat: 'original', videoFormat: 'recommend', includeSourcePage: false};
  let status = 403;
  t.mock.method(globalThis, 'fetch', async (target, options) => {
    requests.push([target, options.method ?? 'GET', options.headers?.Range]);
    if (options.method === 'HEAD') return new Response(null, {status, headers: {'content-type': 'video/mp4', 'content-length': '9876'}});
    return new Response(null, {status: 206, headers: {'content-type': 'video/mp4', 'content-range': 'bytes 0-0/1234'}});
  });
  await controller.export(settings);
  assert.equal(fake.starts.length, 0);
  assert.match(controller.pending.failed.get(item), /HTTP 403/);
  assert.ok(!controller.pending.savingStarted);
  status = 405;
  const retry = controller.export(settings);
  await tick();
  const probe = [url, 'HEAD', undefined];
  assert.deepEqual(requests, [probe, probe, [url, 'GET', 'bytes=0-0']]);
  assert.equal(fake.starts.length, 1);
  fake.finish(1, 'complete', {fileSize: bytes});
  await retry;
  assert.equal(controller.pending.failed.size, 1, '解析時の容量に一致しても保存直前の容量と異なれば失敗');
  status = 200;
  const final = controller.export(settings);
  await tick();
  assert.deepEqual(requests, [probe, probe, [url, 'GET', 'bytes=0-0'], probe]);
  assert.equal(fake.starts.length, 2);
  fake.finish(2, 'complete', {fileSize: 9876});
  await final;
  assert.equal(controller.pending, null);
});

test('録画1件の確認中に中止したら遅い成功応答でも転送や再試行状態を残さない', async t => {
  const fake = chromeApi(t), gate = Promise.withResolvers();
  const calls = head(t, () => gate.promise);
  const controller = singleRecordingController({url, sourcePage: pageUrl, selected: true, kind: 'video', stream: {pageUrl, bytes}});
  const saving = controller.export({imageFormat: 'original', videoFormat: 'original', includeSourcePage: false});
  await tick();
  controller.abort();
  assert.equal(calls[0].options.signal.aborted, true);
  gate.resolve(new Response(null, {headers: {'content-type': 'video/mp4'}}));
  await saving;
  assert.equal(fake.starts.length, 0);
  assert.equal(controller.pending, null);
});

for (const format of ['mp4', 'recommend', 'original']) test(`長い録画の${format}保存を中止後、Chromeで未保存分だけ再試行する`, async t => {
  const calls = head(t), fake = chromeApi(t);
  install(t, 'document', {documentElement: {setAttribute() {}}, body: {dataset: {}}, querySelectorAll: () => []});
  const selected = [1, 2].map(() => ({url, sourcePage: pageUrl, selected: true, kind: 'video', stream: {pageUrl, bytes}}));
  let completed = 0;
  const controller = createMixedExportController({getSelectedItems: () => selected, getZipFilename: () => '会議.zip', getPdfFilename: () => '会議.pdf',
    isBusy: () => false, isDisposed: () => false, onBusyChange() {}, onStatus() {}, onCloseViewer() {}, onClearSourceUrl() {}, onCompleted() {completed++;}, onScrollToFailures() {}});
  t.mock.method(URL, 'createObjectURL', () => {throw new Error('Long recordings must not become Blobs');});
  const settings = {imageFormat: 'original', videoFormat: format, includeSourcePage: false};
  const first = controller.export(settings);await tick();
  assert.equal(calls.length, 3, '2件の事前確認と1件目の直前確認');
  assert.equal(fake.starts[0].url, url);fake.finish(1, 'complete');await tick();
  assert.equal(calls.length, 4, '2件目の直前にも再確認');
  assert.equal(fake.starts.length, 2);controller.abort();await first;
  assert.deepEqual(fake.cancelled, [2]);assert.equal(completed, 0);
  const retry = controller.export(settings);await tick();fake.finish(3, 'complete');await retry;
  assert.equal(completed, 1);assert.equal(controller.pending, null);
  assert.deepEqual(fake.starts.map(item => item.filename), ['会議_001.mp4', '会議_002.mp4', '会議_002.mp4']);
  assert.equal(calls.length, 5, '未保存の残り1件は再試行時に1回だけ確認');
  assert.ok(calls.every(call => call.options.method === 'HEAD'));
});

for(const name of ['meeting.mp4','進捗%20確認.mp4','folder%2Fmeeting.mp4','確認%25.mp4','進捗 50%.mp4','確認#1.mp4'])test(`録画の復号済みファイル名を二重に復号しない: ${name}`,()=>{
  const path='/sites/team/Documents/Recordings/'+name;
  const page=new URL('https://contoso.sharepoint.com/sites/team/_layouts/15/stream.aspx');page.searchParams.set('id',path);
  const download=streamDownloadUrl(page.href);
  const source=new URL(download).searchParams.get('SourceUrl');
  assert.equal(decodeURIComponent(new URL(source).pathname),path);
  assert.equal(streamRecordingFilename({pageUrl:page.href}),name);
  const embed=new URL('https://contoso.sharepoint.com/sites/team/_layouts/15/embed.aspx?UniqueId=12345678-1234-abcd-1234-123456789abc');
  embed.searchParams.set('file',name);
  assert.equal(streamRecordingFilename({pageUrl:embed.href}),name);
});

for(const count of [1,2])for(const format of ['original','recommend','mp4'])test(`録画${count}件の${format}は予告したMP4名で保存する`,async t=>{
 const {createExportPresentation}=await import('../dist/extension/app/panel/export-presentation.js');
 head(t);const fake=chromeApi(t);install(t,'document',{documentElement:{setAttribute(){}},body:{dataset:{}},querySelectorAll:()=>[]});
 let selected=Array.from({length:count},()=>({url,sourcePage:pageUrl,selected:true,kind:'video',stream:{pageUrl,bytes}}));
 const presentation=createExportPresentation({getTitle:()=> 'meeting',getSelection:()=>({format:'original',videoFormat:format,includeSourcePage:false,selected}),fallbackTitle:'Harvest',sourceHeading:'Source'});
 const anticipated=presentation.resultFilename;
 assert.equal(anticipated,count===1?'meeting.mp4':'meeting_001.mp4');
 const controller=createMixedExportController({getSelectedItems:()=>selected,getZipFilename:()=>presentation.zipFilename,getPdfFilename:()=>presentation.pdfFilename,
  isBusy:()=>false,isDisposed:()=>false,onBusyChange(){},onStatus(){},onCloseViewer(){},onClearSourceUrl(){},onCompleted(){},onScrollToFailures(){}});
 const work=controller.export({imageFormat:'original',videoFormat:format,includeSourcePage:false});await tick();
 assert.equal(fake.starts[0].filename,anticipated);
 for(let index=0;index<count;index++){fake.finish(index+1,'complete');await tick();}
 await work;assert.equal(fake.starts.length,count);
 selected=[];assert.equal(presentation.resultFilename,'meeting.zip');
 selected=[{url:'https://example.test/one.mp4',sourcePage:pageUrl,selected:true,kind:'video'},{url:'https://example.test/two.mp4',sourcePage:pageUrl,selected:true,kind:'video'}];
 if(format==='original')assert.equal(presentation.resultFilename,'meeting.zip');
});

function progressClock(t) {
 let serial=0;const timers=new Map();
 t.mock.method(globalThis,'setTimeout',(fn,delay)=>{assert.equal(delay,250);timers.set(++serial,fn);return serial;});
 t.mock.method(globalThis,'clearTimeout',id=>timers.delete(id));
 return {timers,async step(){const [id,fn]=timers.entries().next().value;timers.delete(id);fn();await tick();}};
}

test('録画の受信量だけが変わっても自分のIDを照会し、完了で進捗監視を終える',async t=>{
 head(t);const fake=chromeApi(t),clock=progressClock(t),fractions=[],queries=[];let received=0;
 const search=fake.api.downloads.search;
 t.mock.method(fake.api.downloads,'search',async query=>{queries.push(query);return (await search(query)).map(item=>({...item,bytesReceived:received,totalBytes:bytes}));});
 const work=downloadManagedRecording({pageUrl},'meeting.mp4',new AbortController().signal,value=>fractions.push(value));await tick();
 for(const fraction of [.01,.5,.99,1]){received=bytes*fraction;await clock.step();}
 assert.equal(fractions.length,5);
 for(const [index,expected] of [0,.01,.5,.99,1].entries()) assert.ok(Math.abs(fractions[index]-expected)<1e-12);
 assert.ok(queries.every(query=>Object.keys(query).join()==='id'&&query.id===1));
 assert.equal(clock.timers.size,1);fake.finish(1,'complete');await work;
 assert.equal(clock.timers.size,0);assert.equal(fake.listeners.size,0);
});

for(const source of ['head','chrome','unknown'])test(`録画の総容量は実データを使い、不明なら時間で増やさない: ${source}`,async t=>{
 head(t,()=>new Response(null,{headers:{'content-type':'video/mp4',...(source==='head'?{'content-length':String(bytes)}:{})}}));
 const fake=chromeApi(t),clock=progressClock(t),fractions=[];const search=fake.api.downloads.search;
 t.mock.method(fake.api.downloads,'search',async query=>(await search(query)).map(item=>({...item,bytesReceived:bytes/2,totalBytes:source==='chrome'?bytes:-1})));
 const work=downloadManagedRecording({pageUrl},'meeting.mp4',new AbortController().signal,value=>fractions.push(value));await tick();await clock.step();
 assert.deepEqual(fractions,source==='unknown'?[]:[.5,.5]);fake.finish(1,'complete');await work;assert.equal(clock.timers.size,0);
});

for(const outcome of ['abort','interrupted','poll-error','late'])test(`転送進捗の監視と遅い応答を解放する: ${outcome}`,async t=>{
 head(t);const fake=chromeApi(t),clock=progressClock(t),fractions=[],controller=new AbortController();
 let calls=0,release;const search=fake.api.downloads.search;
 t.mock.method(fake.api.downloads,'search',async query=>{
  calls++;
  if(calls===2&&outcome==='poll-error')throw Error('query failed');
  if(calls===2&&outcome==='late')return new Promise(resolve=>release=()=>resolve([{id:1,state:'in_progress',bytesReceived:bytes/2,totalBytes:bytes}]));
  return (await search(query)).map(item=>({...item,bytesReceived:0,totalBytes:bytes}));
 });
 const work=downloadManagedRecording({pageUrl},'meeting.mp4',controller.signal,value=>fractions.push(value));const rejected=assert.rejects(work);await tick();
 if(outcome==='late'||outcome==='poll-error')await clock.step();
 if(outcome==='poll-error'){
  assert.equal(fake.listeners.size,1);
  assert.equal(clock.timers.size,1);
  fake.finish(1,'interrupted',{error:'NETWORK_FAILED'});
 }
 if(outcome==='abort'||outcome==='late')controller.abort();
 if(outcome==='interrupted')fake.finish(1,'interrupted',{error:'NETWORK_FAILED'});
 await rejected;const before=fractions.length;if(release){release();await tick();}
 assert.equal(clock.timers.size,0);assert.equal(fake.listeners.size,0);assert.equal(fractions.length,before);
});

test('複数録画の転送と保存済み件数を合算し、中止後は未保存分だけ再試行する',async t=>{
 head(t);const fake=chromeApi(t),clock=progressClock(t),received=new Map(),updates=[];
 install(t,'document',{documentElement:{setAttribute(){}},body:{dataset:{}},querySelectorAll:()=>[]});
 const search=fake.api.downloads.search;t.mock.method(fake.api.downloads,'search',async query=>(await search(query)).map(item=>({...item,bytesReceived:received.get(query.id)??0,totalBytes:bytes})));
 const selected=[1,2].map(()=>({url,sourcePage:pageUrl,selected:true,kind:'video',stream:{pageUrl,bytes}}));let completed=0;
 const controller=createMixedExportController({getSelectedItems:()=>selected,getZipFilename:()=> 'meeting.zip',getPdfFilename:()=> 'meeting.pdf',isBusy:()=>false,isDisposed:()=>false,
  onBusyChange(){},onStatus(_message,state,progress){if(state==='busy')updates.push(progress);},onCloseViewer(){},onClearSourceUrl(){},onCompleted(){completed++;},onScrollToFailures(){}});
 const settings={imageFormat:'original',videoFormat:'original',includeSourcePage:false};
 let work=controller.export(settings);await tick();received.set(1,bytes/2);await clock.step();assert.equal(updates.at(-1),'25%');
 fake.finish(1,'complete');await tick();assert.equal(updates.at(-1),'50%');received.set(2,bytes/2);await clock.step();assert.equal(updates.at(-1),'75%');
 controller.abort();await work;assert.equal(clock.timers.size,0);assert.equal(completed,0);
 work=controller.export(settings);await tick();assert.equal(updates.at(-1),'50%');assert.equal(fake.starts.length,3);
 received.set(3,bytes);await clock.step();assert.equal(updates.at(-1),'99%');assert.equal(completed,0);
 fake.finish(3,'complete');await work;assert.equal(completed,1);assert.equal(clock.timers.size,0);assert.ok(updates.every(value=>parseInt(value)<100));
});

for (const phase of ['initial', 'progress', 'missing', 'verify']) {
  test(`照会の失敗後も同じ録画だけを監視し直し、検証して完了する: ${phase}`, async t => {
    head(t);
    const fake = chromeApi(t), clock = progressClock(t), status = [], queries = [];
    const selected = [{url, sourcePage: pageUrl, selected: true, kind: 'video', stream: {pageUrl, bytes}}];
    const search = fake.api.downloads.search;
    let completed = 0;
    t.mock.method(fake.api.downloads, 'search', async query => {
      queries.push(query);
      if (queries.length === (phase === 'initial' ? 1 : 2)) {
        if (phase === 'missing') return [];
        throw Error('temporary lookup failure');
      }
      return search(query);
    });
    const controller = createMixedExportController({
      getSelectedItems: () => selected, getZipFilename: () => 'meeting.zip', getPdfFilename: () => 'meeting.pdf',
      isBusy: () => false, isDisposed: () => false, onBusyChange() {}, onCloseViewer() {}, onClearSourceUrl() {},
      onCompleted() { completed++; }, onStatus(message, state) { status.push([message, state]); }, onScrollToFailures() {},
    });
    const settings = {imageFormat: 'original', videoFormat: 'original', includeSourcePage: false};
    const work = controller.export(settings);
    await tick();
    if (phase === 'progress' || phase === 'missing') await clock.step();
    assert.equal(controller.isRunning, true);
    if (phase !== 'verify') {
      assert.equal(status.at(-1)[1], 'info');
      assert.match(status.at(-1)[0], /Chrome/);
      await controller.export(settings);
      await clock.step();
      assert.equal(status.at(-1)[1], 'busy');
    }
    assert.equal(fake.listeners.size, 1);
    assert.equal(fake.starts.length, 1);
    assert.deepEqual(fake.cancelled, []);
    fake.finish(1, 'complete');
    await work;
    assert.equal(completed, 1);
    assert.equal(fake.listeners.size + clock.timers.size, 0);
    assert.ok(queries.every(query => query.id === 1));
    assert.ok(queries.length >= 3);
  });
}

test('初回照会が遅れても録画は完了通知後にMIMEと容量を別途検証する', {timeout: 2000}, async t => {
  head(t);
  const fake = chromeApi(t), gate = Promise.withResolvers();
  const search = fake.api.downloads.search;
  let queries = 0;
  t.mock.method(fake.api.downloads, 'search', query => ++queries === 1 ? gate.promise : search(query));
  const work = downloadManagedRecording({pageUrl}, 'meeting.mp4', new AbortController().signal);
  await tick();
  assert.equal(queries, 1);
  fake.finish(1, 'complete', {mime: 'text/html'});
  await assert.rejects(work, /形式または容量/);
  assert.equal(queries, 2);
  assert.equal(fake.listeners.size, 0);
  gate.resolve([{id: 1, state: 'complete', mime: 'video/mp4', fileSize: bytes}]);
  await tick();
  assert.equal(queries, 2);
});

for (const end of ['complete', 'interrupted']) {
  test(`録画の取消拒否と一時的な照会失敗でも転送中は重複させない: ${end}`, async t => {
    head(t);
    const fake = chromeApi(t);
    const selected = [{url, sourcePage: pageUrl, selected: true, kind: 'video', stream: {pageUrl, bytes}}];
    const settings = {imageFormat: 'original', videoFormat: 'original', includeSourcePage: false};
    const controller = createMixedExportController({
      getSelectedItems: () => selected, getZipFilename: () => 'batch.zip', getPdfFilename: () => 'batch.pdf',
      isBusy: () => false, isDisposed: () => false, onBusyChange() {}, onCloseViewer() {},
      onClearSourceUrl() {}, onStatus() {}, onScrollToFailures() {},
    });
    t.mock.timers.enable({apis: ['setTimeout']});
    const search = fake.api.downloads.search;
    let attempts = 0;
    t.mock.method(fake.api.downloads, 'search', async query => {
      if (++attempts === 2) throw Error('temporary');
      return search(query);
    });
    t.mock.method(fake.api.downloads, 'cancel', async () => { throw Error('refused'); });
    const first = controller.export(settings);
    await tick();
    controller.abort();
    await tick();
    t.mock.timers.tick(250);
    await tick();
    assert.equal(attempts, 3);
    assert.equal(controller.isRunning, true);
    assert.equal(fake.listeners.size, 1);
    await controller.export(settings);
    assert.equal(fake.starts.length, 1);
    fake.finish(1, end);
    await first;
    assert.equal(fake.listeners.size, 0);
    assert.equal(controller.pending.saved.size, end === 'complete' ? 1 : 0);
    const retry = controller.export(settings);
    await tick();
    if (end === 'interrupted') fake.finish(2, 'complete');
    await retry;
    assert.equal(controller.pending, null);
    assert.equal(fake.listeners.size, 0);
    assert.equal(fake.starts.length, end === 'complete' ? 1 : 2);
  });
}

for (const extra of [{}, {mime: 'text/html'}, {fileSize: 0}, {fileSize: bytes - 1}]) {
  test(`録画完了の照会で形式・容量が得られたら再検索せず判定する: ${JSON.stringify(extra)}`, async t => {
    head(t);
    const fake = chromeApi(t);
    let queries = 0;
    t.mock.method(fake.api.downloads, 'search', async ({id}) => ++queries === 1
      ? [{id, state: 'complete', mime: 'video/mp4', fileSize: bytes, ...extra}] : []);
    const work = downloadManagedRecording({pageUrl}, 'meeting.mp4', new AbortController().signal);
    if (Object.keys(extra).length) await assert.rejects(work, /形式または容量/);
    else await work;
    assert.equal(queries, 1);
    assert.equal(fake.starts.length, 1);
    assert.equal(fake.listeners.size, 0);
  });
}

for (const reason of ['empty', 'partial', 'abort', 'timeout']) {
  test(`録画の完了後に確認不能でも同じIDを再確認し、保存を重複させない: ${reason}`, async t => {
    const requests = head(t), fake = chromeApi(t);
    const selected = [{url, sourcePage: pageUrl, selected: true, kind: 'video', stream: {pageUrl, bytes}}];
    const gate = Promise.withResolvers(), timeout = new AbortController();
    const originalTimeout = AbortSignal.timeout;
    t.mock.method(AbortSignal, 'timeout', delay => delay === 5000 && !timeout.signal.aborted ? timeout.signal : originalTimeout(delay));
    const search = fake.api.downloads.search, queries = [], statuses = [];
    let ready = false, completed = 0;
    t.mock.method(fake.api.downloads, 'search', async query => {
      queries.push(query);
      if (ready || queries.length === 1) return search(query);
      if (reason === 'empty') return [];
      if (reason === 'partial') return [{id: 1, state: 'complete', mime: 'video/mp4'}];
      return gate.promise;
    });
    const controller = createMixedExportController({
      getSelectedItems: () => selected, getZipFilename: () => 'meeting.zip', getPdfFilename: () => 'meeting.pdf',
      isBusy: () => false, isDisposed: () => false, onBusyChange() {}, onCloseViewer() {},
      onClearSourceUrl() {}, onCompleted() {completed++;}, onScrollToFailures() {},
      onStatus(message, state) {statuses.push([message, state]);},
    });
    const settings = {imageFormat: 'original', videoFormat: 'mp4', includeSourcePage: false};
    const first = controller.export(settings);
    await tick();
    fake.finish(1, 'complete');
    await tick();
    if (reason === 'abort') controller.abort();
    if (reason === 'timeout') timeout.abort();
    await first;
    assert.equal(completed, 0);
    assert.equal(controller.isRunning, false);
    assert.equal(fake.listeners.size, 0);
    assert.equal(controller.pending.failed.size, 0);
    assert.ok(controller.pending.unconfirmed);
    assert.match(statuses.at(-1)[0], /Chrome/);
    assert.equal(queries.length, reason === 'empty' || reason === 'partial' ? 3 : 2);
    const before = requests.length;
    ready = true;
    await controller.export(settings);
    assert.equal(completed, 1);
    assert.equal(requests.length, before);
    assert.equal(controller.pending, null);
    assert.equal(fake.starts.length, 1);
    assert.deepEqual(fake.cancelled, []);
    assert.ok(queries.every(query => query.id === 1));
    gate.resolve([{id: 1, state: 'complete', mime: 'text/html', fileSize: bytes}]);
    await tick();
    assert.equal(completed, 1);
    assert.equal(statuses.at(-1)[1], 'success');
  });
}

test('録画の進捗通知で選択一覧を再走査せず、再試行と形式変更では判定を更新する', async t => {
  const fake = chromeApi(t), progress = [], requests = [];
  let reads = 0;
  const recordings = Array.from({length: 50}, (_, i) => {
    const page = pageUrl.replace('.mp4', '-' + i + '.mp4');
    const stream = {pageUrl: page, bytes};
    return {url: streamDownloadUrl(page), sourcePage: page, kind: 'video', selected: true,
      get stream() { reads++; return stream; }};
  });
  let selected = recordings;
  t.mock.method(globalThis, 'fetch', async (target, options) => {
    requests.push([target, options.method ?? 'GET']);
    if (options.method !== 'HEAD') return new Response(null, {status: 403});
    return new Response(null, {headers: {'content-type': 'video/mp4', 'content-length': String(bytes)}});
  });
  const download = fake.api.downloads.download;
  t.mock.method(fake.api.downloads, 'download', async options => {
    const id = await download(options);
    fake.finish(id, id === 41 ? 'interrupted' : 'complete');
    return id;
  });
  const controller = createMixedExportController({
    getSelectedItems: () => selected, getZipFilename: () => 'meeting.zip', getPdfFilename: () => 'meeting.pdf',
    isBusy: () => false, isDisposed: () => false, onBusyChange() {}, onCloseViewer() {},
    onClearSourceUrl() {}, onScrollToFailures() {},
    onStatus(_message, state, value) { if (state === 'busy') progress.push(value); },
  });
  const settings = {imageFormat: 'original', videoFormat: 'original', includeSourcePage: false};
  await controller.export(settings);
  assert.equal(controller.pending.saved.size, 40);
  assert.equal(progress.at(-1), '80%');
  assert.ok(reads <= selected.length * 5, '進捗通知ごとの再走査をしない');
  assert.equal(requests.length, 50 + 41);
  assert.deepEqual(fake.starts.map(entry => entry.url), selected.slice(0, 41).map(item => item.url));
  progress.length = 0;
  reads = 0;
  await controller.export(settings);
  assert.equal(controller.pending, null);
  assert.equal(progress[0], '80%');
  assert.equal(progress.at(-1), '99%');
  assert.ok(reads >= selected.length && reads <= selected.length + 10 * 4);
  assert.deepEqual(fake.starts.slice(41).map(entry => entry.url), selected.slice(40).map(item => item.url));
  assert.equal(requests.length, 50 + 41 + 10 * 2);
  assert.ok(requests.every(([, method]) => method === 'HEAD'));
  selected = recordings.slice(0, 1);
  await controller.export({...settings, videoFormat: 'mp3'});
  assert.equal(controller.pending.failed.size, 1);
  assert.deepEqual(requests.at(-1), [selected[0].url, 'GET']);
  assert.equal(fake.starts.length, 51);
});
