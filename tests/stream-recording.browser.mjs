import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {streamSite} from './support/stream-site.mjs';
import {readCompletedDownload} from './support/animation-panel.mjs';
import {mp4Bytes} from './media-fixtures.mjs';

for (const [kind, current] of [['stream', false], ['library', false], ['library', true], ['embed', false], ['iframe', false]]) {
 const largeRecording = kind === 'stream' || (kind === 'library' && !current);
 test(`実ページ読み取りとCookie認証から${largeRecording ? '65 MiB' : '小容量'}録画の保存までを置換なしで検証: ${kind}, current=${current}`, {timeout: 60000}, async t => {
  const fixture = await streamSite(t, largeRecording ? {} : {recording: mp4Bytes}), {panel, requests, recording} = fixture;
  const row = await fixture.scan(kind, current);
  if (!/meeting\.mp4|recording\.mp4/.test(row)) t.diagnostic(JSON.stringify({kind, row, status: await panel.locator('#status').innerText(), requests, networkErrors: fixture.networkErrors}));
  assert.match(row, /meeting\.mp4|recording\.mp4/, 'サムネイル画像だけでは成功にしない');
  assert.equal(await panel.locator('#images > li').count(), 1);
  await panel.locator('#video-export-format-mp4').check();
  await panel.locator('#export').click();
  await panel.waitForFunction(() => document.querySelector('#status').dataset.state === 'success');
  const item = await panel.evaluate(async () => (await chrome.downloads.search({id: window.downloadIds.at(-1)}))[0]);
  assert.equal(item.state, 'complete');assert.equal(item.fileSize, recording.length);
  const saved = await readCompletedDownload(item.filename);
  assert.equal(createHash('sha256').update(saved).digest('hex'), createHash('sha256').update(recording).digest('hex'));
  const played = await fixture.playSaved(item.filename);
  assert.equal(played.ended, true);assert.ok(played.duration > 0);assert.equal(played.currentTime, played.duration);
  const downloads = requests.filter(request => request.path.endsWith('/download.aspx'));
  assert.ok(downloads.some(request => request.method === 'HEAD'));
  assert.equal(downloads.filter(request => request.method === 'GET').length, 1);
  assert.ok(downloads.every(request => request.authenticated));
});
}

for (const [headStatus, ignoreRange] of [[405, false], [501, false], [405, true]]) {
 const largeRecording = headStatus === 405;
 test(`HEAD非対応でも実Chromeで${largeRecording ? '65 MiB' : '小容量'}録画を最後まで保存する: ${headStatus}, ignoreRange=${ignoreRange}`, {timeout: 60000}, async t => {
  const fixture = await streamSite(t, {headStatus, ignoreRange, ...(largeRecording ? {} : {recording: mp4Bytes})}), {panel, requests, recording} = fixture;
  assert.match(await fixture.scan('stream'), /meeting\.mp4/);
  await panel.locator('#video-export-format-mp4').check();await panel.locator('#export').click();
  await panel.waitForFunction(() => document.querySelector('#status').dataset.state === 'success');
  const item = await panel.evaluate(async () => (await chrome.downloads.search({id: window.downloadIds.at(-1)}))[0]);
  assert.equal(item.state, 'complete');assert.equal(item.fileSize, recording.length);
  assert.equal(createHash('sha256').update(await readCompletedDownload(item.filename)).digest('hex'), createHash('sha256').update(recording).digest('hex'));
  const played = await fixture.playSaved(item.filename);assert.equal(played.ended, true);assert.equal(played.currentTime, played.duration);
  const downloads = requests.filter(request => request.path.endsWith('/download.aspx'));
  assert.ok(downloads.some(request => request.method === 'HEAD'));
  assert.ok(downloads.some(request => request.method === 'GET' && request.range === 'bytes=0-0'));
  assert.equal(downloads.filter(request => request.method === 'GET' && request.range !== 'bytes=0-0').length, 1);
  assert.ok(downloads.every(request => request.authenticated));
});
}

for (const permission of ['denied', 'expired']) test(`仮想Streamの${permission}は実通信で録画保存を拒否する`, {timeout: 60000}, async t => {
  const fixture = await streamSite(t), {panel, requests} = fixture;
  await fixture.scan('stream');
  assert.match(await panel.locator('#images').innerText(), /meeting\.mp4/);
  await panel.locator('#viewer-toggle').click();
  assert.match(await panel.locator('#viewer-thumbnails button').getAttribute('aria-label'), /meeting\.mp4/);
  assert.equal(await panel.locator('#viewer-filename').textContent(), 'meeting.mp4');
  fixture.permission(permission);
  await panel.locator('#video-export-format-mp4').check();
  await panel.locator('#export').click();
  await panel.waitForFunction(() => document.querySelector('#export').dataset.saving === 'false' && !document.querySelector('#failures').hidden);
  assert.match(await panel.locator('#failed-images').innerText(), /meeting\.mp4/);
  assert.doesNotMatch(await panel.locator('#failed-images').innerText(), /download\.aspx/);
  assert.match(await panel.locator('#failures').innerText(), permission === 'denied' ? /HTTP 403/ : /通信または転送先/);
  assert.equal(await panel.evaluate(() => window.downloadIds.length), 0);
  assert.equal(requests.filter(request => request.path.endsWith('/download.aspx') && request.method === 'GET').length, 0);
  assert.notEqual(await panel.locator('#status').getAttribute('data-state'), 'success');
});

for (const filename of ['進捗 50%.mp4', '進捗%20確認.mp4', 'folder%2Fmeeting.mp4', '確認%25.mp4']) test(`仮想SharePointの原本を名前の%を変えず実Chromeで取得する: ${filename}`, {timeout: 60000}, async t => {
  const fixture = await streamSite(t, {filename, recording: mp4Bytes});
  const {panel, requests} = fixture;
  assert.ok((await fixture.scan('stream')).includes(filename));
  await panel.locator('#viewer-toggle').click();
  assert.equal(await panel.locator('#viewer-filename').textContent(), filename);
  await panel.locator('#viewer-toggle').click();
  await panel.locator('#video-export-format-mp4').check();
  await panel.locator('#export').click();
  await panel.waitForFunction(() => document.querySelector('#status').dataset.state === 'success');
  const item = await panel.evaluate(async () => (await chrome.downloads.search({id: window.downloadIds.at(-1)}))[0]);
  assert.equal(item.state, 'complete');
  assert.deepEqual(await readCompletedDownload(item.filename), Buffer.from(mp4Bytes));
  const downloads = requests.filter(request => request.path.endsWith('/download.aspx'));
  assert.ok(downloads.some(request => request.method === 'HEAD'));
  assert.equal(downloads.filter(request => request.method === 'GET').length, 1);
  for (const request of downloads) {
    assert.equal(request.authenticated, true);
    const source = new URLSearchParams(request.query).get('SourceUrl');
    assert.equal(decodeURIComponent(new URL(source).pathname), '/sites/team/Documents/Recordings/' + filename);
  }
});
