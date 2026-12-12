import type {PageScan} from "../contracts/page-contracts.js";
import {PageReadSession, withTemporaryPage} from "./page-read-session.js";
import {acquireXPage, xPageTarget, type ScanOptions} from "./x-page-acquisition.js";
import {youtubeVideoId} from "../../core/youtube.js";
import {scanYoutube} from "./youtube-page-access.js";

export type {ScanOptions} from "./x-page-acquisition.js";

/** Public page access: read, acquire site evidence, then verify before publishing. */
export function scanTab(tabId: number, signal?: AbortSignal, requestedUrl?: string, options: ScanOptions = {}): Promise<PageScan> {
  return readTab("current", tabId, signal, requestedUrl, options);
}

async function readTab(source: "current" | "temporary", tabId: number, signal?: AbortSignal,
  requestedUrl?: string, options: ScanOptions = {}): Promise<PageScan> {
  const session = new PageReadSession(tabId, signal);
  const requestedX = requestedUrl ? xPageTarget(requestedUrl) : undefined;
  let result = await session.scanInitialPage(source === "current" ? requestedUrl : undefined,
    requestedX ? requestedX.postId ? "post" : "general" : "auto");
  const youtube = youtubeVideoId(result.url);
  if (youtube) {
    const scan = await scanYoutube(youtube, signal);
    await session.verifyCurrentPage();
    return scan;
  }
  let checkBookmarkList = false;
  const target = xPageTarget(result.url, requestedUrl);
  if (target) ({result, checkBookmarkList} = await acquireXPage(session, result, target, signal, options));
  // X has its own post boundaries; unrelated embedded documents must not widen them.
  else if (result.hasFrames) result = {...result, frames: await session.scanFrames()};
  await session.verifyCurrentPage(checkBookmarkList);
  // A text-only bookmark page has no exportable result to commit. Keep the
  // previous collection and its retry data, even after a partial or stopped read.
  if (checkBookmarkList && !result.media?.length && !result.images.length) {
    throw new Error("Xのブックマークから保存できる画像・動画を取得できませんでした。");
  }
  return result;
}

export function scanUrl(url: string, signal?: AbortSignal, options?: ScanOptions): Promise<PageScan> {
  const youtube = youtubeVideoId(url);
  if (youtube) return scanYoutube(youtube, signal);
  return withTemporaryPage(url, signal, tabId => readTab("temporary", tabId, signal, url, options));
}
