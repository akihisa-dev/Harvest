import assert from "node:assert/strict";
import test from "node:test";
import {getOriginalJpegPage, inspectJpegStructure} from "../dist/extension/core/jpeg.js";
import {baselineJpeg, progressiveJpeg, exifJpeg, brokenJpegs, undecodableJpeg} from "./jpeg-fixtures.mjs";

test("JPEG直接保存候補は完全な成分・表・走査・終端を持ち、正常な元データを保持する", () => {
  for (const bytes of [baselineJpeg, progressiveJpeg]) {
    assert.deepEqual(getOriginalJpegPage(bytes), {jpeg: bytes, width: 3, height: 2});
    assert.equal(getOriginalJpegPage(bytes).jpeg, bytes);
  }
  assert.equal(getOriginalJpegPage(exifJpeg), null, "EXIFは従来どおりPDF直接埋込みの対象外");
  assert.deepEqual(inspectJpegStructure(exifJpeg), {width: 3, height: 2, canEmbed: false});
  assert.ok(getOriginalJpegPage(undecodableJpeg), "構造上の候補でもブラウザーの画素検証が必要");
  for (const [name, bytes] of Object.entries(brokenJpegs)) {
    assert.equal(inspectJpegStructure(bytes), null, name);
    assert.equal(getOriginalJpegPage(bytes), null, name);
  }
});

test("JPEGの走査では通常データとエスケープを数え、再開マーカーだけの空区間や切断を拒否する", () => {
  const sos = baselineJpeg.findIndex((value, i) => value === 0xff && baselineJpeg[i + 1] === 0xda);
  assert.ok(sos > 0);
  const start = sos + 2 + (baselineJpeg[sos + 2] << 8) + baselineJpeg[sos + 3];
  const scan = (...bytes) => new Uint8Array([...baselineJpeg.subarray(0, start), ...bytes]);
  const expected = inspectJpegStructure(baselineJpeg);
  for (const data of [[0xff, 0], [1, 2, 3, 0xff, 0xd0, 4], [0xff, 0xd7, 0xff, 0, 0xff]]) {
    assert.deepEqual(inspectJpegStructure(scan(...data, 0xff, 0xd9)), expected);
  }
  for (const tail of [[0xff, 0xd9], [0xff, 0xd0, 0xff, 0xd9], [1, 2, 3], [1, 0xff, 0xff], [1, 0xff, 0]]) {
    assert.equal(inspectJpegStructure(scan(...tail)), null);
  }
});
