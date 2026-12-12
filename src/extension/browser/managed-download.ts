import {waitForPreparation} from "../../core/preparation-workers.js";
import {streamDownloadUrl, type StreamRecording} from "../../core/stream-recording.js";
import {inspectStreamRecording, streamAccessError} from "./stream-recording.js";

type DownloadItem = Awaited<ReturnType<typeof chrome.downloads.search>>[number];
type VerifyDownload = (item: DownloadItem) => boolean;

/** Kept only by the matching export attempt. A retry checks this ID before saving anything. */
export class UnconfirmedDownload extends Error {
  constructor(readonly id: number, private readonly verify?: VerifyDownload, private readonly completed = false) {
    super("保存の終了を確認できませんでした。");
  }

  check(signal: AbortSignal): Promise<void> {
    if (this.completed && this.verify) return verifyCompleted(this.id, this.verify, signal);
    return downloadManagedUrl(this.id, "", signal, this.verify);
  }
}

async function verifyCompleted(id: number, verify: VerifyDownload, signal: AbortSignal, item?: DownloadItem): Promise<void> {
  if (item && item.id === id && verify(item)) return;
  // A completion event carries no file details. Keep the old ID even when the
  // lookup fails, is empty, or stops responding. Do not cancel a finished file.
  const timeout = AbortSignal.timeout(5_000);
  const deadline = signal.aborted ? timeout : AbortSignal.any([signal, timeout]);
  for (let attempt = 0; attempt < 2 && !deadline.aborted; attempt++) {
    const [result] = await waitForPreparation(chrome.downloads.search({id}), deadline).catch(() => []);
    if (!deadline.aborted && result?.id === id && result.state === "complete" && verify(result)) return;
  }
  throw new UnconfirmedDownload(id, verify, true);
}

async function requestCancellation(id: number): Promise<void> {
  try { await chrome.downloads.cancel(id); }
  catch { /* Only the terminal state confirms the outcome, even when cancel fails. */ }
}

export async function downloadManagedBlob(blob: Blob, filename: string, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  const url = URL.createObjectURL(blob);
  try { await downloadManagedUrl(url, filename, signal); }
  finally { URL.revokeObjectURL(url); }
}

/** Chrome streams the authorized original to disk; no Blob or file-size/time ceiling. */
export async function downloadManagedRecording(recording: StreamRecording, filename: string, signal: AbortSignal,
  onProgress?: (fraction: number) => void, onAvailability?: (available: boolean) => void, onReady?: () => void): Promise<void> {
  const current = await inspectStreamRecording(recording.pageUrl, signal);
  const url = streamDownloadUrl(current.pageUrl)!;
  signal.throwIfAborted();
  onReady?.();
  await downloadManagedUrl(url, filename, signal, item => {
    // An expired login can return a successful HTML download. Never call that a saved recording.
    if (item.mime && !["video/mp4", "application/octet-stream"].includes(item.mime.toLowerCase())) throw new Error(streamAccessError);
    const size = item.fileSize;
    if (size === undefined || size === -1) return false;
    if (!Number.isSafeInteger(size) || size <= 0 || (current.bytes !== undefined && current.bytes !== size)) {
      throw new Error(streamAccessError);
    }
    return Boolean(item.mime);
  }, onProgress, current.bytes, onAvailability);
}

/** Tracks only the ID returned by this save; never queries the user's download history. */
async function downloadManagedUrl(url: string | number, filename: string, signal: AbortSignal, verify?: VerifyDownload, onProgress?: (fraction: number) => void, expectedBytes?: number,
  onAvailability?: (available: boolean) => void): Promise<void> {
  signal.throwIfAborted();
  let id: number | undefined;
  let finished = false;
  let confirmationTimer: ReturnType<typeof setTimeout> | undefined;
  const limitCheck = (ownId: number): void => {
    // Bound only cancellation confirmation / an explicit recheck, never the transfer.
    confirmationTimer ??= setTimeout(() => fail(new UnconfirmedDownload(ownId, verify)), 5_000);
  };
  let progressTimer: ReturnType<typeof setTimeout> | undefined;
  const stopPolling = (): void => { clearTimeout(progressTimer); progressTimer = undefined; };
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const completion = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  // Observe rejection while download() / search() are still pending.
  void completion.catch(() => {});
  const fail = (error: Error) => { if (!finished) { finished = true; stopPolling(); reject(error); } };
  let completedItem: DownloadItem | undefined;
  const update = (state?: string, error?: string, item?: DownloadItem) => {
    if (finished) return;
    if (state === "complete") { completedItem = item; finished = true; stopPolling(); resolve(); }
    else if (state === "interrupted") fail(new Error(error ?? "Download interrupted"));
  };
  const listener: Parameters<typeof chrome.downloads.onChanged.addListener>[0] = delta => {
    if (id !== undefined && delta.id === id) update(delta.state?.current, delta.error?.current);
  };
  let unavailable = false;
  const inspect = async (cancelling: boolean): Promise<void> => {
    if (id === undefined || finished || signal.aborted !== cancelling) return;
    const [item] = await chrome.downloads.search({id}).catch(() => []);
    // A failed status read says nothing about the transfer. Keep ownership and
    // the event listener while retrying the same ID, never the download itself.
    if (finished || signal.aborted !== cancelling) return;
    if (cancelling || typeof url === "number") {
      if (item) update(item.state, item.error, item);
      return;
    }
    if (unavailable !== !item) {
      unavailable = !item;
      onAvailability?.(!unavailable);
    }
    if (!item) return;
    update(item.state, item.error, item);
    const total = item.totalBytes !== undefined && Number.isFinite(item.totalBytes) && item.totalBytes > 0 ? item.totalBytes : expectedBytes;
    if (!finished && total !== undefined && total > 0 && item.bytesReceived !== undefined && Number.isFinite(item.bytesReceived) && item.bytesReceived >= 0) {
      onProgress?.(Math.min(1, item.bytesReceived / total));
    }
  };
  const poll = (cancelling = false): void => {
    progressTimer = undefined;
    void inspect(cancelling).then(() => {
      if (finished || signal.aborted !== cancelling) return;
      if (cancelling || typeof url === "number" || onProgress || unavailable) {
        progressTimer = setTimeout(() => poll(cancelling), 250);
      }
    }).catch(error => {
      if (!finished && !signal.aborted) fail(error instanceof Error ? error : new Error("Download unavailable"));
    });
  };
  const abort = (): void => {
    stopPolling();
    if (finished || id === undefined) return;
    // A rejected or silent cancel is not an interruption. A notification may
    // settle the transfer even before the cancellation promise resolves.
    void requestCancellation(id);
    if (!finished) {
      limitCheck(id);
      poll(true);
    }
  };
  try {
    chrome.downloads.onChanged.addListener(listener);
    signal.addEventListener("abort", abort, {once: true});
    if (typeof url === "number") {
      id = url;
      limitCheck(id);
    } else {
      id = await chrome.downloads.download({url, filename, conflictAction: "uniquify"});
    }
    // Cancellation can precede the download ID (e.g. while Chrome awaits a choice).
    if (signal.aborted) {
      abort();
    } else {
      // An event can precede download() resolving. Query just our ID to close that race.
      // A terminal event may arrive while this first query is still pending.
      poll();
    }
    await completion;
    if (verify) await verifyCompleted(id, verify, signal, completedItem);
  } finally {
    stopPolling();
    clearTimeout(confirmationTimer);
    signal.removeEventListener("abort", abort);
    chrome.downloads.onChanged.removeListener(listener);
  }
}
