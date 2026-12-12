import {isXPageUrl, isXBookmarkUrl} from "../../core/x-page-url.js";
import {parseXMedia, xMediaUrlKey, xOriginalPhotoUrl} from "../../core/x-media.js";
import type {XMediaAnalysis, XMediaSnapshot} from "../../core/x-media.js";
import {mergeMediaCandidates} from "../../core/media-selection.js";
import type {PageScan} from "../contracts/page-contracts.js";
import type {PageReadSession} from "./page-read-session.js";
import {mergeBookmarkSnapshots, supplementXSnapshot} from "./x-scan-evidence.js";

export interface ScanOptions {
  shouldStop?: () => boolean;
  onProgress?: (posts: number) => void;
}

interface XPageTarget {
  readonly postId: string | undefined;
  readonly expectVideo: boolean;
  readonly bookmarkPage: boolean;
}

type XPageReader = Pick<PageReadSession, "waitForPost" | "scanPost" | "scanPostMedia" |
  "assertSourceUrl" | "fetchBookmarkPage" | "waitForMediaRetry">;


const pageMovedMessage = "解析中にページが移動しました。もう一度解析してください。";

export function xPageTarget(sourceUrl: string, requestedUrl?: string): XPageTarget | undefined {
  if (!isXPageUrl(sourceUrl)) return undefined;
  const targetUrl = requestedUrl && isXPageUrl(requestedUrl) ? requestedUrl : sourceUrl;
  const path = new URL(targetUrl).pathname;
  return {
    expectVideo: /\/status\/\d+\/video\/\d+\/?$/i.test(path),
    postId: /\/status\/(\d+)(?:[/]|$)/i.exec(path)?.[1],
    bookmarkPage: isXBookmarkUrl(sourceUrl, true),
  };
}

/** Owns ordered acquisition and retry decisions; the reader owns Chrome and document identity. */
export async function acquireXPage(session: XPageReader, initial: PageScan, target: XPageTarget,
  signal?: AbortSignal, options: ScanOptions = {}): Promise<{result: PageScan; checkBookmarkList: boolean}> {
  let result = initial;
  let snapshot = target.bookmarkPage ? await session.scanPostMedia() : undefined;
  if (target.postId || (target.bookmarkPage && !snapshot?.posts.length)) {
    const state = await session.waitForPost(target.expectVideo, target.postId);
    if (state.status === "restricted") throw new Error("Xがこの投稿の表示を制限しています。Chromeで投稿を表示できる状態にしてから解析してください。");
    if (state.status === "unavailable") throw new Error("Xの投稿が削除されているか、表示できません。");
    if (state.status !== "ready") throw new Error("Xの投稿の読み込みが完了しませんでした。Chromeで投稿を開いてから解析し直してください。");
    result = await session.scanPost(target.postId);
    snapshot = undefined;
  }
  session.assertSourceUrl(result.url);
  snapshot ??= await session.scanPostMedia(target.postId);
  const checkBookmarkList = target.bookmarkPage && !target.postId && snapshot.bookmarkList !== "other";
  // Older snapshots do not say whether continuation was available. Preserve
  // their partial-result notice unless the more specific reload advice applies.
  let bookmarkIncomplete = checkBookmarkList && snapshot.bookmarkContinuation === undefined && !snapshot.bookmarkCaptureMissing;
  let bookmarkStopped = false;
  if (checkBookmarkList && snapshot.bookmarkContinuation) {
    bookmarkIncomplete = true;
    const cursors = new Set<string>();
    while (snapshot.bookmarkContinuation && !signal?.aborted) {
      options.onProgress?.(snapshot.posts.length);
      if (options.shouldStop?.()) { bookmarkStopped = true; break; }
      let page;
      try { page = await session.fetchBookmarkPage(); }
      catch { break; }
      if (page.status === "changed") throw new Error(pageMovedMessage);
      if (page.status === "unavailable") break;
      // Even a failed continuation can have received usable evidence.
      let next;
      try { next = await session.scanPostMedia(); } catch { break; }
      if (next.bookmarkList === "other") throw new Error(pageMovedMessage);
      if (!next.bookmarkContinuation && next.bookmarkList !== "bookmarks") break;
      snapshot = mergeBookmarkSnapshots(snapshot, next);
      if (page.status === "end") { bookmarkIncomplete = false; break; }
      if (page.status !== "advanced" || !page.cursor || cursors.has(page.cursor)) break;
      cursors.add(page.cursor);
    }
  }
  let analysis = parseXMedia(snapshot, target.postId);
  if (!analysis.diagnostics.limited && analysis.missingPosts.length) {
    await session.waitForMediaRetry();
    const retry = await session.scanPostMedia(target.postId, analysis.missingPosts);
    snapshot = supplementXSnapshot(snapshot, retry);
    analysis = parseXMedia(snapshot, target.postId);
  }
  applyAnalysis(result, snapshot, analysis, target, bookmarkIncomplete, bookmarkStopped);
  return {result, checkBookmarkList};
}

/** Reconcile scoped post media and page-wide candidates without changing their precedence. */
function applyAnalysis(result: PageScan, snapshot: XMediaSnapshot, analysis: XMediaAnalysis,
  target: XPageTarget, bookmarkIncomplete: boolean, bookmarkStopped: boolean): void {
  if (!analysis.media.length && analysis.diagnostics.limited) throw new Error("Xの投稿情報を読み取りきれず、画像・動画を取得できませんでした。");
  if (!analysis.media.length && analysis.missingPosts.length) throw new Error("Xの表示中の画像または動画を一部取得できませんでした。投稿を表示してから解析し直してください。");
  result.xDiagnostics = {...analysis.diagnostics, ...(bookmarkIncomplete ? {bookmarkIncomplete: true} : {}), ...(bookmarkStopped ? {bookmarkStopped: true} : {})};
  if (target.postId || target.bookmarkPage) {
    if (!snapshot.posts.length) throw new Error("Xの投稿を読み取れませんでした。");
    // Scoped evidence is authoritative; decorations cannot replace absent post media.
    result.images = analysis.media.filter(item => item.kind === "image").map(item => item.url);
    result.media = mergeMediaCandidates([], analysis.media);
  } else {
    const posters = new Set(analysis.media.filter(item => item.kind === "video" && item.previewUrl)
      .map(item => xMediaUrlKey(item.previewUrl!)));
    const photos = new Map(analysis.media.filter(item => item.kind === "image").map(item => [xMediaUrlKey(item.url), item.url]));
    const confirmedPhotoUrl = (url: string): string => {
      const original = xOriginalPhotoUrl(url);
      return photos.get(xMediaUrlKey(url)) === original ? original : url;
    };
    // Replace confirmed renditions before filtering supplements, preserving original URLs.
    result.images = [...new Set(result.images.filter(url => !posters.has(xMediaUrlKey(url))).map(confirmedPhotoUrl))];
    const known = new Set(result.images.map(xMediaUrlKey));
    const media = (result.media ?? []).filter(item => item.kind === "video" || !posters.has(xMediaUrlKey(item.url)))
      .map(item => item.kind === "image" ? {...item, url: confirmedPhotoUrl(item.url)} : item);
    result.media = mergeMediaCandidates(media, analysis.media.filter(item =>
      item.kind !== "image" || !known.has(xMediaUrlKey(item.url))));
  }
  if (target.expectVideo && !result.media.some(item => item.kind === "video")) {
    throw new Error("動画は表示されていますが、保存できるMP4のURLを取得できませんでした。");
  }
}
