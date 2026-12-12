import { animatedImageType } from "../../core/animated-image.js";
import { inspectJpegStructure } from "../../core/jpeg.js";
import { getImageDimensions } from "../../core/image-dimensions.js";
import { checkCancelled, imageDimensionsError, invalidImage, ImageDataError } from "../contracts/image-data-contract.js";
import { fetchResponse } from "./response-fetch.js";
import { withDecodedImage } from "./decoded-image.js";
import { readImageBytes, rejectPartialExport } from "./image-response-bytes.js";
export { readImageBytes } from "./image-response-bytes.js";
const DEFAULT_TIMEOUT_MS = 20_000;
function responseError(status) {
    if (status === 401 || status === 403) {
        return new ImageDataError("http", "画像へのアクセスが拒否されました。", status);
    }
    if (status === 404 || status === 410) {
        return new ImageDataError("http", "画像が見つかりませんでした。", status);
    }
    if (status === 408 || status === 429 || status >= 500) {
        return new ImageDataError("http", "画像サーバーが応答できませんでした。", status);
    }
    return new ImageDataError("http", "画像を取得できませんでした。", status);
}
const imageFetchErrors = {
    http: responseError,
    cancelled: () => new ImageDataError("cancelled", "画像の取得を中止しました。"),
    timeout: () => new ImageDataError("timeout", "画像の取得に時間がかかりすぎたため中止しました。"),
    failure(error, { signal, sourceSignal }) {
        if (error instanceof ImageDataError)
            return error;
        if (sourceSignal?.aborted)
            return this.cancelled();
        if (signal.aborted || (error instanceof DOMException && error.name === "AbortError"))
            return this.timeout();
        return new ImageDataError("network", "画像を取得できませんでした。通信状態と画像URLを確認してください。");
    },
    settledFailure(error, timedOut) { return timedOut ? this.timeout() : error; },
};
export async function fetchImage(url, options) {
    const source = await fetchImageSource(url, options, false);
    return typeof source === "function" ? source(page => ({ kind: "original", page })) : source;
}
export async function fetchImageSource(url, options, forExport = true) {
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const started = performance.now();
    let animationBytes;
    const source = await fetchResponse(url, { ...options, timeoutMs }, imageFetchErrors, async (response, { sourceSignal }) => {
        const contentType = response.headers.get("content-type") ?? "";
        if (contentType && !contentType.toLowerCase().startsWith("image/")) {
            throw invalidImage("画像データではありません。");
        }
        if (forExport)
            rejectPartialExport(response);
        // Keep the response bytes for direct embedding after structural and decoder validation.
        const bytes = await readImageBytes(response);
        const dimensions = getImageDimensions(bytes);
        if (dimensions) {
            const dimensionsError = imageDimensionsError(dimensions.width, dimensions.height);
            if (dimensionsError)
                throw invalidImage(dimensionsError);
        }
        const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
        const gifMime = contentType.split(";", 1)[0]?.trim().toLowerCase() === "image/gif";
        if (isJpeg && gifMime) {
            throw invalidImage("メディアの種類とデータが一致しません。");
        }
        const jpeg = isJpeg ? inspectJpegStructure(bytes) : null;
        if (isJpeg && !jpeg)
            throw invalidImage("画像を読み込めませんでした。形式が対応していないか、データが壊れています。");
        if (jpeg?.canEmbed) {
            // Share the active deadline with the request. Waiting behind earlier
            // conversions does not consume the remaining validation budget.
            const remaining = timeoutMs - (performance.now() - started);
            return async (consume) => {
                checkCancelled(sourceSignal);
                if (remaining <= 0)
                    throw imageFetchErrors.timeout();
                const deadline = new AbortController();
                const timer = setTimeout(() => deadline.abort(), remaining);
                try {
                    const blob = new Blob([bytes.buffer], { type: "image/jpeg" });
                    return await withDecodedImage(blob, {
                        signal: sourceSignal ? AbortSignal.any([sourceSignal, deadline.signal]) : deadline.signal,
                        invalidDimensions: invalidImage,
                        decodeFailure() {
                            checkCancelled(sourceSignal);
                            return invalidImage("画像を読み込めませんでした。形式が対応していないか、データが壊れています。");
                        },
                    }, image => {
                        if (image.width !== jpeg.width || image.height !== jpeg.height)
                            throw invalidImage("画像の大きさが不正です。");
                        // Encoding has its own cancellation and timeout policy.
                        clearTimeout(timer);
                        return consume({ jpeg: bytes, width: jpeg.width, height: jpeg.height }, blob, image);
                    });
                }
                catch (error) {
                    checkCancelled(sourceSignal);
                    if (deadline.signal.aborted)
                        throw imageFetchErrors.timeout();
                    throw error;
                }
                finally {
                    clearTimeout(timer);
                }
            };
        }
        // PDF embedding has stricter JPEG requirements than saving a JPEG file.
        // Preserve other JPEGs so JPG export can validate and reuse their bytes.
        const originalJpeg = bytes.byteLength >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 &&
            bytes[bytes.byteLength - 2] === 0xff && bytes[bytes.byteLength - 1] === 0xd9;
        if (forExport && !isJpeg && !gifMime && response.body)
            animationBytes = bytes;
        return {
            kind: "bitmap",
            blob: new Blob([bytes.buffer], { type: originalJpeg ? "image/jpeg" : contentType }),
            originalJpeg,
            dimensions,
        };
    });
    // Only keep the hint, after the fetch deadline and before queuing the Blob.
    // Bound prefetch work even for containers with many tiny or nested chunks.
    if (animationBytes && typeof source !== "function" && source.kind === "bitmap" && !options.signal?.aborted) {
        try {
            let chunks = 0;
            const animated = !!animatedImageType(animationBytes, () => {
                if (++chunks > 8192)
                    throw new RangeError();
            });
            return { ...source, animated };
        }
        catch {
            // Defer expensive checks and errors until conversion, after GIF validation.
        }
    }
    return source;
}
