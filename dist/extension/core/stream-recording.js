/** The declared MP4 response contract, shared by HEAD and bounded GET. */
export function isStreamMp4Content(contentType, disposition) {
    const type = contentType?.split(";")[0]?.trim().toLowerCase();
    if (type === "video/mp4")
        return true;
    if (type !== "application/octet-stream" || !disposition)
        return false;
    // A quoted value may itself contain spaces, semicolons and escaped quotes.
    // Consume whole parameters so an unrelated field cannot supply an extension.
    const parts = /(?:^|;)\s*([^;=\s]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^";]*))\s*(?=;|$)/gy;
    const names = new Map();
    let at = disposition.indexOf(";");
    if (/^\s*filename\*?\s*=/i.test(disposition))
        at = 0;
    if (at < 0)
        return false;
    while (at < disposition.length) {
        parts.lastIndex = at;
        const part = parts.exec(disposition);
        if (!part)
            return false;
        at = parts.lastIndex;
        const key = part[1].toLowerCase();
        if (key !== "filename" && key !== "filename*")
            continue;
        if (names.has(key))
            return false;
        let name = part[2]?.replace(/\\(.)/g, "$1") ?? part[3].trim();
        if (key === "filename*") {
            try {
                name = decodeURIComponent(name.replace(/^[^']*'[^']*'/, ""));
            }
            catch {
                return false;
            }
        }
        names.set(key, name);
    }
    return /\.mp4$/i.test(names.get("filename*") ?? names.get("filename") ?? "");
}
function recordingPage(value) {
    try {
        const page = new URL(value);
        if (page.protocol !== "https:" || page.username || page.password || page.port
            || !/^[a-z0-9-]+\.sharepoint\.com$/i.test(page.hostname))
            return null;
        const layout = /^(.*)\/_layouts\/(?:15\/)?(?:stream|onedrive|doc|embed)\.aspx$/i.exec(page.pathname);
        if (layout)
            return { page, prefix: layout[1] };
        const library = /^(.*)\/([^/]+)\/Forms\/AllItems\.aspx$/i.exec(page.pathname);
        return library ? { page, prefix: library[1], library: `${library[1]}/${library[2]}` } : null;
    }
    catch {
        return null;
    }
}
export function isStreamRecordingPage(value) {
    const location = recordingPage(value);
    // Ordinary library/folder views must retain their general page scan.
    return location !== null && (location.library === undefined || streamDownloadUrl(value) !== null);
}
function recordingParameters(page) {
    const params = new Map();
    for (const [name, entry] of page.searchParams) {
        const key = name.toLowerCase();
        if (params.has(key))
            return null;
        params.set(key, entry);
    }
    return params;
}
export function hasSelectedMp4(page) {
    const params = recordingParameters(page);
    return !!params && /\.mp4(?:$|[?#])/i.test(params.get("id") ?? params.get("file") ?? "");
}
/** Resolve the file selected by the player, never a playback manifest or guessed segment URL. */
export function streamDownloadUrl(value) {
    const location = recordingPage(value);
    if (!location)
        return null;
    const { page, prefix, library } = location;
    const params = recordingParameters(page);
    if (!params)
        return null;
    const download = new URL(`${prefix}/_layouts/15/download.aspx`, page.origin);
    if (download.origin !== page.origin)
        return null;
    const path = params.get("id");
    if (path) {
        // id is an already-decoded server-relative file path, not an arbitrary URL.
        if (!path.startsWith("/") || path.startsWith("//") || /[\\\u0000-\u001f]/.test(path))
            return null;
        const file = new URL(page.origin);
        file.pathname = path.split("/").map(part => encodeURIComponent(part)).join("/");
        let scope;
        try {
            // Match the spelling used for the decoded id, without turning an encoded
            // slash into a path separator or decoding the selected filename twice.
            scope = (library ?? prefix).split("/").map(part => encodeURIComponent(decodeURIComponent(part))).join("/");
        }
        catch {
            return null;
        }
        if (file.origin !== page.origin || !file.pathname.startsWith(scope + "/") || !/\.mp4$/i.test(file.pathname))
            return null;
        download.searchParams.set("SourceUrl", file.href);
    }
    else {
        // An AllItems view needs an explicitly selected file in that same library.
        if (library !== undefined)
            return null;
        const guid = (params.get("sourcedoc") ?? params.get("uniqueid") ?? "").replace(/^\{(.*)\}$/, "$1");
        if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(guid))
            return null;
        download.searchParams.set("UniqueId", guid);
    }
    return download.href;
}
export function streamRecordingFilename(recording) {
    const download = streamDownloadUrl(recording.pageUrl);
    const source = download ? new URL(download).searchParams.get("SourceUrl") : null;
    // URLSearchParams already decoded file; only pathname components need decoding.
    if (!source)
        return recordingParameters(new URL(recording.pageUrl))?.get("file") || "recording.mp4";
    const name = new URL(source).pathname.split("/").pop();
    try {
        return name ? decodeURIComponent(name) : "recording.mp4";
    }
    catch {
        return name ?? "recording.mp4";
    }
}
export function isStreamRecording(value, downloadUrl) {
    if (!value || typeof value !== "object")
        return false;
    const item = value;
    return typeof item["pageUrl"] === "string" && streamDownloadUrl(item["pageUrl"]) === downloadUrl
        && (item["bytes"] === undefined || (typeof item["bytes"] === "number" && Number.isSafeInteger(item["bytes"]) && item["bytes"] > 0));
}
