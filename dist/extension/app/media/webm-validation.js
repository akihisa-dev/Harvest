import { hasCompleteWebm } from "../../core/webm-structure.js";
import { checkCancelled, ImageDataError } from "../contracts/image-data-contract.js";
/** Transfer the existing byte buffer; terminate synchronous parsing on cancellation. */
export async function validateWebm(bytes, signal) {
    checkCancelled(signal);
    if (typeof Worker === "undefined")
        return hasCompleteWebm(bytes);
    return new Promise((resolve, reject) => {
        let worker;
        const failure = () => new ImageDataError("validation", "動画の検査に失敗しました。");
        try {
            worker = new Worker(new URL("../workers/webm-validation-worker.js", import.meta.url), { type: "module" });
        }
        catch {
            reject(failure());
            return;
        }
        let finished = false;
        const finish = (error, valid = false) => {
            if (finished)
                return;
            finished = true;
            clearTimeout(timer);
            signal?.removeEventListener("abort", abort);
            worker.terminate();
            if (error)
                reject(error);
            else
                resolve(valid);
        };
        const abort = () => finish(new DOMException("動画の検査を中止しました。", "AbortError"));
        const timer = setTimeout(() => finish(new ImageDataError("timeout", "動画の検査がタイムアウトしました。")), 20000);
        worker.onmessage = (event) => {
            if (typeof event.data !== "boolean")
                finish(new ImageDataError("validation", "動画の検査結果が不正です。"));
            else
                finish(undefined, event.data);
        };
        worker.onerror = worker.onmessageerror = () => finish(failure());
        signal?.addEventListener("abort", abort, { once: true });
        if (signal?.aborted) {
            abort();
            return;
        }
        try {
            worker.postMessage(bytes.buffer, [bytes.buffer]);
        }
        catch {
            finish(failure());
        }
    });
}
