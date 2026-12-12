import { isMediaArchiveFormat, originalItemExtension } from "../../core/export-formats.js";
import { isStillImage } from "../../core/split-export-formats.js";
import { videoRecommendations } from "../../core/export-recommendations.js";
import { setButtonLabel } from "./button-state.js";
import { createEmptyStateView } from "./empty-state.js";
import { itemFilename } from "./export-presentation.js";
import { formatPlural, localizeErrorMessage, t } from "./localization.js";
import { setMotionText } from "./motion.js";
function exportButtonLabel(state) {
    const { selected, view } = state;
    if (view.phase === "running")
        return view.progress;
    if (view.phase === "retry-required")
        return t(state.needsConfirmation ? "exportCheckResume" : "exportRetry");
    if (!selected.length)
        return t("save");
    return t(view.phase === "saved" ? "exportFilesSaved" : "exportSelectionAction", { count: selected.length, plural: formatPlural(selected.length) });
}
function renderExtensions(element, extensions) {
    const values = [...new Set(extensions.map(value => value ?? t("exportUnknownFormat")))];
    const label = values.length > 1 ? t("exportMixedFormats") : values[0] ?? "—";
    element.textContent = `(${label})`;
    element.title = values.join(" / ");
}
function renderRecommendations(choices, recommendations, preserve = t("recommendationPreserve")) {
    const reasons = recommendations.map(({ format, reason }) => ({
        format,
        text: reason === "preserve" ? preserve : t(reason === "series" ? "recommendationSeries" : "recommendationPlayback"),
    }));
    for (const { format, input } of choices) {
        const reason = reasons.find(candidate => candidate.format === format);
        const description = reason ? t("recommendation", { reason: reason.text }) : "";
        const label = input.closest?.("label");
        if (label) {
            label.dataset["recommended"] = String(Boolean(reason));
            label.title = description;
        }
        if (description)
            input.setAttribute("aria-description", description);
        else
            input.removeAttribute("aria-description");
    }
    return reasons.map(reason => reason.text);
}
/** Displays snapshots; changing export work and notifying the page belong to application events. */
export function createAppView(elements, positionOf) {
    const { sourceDrop, sourceUrl, scanButton, resetButton, exportButton, exportFormatInputs, includeSourcePage, sourcePageOption, exportMediaHint, statusElement, failuresElement, failedImagesElement, scanOverlay, exportOverlay, emptyElement, emptyLogoElement, emptyMessageElement, allSelectionCheckbox, resetOrderButton, } = elements;
    const updateEmptyState = createEmptyStateView({ container: emptyElement, logo: emptyLogoElement, message: emptyMessageElement });
    function renderProgress(snapshot) {
        const { selected, view } = snapshot.export;
        const checking = view.phase === "running" && snapshot.export.needsConfirmation;
        const status = checking ? { ...snapshot.status, message: t("exportChecking") } : snapshot.status;
        const success = status.state === "success";
        setMotionText(statusElement, success ? "" : status.state === "busy" ? status.progress : status.message);
        statusElement.setAttribute("aria-label", status.state === "busy" ? status.message : "");
        statusElement.dataset["state"] = status.state;
        statusElement.dataset["scanProgress"] = String(snapshot.busy && view.phase !== "running" && status.state === "busy" && Boolean(status.progress));
        statusElement.title = success ? "" : status.message;
        const running = view.phase === "running";
        exportButton.dataset["saving"] = String(running);
        exportButton.dataset["saved"] = String(view.phase === "saved");
        const label = exportButtonLabel(snapshot.export);
        const confirm = view.phase === "retry-required" && snapshot.export.needsConfirmation;
        const action = confirm ? `${label} ${t("exportCheckResumeHint")}` : label;
        if (confirm)
            exportButton.setAttribute("aria-label", action);
        else if (running && (checking || status.state === "busy")) {
            exportButton.setAttribute("aria-label", `${status.message} ${t("exportCancelHint")}`);
        }
        else if (!running)
            exportButton.removeAttribute("aria-label");
        setButtonLabel(exportButton, label);
        exportButton.title = running ? `${view.progress} — ${t("exportCancelHint")}` : action;
        exportButton.disabled = (snapshot.busy && !running) || !selected.length;
    }
    function renderFailures({ format, view }) {
        const pending = view.pending;
        failuresElement.hidden = !pending?.failed.size;
        failedImagesElement.replaceChildren(...(pending?.selected.filter(item => pending.failed.has(item)) ?? []).map(item => {
            const row = document.createElement("li");
            const fallback = format === "pdf" ? "errorPdfFetch" : isMediaArchiveFormat(format) ? "errorFileSave" : "errorImageConvert";
            row.textContent = t("failedRow", {
                index: positionOf(item) + 1,
                filename: itemFilename(item),
                reason: localizeErrorMessage(pending.failed.get(item) ?? t(fallback), fallback, true),
            });
            row.title = item.url;
            return row;
        }));
    }
    function render(snapshot) {
        const { busy, items, selectedCount, scanState, scanRunning } = snapshot;
        const { format, selected, includeSourcePage: sourceIncluded, view } = snapshot.export;
        const selectedItems = selected;
        const images = selectedItems.filter(item => item.kind !== "video"), videos = selectedItems.filter(item => item.kind === "video");
        const outputFormat = snapshot.export.resolvedImageFormat;
        const recommendedFormat = format === "recommend" ? outputFormat : snapshot.export.recommendedImageFormat;
        const hasYoutube = videos.some(item => item.youtube);
        const videoPreservation = hasYoutube
            ? t(videos.every(item => item.youtube) ? "recommendationYoutube" : "recommendationMixedVideo")
            : t("recommendationPreserve");
        const reasons = [...new Set([
                ...renderRecommendations(exportFormatInputs, snapshot.export.recommendations, hasYoutube ? t("recommendationImages") : t("recommendationPreserve")),
                ...renderRecommendations(elements.videoExportFormatInputs, videoRecommendations(selectedItems), videoPreservation),
            ])];
        renderExtensions(elements.exportOriginalExtension, images.map(originalItemExtension));
        renderExtensions(elements.videoOriginalExtension, videos.map(originalItemExtension));
        renderExtensions(elements.exportRecommendExtension, images.map(item => recommendedFormat === "original"
            ? originalItemExtension(item) : isStillImage(item) ? "PDF" : "GIF"));
        elements.imageFormatGroup.hidden = items.length > 0 && !items.some(item => item.kind !== "video");
        elements.videoFormatGroup.hidden = !items.some(item => item.kind === "video");
        exportMediaHint.textContent = [
            reasons.length ? `★ ${t("recommendation", { reason: reasons.join(" / ") })}` : "",
            outputFormat !== "original" && images.length ? t("movingImagesGif") : "",
            snapshot.export.videoFormat !== "original" && videos.length ? t(snapshot.export.videoFormat === "mp3" ? "audioConversionHint" : "videoConversionHint") : "",
        ].filter(Boolean).join(" ");
        exportMediaHint.hidden = !exportMediaHint.textContent;
        exportMediaHint.title = exportMediaHint.textContent;
        scanButton.disabled = busy && !scanRunning;
        sourceDrop.disabled = busy;
        sourceUrl.disabled = busy;
        resetButton.disabled = busy;
        includeSourcePage.disabled = busy;
        includeSourcePage.checked = sourceIncluded;
        for (const choice of exportFormatInputs) {
            const hidden = false;
            const label = choice.input.closest?.("label");
            if (label)
                label.hidden = hidden;
            choice.input.disabled = busy || hidden;
            choice.input.checked = choice.format === format;
        }
        for (const choice of elements.videoExportFormatInputs) {
            choice.input.disabled = busy;
            choice.input.checked = choice.format === snapshot.export.videoFormat;
        }
        sourcePageOption.hidden = outputFormat !== "pdf" || (items.length > 0 && !selected.some(isStillImage));
        scanButton.dataset["scanning"] = String(scanRunning);
        setButtonLabel(scanButton, t(scanRunning ? "scanStop" : "scan"));
        if (scanRunning)
            scanButton.setAttribute("aria-label", t("scanStop"));
        else
            scanButton.removeAttribute("aria-label");
        renderProgress(snapshot);
        renderFailures(snapshot.export);
        scanOverlay.hidden = scanState !== "scanning";
        exportOverlay.hidden = view.phase !== "running";
        emptyElement.hidden = items.length > 0;
        const emptyMessage = scanState === "empty" ? t("scanEmpty") : scanState === "error" ? t("scanErrorEmpty") : "";
        updateEmptyState(scanState, emptyMessage, scanState === "scanning" ? t("scanBusy") : emptyMessage);
        allSelectionCheckbox.checked = items.length > 0 && selectedCount === items.length;
        allSelectionCheckbox.indeterminate = selectedCount > 0 && selectedCount < items.length;
        allSelectionCheckbox.disabled = busy || items.length === 0;
        allSelectionCheckbox.title = t(allSelectionCheckbox.checked ? "clearAllTitle" : "selectAllTitle");
        allSelectionCheckbox.setAttribute("aria-label", t(allSelectionCheckbox.checked ? "clearAll" : "selectAll"));
        resetOrderButton.disabled = busy || snapshot.initialOrderAndSelection;
    }
    return { render, renderProgress };
}
