import assert from 'node:assert/strict';
import test from 'node:test';
import {mp4Bytes, fragmentedMp4, brokenMedia} from './media-fixtures.mjs';
import {validateOriginalMedia} from '../dist/extension/app/media/original-media-validation.js';
import {prepareMp4} from '../dist/extension/app/media/mp4-conversion.js';
import {fetchOriginalMedia} from '../dist/extension/app/media/media-fetch.js';

function counted(blob) {
  let reads = 0;
  const read = blob.arrayBuffer.bind(blob);
  blob.arrayBuffer = () => {
    reads++;
    return read();
  };
  return {blob, reads: () => reads};
}

test('未検証のMP4は検査し、成功済みの同一Blobだけ再利用する', async () => {
  const first = counted(new Blob([mp4Bytes], {type: 'video/mp4'}));
  assert.equal(await prepareMp4(first.blob), first.blob);
  assert.equal(await prepareMp4(first.blob), first.blob);
  await validateOriginalMedia(first.blob);
  assert.equal(first.reads(), 1);
  const copy = counted(first.blob.slice(0, first.blob.size, 'video/mp4'));
  assert.equal(await prepareMp4(copy.blob), copy.blob);
  assert.equal(copy.reads(), 1, 'same bytes in a different Blob must be validated');
  const signal = AbortSignal.abort();
  await assert.rejects(validateOriginalMedia(first.blob, signal), error => error.kind === 'cancelled');
});

test('不正MP4の直接呼び出しは毎回検査して拒否する', async () => {
  for (const {type, bytes} of Object.values(brokenMedia).filter(entry => entry.type === 'video/mp4')) {
    const input = counted(new Blob([bytes], {type}));
    for (let i = 0; i < 2; i++)
      await assert.rejects(prepareMp4(input.blob), error => error.kind === 'invalid-image');
    assert.equal(input.reads(), 2);
  }
});

test('読み取り失敗と中止を成功として記録せず、同じBlobの再試行を検査する', async () => {
  for (const mode of ['failure', 'cancel']) {
    const blob = new Blob([mp4Bytes], {type: 'video/mp4'});
    const read = blob.arrayBuffer.bind(blob), controller = new AbortController();
    let reads = 0;
    blob.arrayBuffer = async () => {
      reads++;
      if (reads === 1 && mode === 'failure') throw new Error('transient read failure');
      const bytes = await read();
      if (reads === 1 && mode === 'cancel') controller.abort();
      return bytes;
    };
    await assert.rejects(prepareMp4(blob, controller.signal));
    assert.equal(await prepareMp4(blob), blob);
    assert.equal(reads, 2);
    assert.equal(await prepareMp4(blob), blob);
    assert.equal(reads, 2);
  }
});

test('取得時の全サンプルを1度だけ検査し、MP4保存準備までBlobを読み直さない', async t => {
  const {EncodedPacketSink} = await import('../dist/extension/app/vendor/mediabunny/index.js');
  const read = t.mock.method(Blob.prototype, 'arrayBuffer');
  const first = t.mock.method(EncodedPacketSink.prototype, 'getFirstPacket');
  const next = t.mock.method(EncodedPacketSink.prototype, 'getNextPacket');
  t.mock.method(globalThis, 'fetch', async () => new Response(mp4Bytes, {headers: {'content-type': 'video/mp4'}}));
  const blob = await fetchOriginalMedia('https://media.test/valid.mp4', 'video');
  assert.equal(await prepareMp4(blob), blob);
  const packets = await Promise.all([...first.mock.calls, ...next.mock.calls].map(call => call.result));
  assert.deepEqual(packets.filter(packet => packet?.data.byteLength).map(packet => packet.sequenceNumber), [0, 1, 2]);
  assert.equal(read.mock.callCount(), 0);
  assert.deepEqual(Buffer.from(await blob.arrayBuffer()), mp4Bytes);
});

test('最後のサンプル読み取り中の中止も成功として記録しない', async () => {
  const {EncodedPacketSink} = await import('../dist/extension/app/vendor/mediabunny/index.js');
  const previous = EncodedPacketSink.prototype.getNextPacket;
  const input = counted(new Blob([mp4Bytes], {type: 'video/mp4'}));
  const controller = new AbortController();
  EncodedPacketSink.prototype.getNextPacket = async function(...args) {
    const packet = await previous.apply(this, args);
    if (packet?.data.byteLength && packet.sequenceNumber === 2) controller.abort();
    return packet;
  };
  try {
    await assert.rejects(prepareMp4(input.blob, controller.signal), error => error.kind === 'cancelled');
  } finally {
    EncodedPacketSink.prototype.getNextPacket = previous;
  }
  assert.equal(await prepareMp4(input.blob), input.blob);
  assert.equal(input.reads(), 2);
});


test('通常とfragmented MP4は原本を保ち、mdat外を指すサンプルは取得時とMP4準備で拒否する', async t => {
  for (const bytes of [mp4Bytes, fragmentedMp4]) {
    const blob = new Blob([bytes], {type: 'video/mp4'});
    assert.equal(await prepareMp4(blob), blob);
  }
  const stco = mp4Bytes.indexOf(Buffer.from('stco'));
  const trun = fragmentedMp4.indexOf(Buffer.from('trun'));
  assert.ok(stco > 0 && trun > 0);
  for (const mode of ['header', 'boundary', 'fragment-header']) {
    const bytes = Buffer.from(mode === 'fragment-header' ? fragmentedMp4 : mp4Bytes);
    if (mode === 'fragment-header') {
      const moof = bytes.indexOf(Buffer.from('moof')) - 4;
      bytes.writeInt32BE(-moof, trun + 12);
    } else {
      const offset = mode === 'header' ? 0 : bytes.indexOf(Buffer.from('mdat')) + 2;
      bytes.writeUInt32BE(offset, stco + 12);
    }
    t.mock.method(globalThis, 'fetch', async () => new Response(bytes, {headers: {'content-type': 'video/mp4'}}));
    await assert.rejects(fetchOriginalMedia('https://media.test/broken.mp4', 'video'), error => error.kind === 'invalid-image');
    await assert.rejects(prepareMp4(new Blob([bytes], {type: 'video/mp4'})), error => error.kind === 'invalid-image');
    t.mock.restoreAll();
  }
});

test('MP4検査は未照合の宣言を1件だけ保持し、通常・分割形式の末尾まで照合する', async t => {
  const {EncodedPacketSink} = await import('../dist/extension/app/vendor/mediabunny/index.js');
  let pending = 0, peak = 0, checked = 0;
  for (const method of ['getFirstPacket', 'getNextPacket']) {
    const original = EncodedPacketSink.prototype[method];
    t.mock.method(EncodedPacketSink.prototype, method, async function(...args) {
      const packet = await original.apply(this, args);
      const options = args[method === 'getFirstPacket' ? 0 : 1];
      if (packet && options?.metadataOnly) { pending++; peak = Math.max(peak, pending); }
      else if (packet) { pending--; checked++; }
      return packet;
    });
  }
  for (const bytes of [mp4Bytes, fragmentedMp4]) {
    pending = peak = checked = 0;
    await validateOriginalMedia(new Blob([bytes], {type: 'video/mp4'}));
    assert.equal(peak, 1, '読み取り済み・未照合の宣言を増やさない');
    assert.equal(pending, 0);
    assert.equal(checked, 3, '最後のフレームも検査する');
  }
});

test('最後のサンプルだけがファイルを超えていても、途中までのMP4を成功にしない', async () => {
  const bytes = Buffer.from(mp4Bytes), stsz = bytes.indexOf(Buffer.from('stsz'));
  assert.equal(bytes.readUInt32BE(stsz + 12), 3);
  bytes.writeUInt32BE(bytes.readUInt32BE(stsz + 24) + 100, stsz + 24);
  await assert.rejects(validateOriginalMedia(new Blob([bytes], {type: 'video/mp4'})), error => error.kind === 'invalid-image');
});

for (const [type, kind, bytes] of [
  ['video/webm', 'video', Uint8Array.of(0x1a, 0x45, 0xdf, 0xa3)],
  ['image/avif', 'image', Buffer.from('00000010667479706176696600000000', 'hex')],
]) test(type + 'のローカル検査に失敗しても通信失敗に変換しない', async t => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  t.after(() => {
    if (saved) Object.defineProperty(globalThis, 'Worker', saved);
    else delete globalThis.Worker;
  });
  const controller = new AbortController();
  let mode, finished = 0, transferred;
  Object.defineProperty(globalThis, 'Worker', {configurable: true, value: class {
    constructor() { if (mode === 'start') throw new Error('private details'); }
    postMessage(buffer, transfer) {
      transferred = new Uint8Array(structuredClone(buffer, {transfer}));
      assert.equal(buffer.byteLength, 0);
      if (mode === 'cancel') controller.abort();
      else if (mode === 'error') this.onerror({message: 'private details'});
      else this.onmessage({data: mode === 'invalid' ? 'private details' : mode === 'ok'});
    }
    terminate() { finished++; }
  }});
  t.mock.method(globalThis, 'fetch', async () => new Response(bytes, {headers: {'content-type': type}}));
  const fetchItem = () => fetchOriginalMedia('https://files.example.test/item', kind);
  for (mode of ['start', 'error', 'invalid']) {
    await assert.rejects(fetchItem(), error => {
      assert.equal(error.kind, 'validation');
      assert.match(error.message, mode === 'invalid' ? /検査結果が不正/ : /検査に失敗/);
      assert.doesNotMatch(error.message, /private details/);
      return true;
    });
  }
  mode = 'corrupt';
  await assert.rejects(fetchItem(), {kind: 'invalid-image'});
  mode = 'cancel';
  await assert.rejects(fetchOriginalMedia('https://files.example.test/item', kind, {signal: controller.signal}), {kind: 'cancelled'});
  mode = 'ok';
  const blob = await fetchItem();
  assert.deepEqual([...transferred], [...bytes]);
  transferred.fill(0);
  assert.deepEqual([...new Uint8Array(await blob.arrayBuffer())], [...bytes]);
  assert.equal(finished, 5);

  // An adapter may own its buffer beyond the read. Never detach it in a Worker transfer.
  const original = Uint8Array.from(bytes);
  t.mock.method(globalThis, 'fetch', async () => ({
    ok: true, body: null, headers: new Headers({'content-type': type}), arrayBuffer: async () => original.buffer,
  }));
  const copy = await fetchItem();
  assert.deepEqual([...original], [...bytes]);
  original.fill(0);
  assert.deepEqual([...new Uint8Array(await copy.arrayBuffer())], [...bytes]);
});
