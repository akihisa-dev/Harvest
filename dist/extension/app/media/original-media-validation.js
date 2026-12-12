import { mediaTypeMatchesKind, normalizeMediaMimeType, originalMediaType } from "../../core/media-types.js";
import { BufferSource, EncodedPacketSink, Input, MP4 } from "../vendor/mediabunny/index.js";
import { hasCompleteGif, hasCompleteMp4Boxes } from "../../core/original-media-structure.js";
import { indexMediaRanges } from "../../core/iso-media-ranges.js";
import { inspectJpegStructure } from "../../core/jpeg.js";
import { hasCompletePng } from "../../core/original-image-structure.js";
import { readImageBytes, readMediaBytes, rejectPartialExport } from "./image-response-bytes.js";
import { validateWebm } from "./webm-validation.js";
import { inspectWebpAnimation } from "../../core/webp-animation.js";
import { validateIsoImage } from "./iso-image-validation.js";
import { checkCancelled, invalidImage } from "../contracts/image-data-contract.js";
// Blob bytes are immutable. Remember only completed successes by weak identity.
const validatedMedia = new WeakSet();
/** Keep the exact bytes used for validation private until their immutable Blob is ready. */
export async function readValidatedOriginal(response, kind, mimeType, signal, onProgress) {
    const mediaType = originalMediaType(mimeType);
    if (!mediaType || !mediaTypeMatchesKind(kind, mediaType.kind)) {
        throw invalidImage("メディアの形式を確認できませんでした。");
    }
    rejectPartialExport(response);
    const read = kind === "video" ? readMediaBytes : readImageBytes;
    const bytes = await read(response, undefined, onProgress);
    checkCancelled(signal);
    if (!mediaType.matches(bytes))
        throw invalidImage("メディアの種類とデータが一致しません。");
    // Stream chunks are joined in a fresh buffer. A body-less adapter might
    // retain its arrayBuffer(), so inspect the immutable snapshot in that case.
    const blob = new Blob([bytes], { type: mimeType });
    await inspectOriginalMedia(blob, signal, response.body ? bytes : undefined);
    return blob;
}
export function validateOriginalMedia(blob, signal) {
    return inspectOriginalMedia(blob, signal);
}
/** Inspect structure and declared samples without codec support requirements or re-encoding. */
async function inspectOriginalMedia(blob, signal, received) {
    const mimeType = normalizeMediaMimeType(blob.type);
    if (!["image/jpeg", "image/png", "image/gif", "image/webp", "image/avif", "image/heic", "image/heif", "video/mp4", "video/webm"].includes(mimeType))
        return;
    checkCancelled(signal);
    if (validatedMedia.has(blob))
        return;
    const bytes = received ?? new Uint8Array(await blob.arrayBuffer());
    checkCancelled(signal);
    const invalid = () => invalidImage("メディアのデータが不完全または破損しています。");
    if (mimeType !== "video/mp4") {
        const valid = mimeType === "image/jpeg" ? inspectJpegStructure(bytes)
            : mimeType === "image/png" ? hasCompletePng(bytes)
                : mimeType === "video/webm" ? await validateWebm(bytes, signal)
                    : mimeType === "image/webp" ? ["static", "animated"].includes(inspectWebpAnimation(bytes) ?? "")
                        : ["image/avif", "image/heic", "image/heif"].includes(mimeType) ? await validateIsoImage(bytes, signal) : hasCompleteGif(bytes);
        if (!valid)
            throw invalid();
        checkCancelled(signal);
        validatedMedia.add(blob);
        return;
    }
    if (!hasCompleteMp4Boxes(bytes))
        throw invalid();
    const containsMedia = indexMediaRanges(bytes);
    const input = new Input({ formats: [MP4], source: new BufferSource(bytes) });
    let yieldAt = performance.now() + 8;
    try {
        const video = await input.getPrimaryVideoTrack();
        if (!video)
            throw invalid();
        for (const track of await input.getTracks()) {
            const sink = new EncodedPacketSink(track);
            let previousDeclaredPacket;
            let trackBytes = 0;
            // Read one declared sample at a time. The playback iterator preloads a
            // growing queue, which is unnecessary when validating an in-memory file.
            // Metadata must still lead: a data-only read can end at a missing sample.
            for (let declared = await sink.getFirstPacket({ metadataOnly: true }); declared; declared = await sink.getNextPacket(declared, { metadataOnly: true })) {
                // BufferSource promises can all settle in the same task. Yield to a
                // timer so UI cancellation and the caller's deadline can actually run.
                if (performance.now() >= yieldAt) {
                    await new Promise(resolve => setTimeout(resolve, 0));
                    yieldAt = performance.now() + 8;
                }
                checkCancelled(signal);
                const packet = previousDeclaredPacket ? await sink.getNextPacket(previousDeclaredPacket) : await sink.getFirstPacket();
                // The pinned BufferSource demuxer returns sample subarrays of this input.
                // Check identity as well as bounds; copied/decrypted bytes cannot prove an offset.
                if (!packet || packet.data.byteLength !== declared.byteLength
                    || packet.data.buffer !== bytes.buffer
                    || !containsMedia(packet.data.byteOffset - bytes.byteOffset, packet.data.byteLength))
                    throw invalid();
                trackBytes += packet.data.byteLength;
                previousDeclaredPacket = declared;
            }
            if (track === video && !trackBytes)
                throw invalid();
        }
    }
    catch (error) {
        checkCancelled(signal);
        throw invalid();
    }
    finally {
        input.dispose();
    }
    checkCancelled(signal);
    validatedMedia.add(blob);
}
