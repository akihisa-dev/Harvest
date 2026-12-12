import { inspectWebpAnimation } from "./webp-animation.js";
import { readIsoBox } from "./iso-boxes.js";
/** A bounded container hint gates animation decoding, including unavailable codecs. */
export function animatedImageType(bytes, visitChunk) {
    const text = (at, value) => [...value].every((c, i) => bytes[at + i] === c.charCodeAt(0));
    const webp = inspectWebpAnimation(bytes, visitChunk);
    if (webp === "invalid")
        throw new Error("アニメーション画像のデータが不完全または破損しています。");
    if (webp === "animated")
        return "image/webp";
    if (webp === "static")
        return null;
    if (text(0, "\x89PNG\r\n\x1a\n")) {
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        for (let offset = 8; offset < bytes.length;) {
            visitChunk?.();
            if (offset + 12 > bytes.length)
                throw new Error("アニメーション画像のデータが不完全または破損しています。");
            const size = view.getUint32(offset), end = offset + 12 + size;
            if (end > bytes.length)
                throw new Error("アニメーション画像のデータが不完全または破損しています。");
            if (text(offset + 4, "acTL")) {
                if (size !== 8 || view.getUint32(offset + 8) < 1)
                    throw new Error("アニメーション画像のデータが不完全または破損しています。");
                return "image/png";
            }
            offset = end;
        }
    }
    const box = readIsoBox(bytes, 0, bytes.length);
    if (box?.type === "ftyp") {
        if (box.end - box.dataStart > 4096)
            throw new Error("アニメーション画像のデータが不完全または破損しています。");
        for (let offset = box.dataStart; offset + 4 <= box.end; offset += 4) {
            if (offset === box.dataStart + 4)
                continue;
            if (text(offset, "avis"))
                return "image/avif";
        }
    }
    return null;
}
/** Cross-check declared WebP/APNG frames against the decoder's completed track. */
export function declaredAnimationFrames(bytes, type) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (type === "image/webp") {
        let frames = 0;
        for (let offset = 12; offset + 8 <= bytes.length;) {
            const size = view.getUint32(offset + 4, true);
            if (String.fromCharCode(...bytes.subarray(offset, offset + 4)) === "ANMF")
                frames++;
            offset += 8 + size + size % 2;
        }
        return frames;
    }
    if (type === "image/png") {
        for (let offset = 8; offset + 12 <= bytes.length;) {
            const size = view.getUint32(offset);
            if (String.fromCharCode(...bytes.subarray(offset + 4, offset + 8)) === "acTL")
                return view.getUint32(offset + 8);
            offset += 12 + size;
        }
    }
    return null;
}
/** A one-frame APNG track may omit duration; retain its container delay. */
export function singleApngFrameDuration(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let offset = 8; offset + 12 <= bytes.length;) {
        const size = view.getUint32(offset), end = offset + 12 + size;
        if (end > bytes.length)
            return null;
        if (String.fromCharCode(...bytes.subarray(offset + 4, offset + 8)) === "fcTL") {
            if (size !== 26)
                return null;
            const numerator = view.getUint16(offset + 28), denominator = view.getUint16(offset + 30) || 100;
            return numerator * 1_000_000 / denominator;
        }
        offset = end;
    }
    return null;
}
