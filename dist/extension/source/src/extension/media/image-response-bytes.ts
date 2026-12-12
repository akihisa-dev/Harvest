import {MAX_MEDIA_BYTES} from "../../core/media-limits.js";
import {IMAGE_TOO_LARGE_MESSAGE, invalidImage, MAX_IMAGE_BYTES} from "../contracts/image-data-contract.js";
import {cancelResponse} from "./response-fetch.js";

/** A complete-file request may receive a self-contained but partial media fragment. */
export function rejectPartialExport(response: Response): void {
  if (response.status !== 206) return;
  const range = /^bytes[ \t]+(\d+)-(\d+)\/(\d+|\*)$/i.exec(response.headers.get("content-range")?.trim() ?? "");
  if (!range) return;
  const first = BigInt(range[1]!), last = BigInt(range[2]!);
  const total = range[3] === "*" ? undefined : BigInt(range[3]!);
  // Inconsistent or missing metadata is not proof that any bytes are missing.
  if (first > last || (total !== undefined && last >= total)) return;
  if (first > 0n || (total !== undefined && last + 1n < total)) {
    throw invalidImage("メディアのデータが不完全または破損しています。");
  }
}

function contentLength(response: Response): number | undefined {
  const value = response.headers.get("content-length")?.trim();
  if (!value || !/^\d+$/.test(value)) return undefined;
  const length = Number(value);
  return Number.isSafeInteger(length) ? length : undefined;
}

/** Read an image response with a hard byte ceiling; the optional limit can only tighten it. */
export async function readImageBytes(response: Response, requestedLimit = MAX_IMAGE_BYTES, onProgress?: (fraction: number) => void): Promise<Uint8Array<ArrayBuffer>> {
  return readBoundedBytes(response, requestedLimit, MAX_IMAGE_BYTES, onProgress);
}

/** Read encoded video/audio using its own ceiling, without relaxing image limits. */
export function readMediaBytes(response: Response, requestedLimit = MAX_MEDIA_BYTES, onProgress?: (fraction: number) => void): Promise<Uint8Array<ArrayBuffer>> {
  return readBoundedBytes(response, requestedLimit, MAX_MEDIA_BYTES, onProgress);
}

async function readBoundedBytes(response: Response, requestedLimit: number, ceiling: number, onProgress?: (fraction: number) => void): Promise<Uint8Array<ArrayBuffer>> {
  if (!Number.isSafeInteger(requestedLimit) || requestedLimit <= 0) {
    throw new RangeError("requestedLimit must be a positive safe integer.");
  }
  const limit = Math.min(requestedLimit, ceiling);
  const declaredLength = contentLength(response);
  if (declaredLength !== undefined && declaredLength > limit) {
    void cancelResponse(response);
    throw invalidImage(IMAGE_TOO_LARGE_MESSAGE);
  }

  const body = response.body;
  if (!body) {
    // Real fetch responses expose a stream. Keep support for body-less test and
    // embedding responses, while still rejecting them once their size is known.
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > limit) throw invalidImage(IMAGE_TOO_LARGE_MESSAGE);
    return bytes;
  }

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      if (value.byteLength > limit - length) {
        void reader.cancel().catch(() => {});
        throw invalidImage(IMAGE_TOO_LARGE_MESSAGE);
      }
      chunks.push(value);
      length += value.byteLength;
      if (declaredLength && length <= declaredLength) onProgress?.(length / declaredLength);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}
