import {streamDownloadUrl, type StreamRecording} from "../../core/stream-recording.js";
import {inspectStreamRecording, streamAccessError} from "./stream-recording.js";

type VerifyDownload = (id: number) => Promise<void>;

/** Kept only by the matching export attempt. A retry checks this ID before saving anything. */
export class UnconfirmedDownload extends Error {
  constructor(readonly id: number, private readonly verify?: VerifyDownload) {
    super("保存の終了を確認できませんでした。");
  }

  check(signal: AbortSignal): Promise<void> {
    return downloadManagedUrl(this.id, "", signal, this.verify);
  }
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
  onProgress?: (fraction: number) => void, onAvailability?: (available: boolean) => void): Promise<void> {
  const current = await inspectStreamRecording(recording.pageUrl, signal);
  const url = streamDownloadUrl(current.pageUrl)!;
  await downloadManagedUrl(url, filename, signal, async id => {
    // A single failed lookup must not invalidate a completed transfer.
    const [item] = await chrome.downloads.search({id}).catch(() => chrome.downloads.search({id}));
    // An expired login can return a successful HTML download. Never call that a saved recording.
    if (!item || !["video/mp4", "application/octet-stream"].includes(item.mime?.toLowerCase() ?? "")
      || !(item.fileSize && item.fileSize > 0) || (current.bytes !== undefined && current.bytes !== item.fileSize)) throw new Error(streamAccessError);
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
  const update = (state?: string, error?: string) => {
    if (finished) return;
    if (state === "complete") { finished = true; stopPolling(); resolve(); }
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
      if (item) update(item.state, item.error);
      return;
    }
    if (unavailable !== !item) {
      unavailable = !item;
      onAvailability?.(!unavailable);
    }
    if (!item) return;
    update(item.state, item.error);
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
    await verify?.(id);
  } finally {
    stopPolling();
    clearTimeout(confirmationTimer);
    signal.removeEventListener("abort", abort);
    chrome.downloads.onChanged.removeListener(listener);
  }
}
