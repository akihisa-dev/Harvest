import {queryPageTabs} from "../browser/page-read-session.js";
import {isXBookmarkUrl} from "../../core/x-page-url.js";
import type { XScanDiagnostics } from "../../core/x-media.js";
import type { ImageCollection } from "../../core/image-collection.js";
import { defaultDisplayedImageGroup } from "../../core/images.js";
import { collectPageMedia } from "../../core/page-media.js";
import { localizeErrorMessage, t } from "./localization.js";
import { scanTab, scanUrl } from "../browser/page-access.js";

export type ScanState = "initial" | "scanning" | "results" | "empty" | "error";

export interface ScanSessionControllerOptions {
  readonly collection: ImageCollection;
  readonly getEnteredUrl: () => string;
  readonly getCollectionSession: () => string | null;
  readonly clearAnalyzedUrl: () => void;
  readonly markAnalyzedUrl: (url: string, session: string | null) => void;
  readonly isBusy: () => boolean;
  readonly isDisposed: () => boolean;
  readonly onHideSourceInput: () => void;
  readonly onShowSourceInput: () => void;
  readonly onBusyChange: (busy: boolean) => void;
  readonly onStatus: (message: string, state: "info" | "busy" | "success" | "error") => void;
  readonly onResults: (pageTitle: string, initialGroup: string | null, sourcePage: string) => void;
}

export interface ScanSessionController {
  readonly diagnostics: {scan?: XScanDiagnostics; normalized: number; rejected: number} | null;
  readonly state: ScanState;
  readonly isRunning: boolean;
  start(collectionLink?: string): Promise<void>;
  stop(): void;
  abort(): void;
  reset(): void;
}

function isWebUrl(url: string | undefined): url is string {
  return url !== undefined && /^https?:\/\//i.test(url);
}


/** Owns one scan from URL validation through atomic publication and cancellation. */
export function createScanSessionController(options: ScanSessionControllerOptions): ScanSessionController {
  let state: ScanState = "initial";
  let diagnostics: ScanSessionController["diagnostics"] = null;
  let stopRequested = false;
  let activeController: AbortController | null = null;
  let bookmarkScan: boolean | null = null;

  async function start(collectionLink?: string): Promise<void> {
    if (activeController || options.isBusy() || options.isDisposed()) return;
    const session = options.getCollectionSession();
    const enteredUrl = options.getEnteredUrl();
    let targetUrl = "";
    if (enteredUrl) {
      try {
        const parsed = new URL(enteredUrl);
        if (!isWebUrl(parsed.href)) throw new Error();
        targetUrl = parsed.href;
      } catch {
        options.onStatus(t("errorInvalidUrl"), "error");
        options.onShowSourceInput();
        return;
      }
    }
    options.clearAnalyzedUrl();
    options.onHideSourceInput();
    const controller = new AbortController();
    activeController = controller;
    stopRequested = false;
    bookmarkScan = targetUrl ? isXBookmarkUrl(targetUrl, true) : null;
    state = "scanning";
    diagnostics = null;
    options.onBusyChange(true);
    options.onStatus(t("scanBusy"), "busy");
    try {
      const scanOptions = {shouldStop: () => stopRequested, onProgress: (posts: number) => {
        if (!options.isDisposed() && !controller.signal.aborted) options.onStatus(t("scanBookmarksBusy", {count: posts}), "busy");
      }};
      let result;
      if (targetUrl) {
        result = await scanUrl(targetUrl, controller.signal, scanOptions);
      } else {
        const [activeTab] = await queryPageTabs({active: true, currentWindow: true}, controller.signal);
        if (options.isDisposed() || controller.signal.aborted || activeController !== controller) return;
        if (activeTab?.id === undefined || !isWebUrl(activeTab.url)) throw new Error(t("errorNoActivePage"));
        bookmarkScan = isXBookmarkUrl(activeTab.url, true);
        if (stopRequested && !bookmarkScan) {
          controller.abort();
          throw new Error(t("errorScanCancelled"));
        }
        result = await scanTab(activeTab.id, controller.signal, activeTab.url, scanOptions);
      }
      if (options.isDisposed() || controller.signal.aborted || activeController !== controller) return;
      const {urls, media, rejected, initial} = collectPageMedia(result, result.frames);
      diagnostics = {...(result.xDiagnostics ? {scan: result.xDiagnostics} : {}), normalized: urls.length, rejected};
      if (result.xDiagnostics && rejected && !urls.length) throw new Error(t("errorXIncomplete"));
      options.collection.replace(urls, result.url, media, result.frames?.length ? initial : undefined);
      if (collectionLink && options.collection.items.length) options.markAnalyzedUrl(collectionLink, session);
      state = options.collection.items.length ? "results" : "empty";
      const initialGroup = result.frames?.length
        ? Object.entries(options.collection.groups).find(([, group]) => group.items.includes(initial.selectedUrls[0] ?? ""))?.[0] ?? null
        : defaultDisplayedImageGroup(options.collection.groups);
      options.onResults(result.title || t("imageFallback"), result.xDiagnostics ? null : initialGroup, result.url);
      const partial = result.xDiagnostics && (result.xDiagnostics.limited || result.xDiagnostics.unresolved || rejected);
      options.onStatus(result.xDiagnostics?.bookmarkStopped ? t("scanBookmarksStopped") : result.xDiagnostics?.bookmarkIncomplete ? t("scanBookmarksIncomplete") : result.xDiagnostics?.bookmarkCaptureMissing ? t("scanXBookmarksReload") : partial ? t("scanXPartial") : options.collection.items.length ? "" : t("scanEmpty"), "info");
    } catch (error) {
      if (options.isDisposed() || activeController !== controller || controller.signal.aborted) return;
      state = options.collection.items.length ? "results" : "error";
      const reason = error instanceof Error
        ? localizeErrorMessage(error.message, "errorPageRead", true)
        : t("errorPageRead");
      options.onStatus(reason + (options.collection.items.length ? t("previousResults") : ""), "error");
    } finally {
      if (activeController === controller) {
        // A stop can coincide with successful completion of the last browser operation.
        if (!options.isDisposed() && state === "scanning" && controller.signal.aborted && stopRequested) {
          state = options.collection.items.length ? "results" : "initial";
          options.onStatus(t("errorScanCancelled") + (options.collection.items.length ? t("previousResults") : ""), "info");
        }
        activeController = null;
        bookmarkScan = null;
        if (!options.isDisposed()) options.onBusyChange(false);
      }
    }
  }

  return {
    get diagnostics() { return diagnostics; },
    get state() { return state; },
    get isRunning() { return activeController !== null; },
    start,
    stop() {
      stopRequested = true;
      if (!bookmarkScan) activeController?.abort();
    },
    abort() { activeController?.abort(); },
    reset() {
      activeController?.abort();
      state = "initial";
      diagnostics = null;
    },
  };
}
