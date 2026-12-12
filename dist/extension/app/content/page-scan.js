/**
 * Collect image candidates from the current page.
 *
 * This function is passed directly to chrome.scripting.executeScript.  Keep
 * every helper inside the function so Chrome can serialize and run it without
 * resolving an import or a module-level variable in the extension context.
 */
export async function scanDocument(targetPostId, framesOnly = false, xScope) {
    // An all-frame pass supplements a separately retained top-level result.
    if (framesOnly && window === window.top)
        return { url: location.href, title: document.title, images: [] };
    // YouTube has a dedicated reader. Walking its live DOM/shadow trees here can
    // occupy the renderer before that reader even starts.
    if (!framesOnly) {
        const url = new URL(location.href);
        const id = /^(?:www\.|m\.)?youtube\.com$/.test(url.hostname)
            ? url.pathname === "/watch" ? url.searchParams.get("v") : /^\/(?:shorts|embed)\/([^/]+)\/?$/.exec(url.pathname)?.[1] : undefined;
        if (id && /^[\w-]{11}$/.test(id))
            return { url: location.href, title: document.title, images: [] };
    }
    const framePath = [];
    if (framesOnly) {
        let current = window;
        while (current !== current.top) {
            const parent = current.parent;
            let index = 0;
            while (index < parent.length && parent[index] !== current)
                index++;
            if (index === parent.length)
                throw new Error("Frame detached");
            framePath.unshift(index);
            current = parent;
        }
    }
    const sourceUrl = location.href;
    const sourceDocument = document;
    const sourceRoot = document.documentElement;
    const deadline = performance.now() + 20_000;
    const checkDeadline = () => {
        if (performance.now() >= deadline)
            throw new Error("Page scan exceeded its 20 second deadline");
        if (document !== sourceDocument || document.documentElement !== sourceRoot
            || location.href.split("#")[0] !== sourceUrl.split("#")[0]) {
            throw new Error("解析中にページが移動しました。もう一度解析してください。");
        }
    };
    // These DOM helpers stay inside the injected function: Chrome copies only its body.
    const quoteSelector = '[data-testid="quoteTweet"], [data-testid="quotedTweet"], [role="link"]:not(a):has(a[href*="/status/"])';
    const ownPostId = (root) => {
        const links = [...root.querySelectorAll('a[href*="/status/"]')].filter(link => {
            checkDeadline();
            if (link.parentElement?.closest(quoteSelector))
                return false;
            const article = link.closest("article");
            return root.tagName.toLowerCase() === "article" ? article === root
                : !article && link.closest('dialog, [role="dialog"]') === root;
        });
        const permalink = links.find(link => link.querySelector("time"))
            ?? (root.tagName.toLowerCase() === "article" ? undefined : links[0]);
        if (!permalink)
            return undefined;
        try {
            const url = new URL(permalink.href, location.href);
            return /^(?:www\.)?(?:x\.com|twitter\.com)$/i.test(url.hostname)
                ? /\/status\/(\d+)(?:\/|$)/i.exec(url.pathname)?.[1] : undefined;
        }
        catch {
            return undefined;
        }
    };
    const inTargetPost = (element) => {
        if (!targetPostId)
            return true;
        if (!document.documentElement.contains(element))
            return false;
        if (element.closest(quoteSelector))
            return false;
        const article = element.closest("article");
        if (article)
            return ownPostId(article) === targetPostId;
        const dialog = element.closest('dialog, [role="dialog"]');
        return Boolean(dialog && ownPostId(dialog) === targetPostId);
    };
    if (targetPostId && ![...document.querySelectorAll('article[data-testid="tweet"], dialog, [role="dialog"]')].some(inTargetPost)) {
        throw new Error("Xの投稿を読み取れませんでした。");
    }
    // Only scoped X scans replace all generic candidates. Check the live document,
    // retaining the requested post scope across URL redirects and the checks above.
    if (!framesOnly && xScope && /^https?:\/\/(?:www\.)?(?:x\.com|twitter\.com)\//i.test(sourceUrl)) {
        const path = new URL(sourceUrl).pathname;
        if (/^\/i\/(?:history|bookmarks)(?:\/|$)/i.test(path) || xScope === "post"
            || (xScope === "auto" && /\/status\/\d+(?:\/|$)/i.test(path))) {
            checkDeadline();
            return { url: sourceUrl, title: document.title, images: [] };
        }
    }
    // One record owns a URL's evidence. The element index points to those same
    // evidence objects so replacement and removal update both output views together.
    const registry = (() => {
        const records = new Map();
        const elements = new Map();
        let nextImageOrder = 0;
        let nextMediaOrder = 0;
        const evidenceFor = (url, source) => {
            let record = records.get(url);
            if (!record) {
                record = { url, sources: new Map() };
                records.set(url, record);
            }
            let sourceEvidence = source ? elements.get(source) : undefined;
            if (source && !sourceEvidence) {
                sourceEvidence = new Map();
                elements.set(source, sourceEvidence);
            }
            let evidence = source ? sourceEvidence.get(url) : record.sources.get(undefined);
            if (!evidence) {
                evidence = { media: false };
                sourceEvidence?.set(url, evidence);
                record.sources.set(source, evidence);
            }
            return { record, evidence };
        };
        const prune = (record, previous, current) => {
            // Search only for evidence this source lost. Re-reading a shared URL
            // without changing its roles must not scan all its other sources again.
            let hasImage = !previous.image || Boolean(current?.image) || record.imageOrder === undefined;
            let hasMedia = !previous.media || Boolean(current?.media) || record.media === undefined;
            if (hasImage && hasMedia)
                return;
            for (const evidence of record.sources.values()) {
                checkDeadline();
                hasImage ||= Boolean(evidence.image);
                hasMedia ||= evidence.media;
                if (hasImage && hasMedia)
                    return;
            }
            if (!hasImage)
                delete record.imageOrder;
            if (!hasMedia)
                delete record.media;
            if (record.imageOrder === undefined && !record.media)
                records.delete(record.url);
        };
        const removeElement = (element) => {
            for (const [url, evidence] of elements.get(element) ?? []) {
                checkDeadline();
                const record = records.get(url);
                if (!record)
                    continue;
                record.sources.delete(element);
                prune(record, evidence);
            }
            elements.delete(element);
        };
        return {
            recordImage(url, position, source) {
                const { record, evidence } = evidenceFor(url, source);
                record.imageOrder ??= nextImageOrder++;
                evidence.image = { position };
            },
            recordMedia(url, kind, source) {
                const { record, evidence } = evidenceFor(url, source);
                if (!record.media)
                    record.media = { kind, order: nextMediaOrder++ };
                // Preserve the strongest observed kind until the last media source goes away.
                else if (kind === "gif" || (record.media.kind === "image" && kind === "video"))
                    record.media.kind = kind;
                evidence.media = true;
            },
            beginElement(element) {
                const previous = elements.get(element);
                const current = new Map();
                elements.set(element, current);
                return () => {
                    for (const [url, evidence] of previous ?? []) {
                        checkDeadline();
                        const record = records.get(url);
                        if (!record)
                            continue;
                        if (!current.has(url))
                            record.sources.delete(element);
                        prune(record, evidence, current.get(url));
                    }
                    if (current.size === 0)
                        elements.delete(element);
                };
            },
            removeElement,
            retainElements(keep) {
                for (const element of elements.keys()) {
                    checkDeadline();
                    if (!keep(element))
                        removeElement(element);
                }
            },
            images() {
                const images = [];
                for (const record of records.values()) {
                    checkDeadline();
                    if (record.imageOrder === undefined)
                        continue;
                    const positions = [];
                    for (const evidence of record.sources.values()) {
                        checkDeadline();
                        if (evidence.image?.position)
                            positions.push(evidence.image.position);
                    }
                    images.push({ url: record.url, detectionOrder: record.imageOrder, positions });
                }
                return images;
            },
            media() {
                const media = [];
                for (const record of records.values()) {
                    checkDeadline();
                    if (!record.media)
                        continue;
                    const positions = [];
                    for (const [source, evidence] of record.sources) {
                        checkDeadline();
                        if (!evidence.media)
                            continue;
                        if (evidence.image?.position)
                            positions.push(evidence.image.position);
                        else if (source?.tagName.toLowerCase() === "video")
                            positions.push(source);
                        else if (source?.tagName.toLowerCase() === "source" && source.parentElement?.tagName.toLowerCase() === "video")
                            positions.push(source.parentElement);
                    }
                    media.push({ url: record.url, kind: record.media.kind, detectionOrder: record.media.order, positions });
                }
                return media;
            },
        };
    })();
    // URL extraction from attributes, text, embedded JSON, srcset, and CSS.
    const imageAttributes = [
        "data-original",
        "data-full",
        "data-high-res",
        "data-lib-src",
        "data-lazyload",
        "data-src",
        "data-lazy-src",
        "data-image",
        "data-url",
        "src",
    ];
    const relativeImageAttributes = imageAttributes.filter(attribute => attribute !== "data-url" && attribute !== "src");
    const imageSrcsetAttributes = ["data-srcset", "srcset"];
    const imageUrlPattern = /https?:\/\/[^\s"'\\<>]+/gi;
    const mediaUrlPattern = /https?:\/\/[^\s"'\\<>]+/gi;
    const relativeImagePathPattern = /\.(?:jpe?g|png|webp|avif|gif)$/i;
    const mediaKindForUrl = (url) => {
        try {
            const parsed = new URL(url, document.baseURI || location.href);
            if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
                return undefined;
            // Match the format precedence and aliases used by core/images.ts.
            // This helper must stay local because Chrome serializes scanDocument.
            const queryFormat = [...parsed.searchParams.entries()].find(([name]) => /^(?:format|fmt|fm)$/i.test(name))?.[1];
            const format = queryFormat || parsed.pathname.match(/\.([a-z0-9]{2,8})$/i)?.[1] || "";
            if (format.toLowerCase().replace(/^x-/, "").replace(/\+xml$/, "") === "gif")
                return "gif";
        }
        catch {
            return undefined;
        }
        return undefined;
    };
    // Match URL parsing's surrounding C0/space removal without deleting Unicode URL bytes.
    const trimUrl = (value) => value?.replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g, "");
    const recordMedia = (value, kind, sourceElement) => {
        checkDeadline();
        const candidate = trimUrl(value);
        if (!candidate || candidate.startsWith("data:") || candidate.startsWith("blob:"))
            return;
        let url;
        try {
            const parsed = new URL(candidate, document.baseURI || location.href);
            if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
                return;
            url = parsed.href;
        }
        catch {
            return;
        }
        registry.recordMedia(url, kind, sourceElement);
    };
    const recordDirectVideo = (value, sourceElement, declaredType) => {
        checkDeadline();
        if (/^audio\//i.test(declaredType?.trim() ?? ""))
            return;
        const candidate = trimUrl(value);
        if (!candidate || candidate.startsWith("data:") || candidate.startsWith("blob:"))
            return;
        try {
            const parsed = new URL(candidate, document.baseURI || location.href);
            if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
                return;
            const pathIsVideo = /\.(?:mp4|webm)$/i.test(parsed.pathname)
                || /^(?:mp4|webm)$/i.test(parsed.searchParams.get("format") ?? "");
            const declaredVideo = /^video\/(?:mp4|webm)(?:\s*;|$)/i.test(declaredType?.trim() ?? "");
            const tag = sourceElement.tagName.toLowerCase();
            const videoReference = tag === "video" || (tag === "source" && sourceElement.parentElement?.tagName.toLowerCase() === "video");
            const segmented = /\.(?:m3u8|mpd|m4s|ts|ism|ismc|cmfv|cmfa)$/i.test(parsed.pathname)
                || /^(?:m3u8|mpd|hls|dash)$/i.test(parsed.searchParams.get("format") ?? "");
            if (segmented)
                return;
            // A video element is evidence even when the server uses an opaque URL.
            // This is only discovery; saving still checks MIME and complete media bytes.
            const untypedVideo = videoReference && !declaredType?.trim();
            if (pathIsVideo || declaredVideo || untypedVideo)
                recordMedia(parsed.href, "video", sourceElement);
        }
        catch {
            // Media candidates must be usable HTTP(S) URLs.
        }
    };
    const trimTextUrl = (candidate) => {
        // Only recognize prose suffixes on a bare path. Query/fragment punctuation
        // belongs to the URL, and balanced parentheses inside paths remain intact.
        if (candidate && !/[?#]/.test(candidate)) {
            candidate = candidate.replace(/[.,;]+$/, "");
            let balance = 0;
            for (let index = 0; index < candidate.length; index += 1) {
                if (index % 256 === 0)
                    checkDeadline();
                if (candidate[index] === "(")
                    balance += 1;
                else if (candidate[index] === ")")
                    balance -= 1;
            }
            while (balance < 0 && candidate.endsWith(")")) {
                candidate = candidate.slice(0, -1).replace(/[.,;]+$/, "");
                balance += 1;
            }
        }
        return candidate;
    };
    const scanMediaText = (value, sourceElement) => {
        if (!value)
            return;
        for (const match of value.matchAll(mediaUrlPattern)) {
            checkDeadline();
            const decoded = (match[0] ?? "");
            let candidate = trimTextUrl(decoded);
            if (!/[?#]/.test(decoded))
                candidate = candidate.replace(/!+$/, "");
            const kind = mediaKindForUrl(candidate);
            if (kind === "gif")
                recordMedia(candidate, kind, sourceElement);
        }
        checkDeadline();
    };
    const scanEmbeddedVideoJson = (script) => {
        const text = script.textContent ?? "";
        if (!text.includes("video_info") || !text.includes("variants"))
            return;
        const parseObjectAt = (start) => {
            const opening = text[start];
            if (opening !== "{" && opening !== "[")
                return undefined;
            const expected = [opening === "{" ? "}" : "]"];
            let inString = false;
            let escaped = false;
            for (let index = start + 1; index < text.length; index += 1) {
                if (index % 4096 === 0)
                    checkDeadline();
                const character = text[index];
                if (inString) {
                    if (escaped)
                        escaped = false;
                    else if (character === "\\")
                        escaped = true;
                    else if (character === '"')
                        inString = false;
                    continue;
                }
                if (character === '"') {
                    inString = true;
                }
                else if (character === "{" || character === "[") {
                    expected.push(character === "{" ? "}" : "]");
                }
                else if (character === "}" || character === "]") {
                    if (expected.pop() !== character)
                        return undefined;
                    if (expected.length === 0) {
                        try {
                            return { value: JSON.parse(text.slice(start, index + 1)), end: index + 1 };
                        }
                        catch {
                            return undefined;
                        }
                    }
                }
            }
            return undefined;
        };
        let parsed;
        try {
            parsed = JSON.parse(text.trim());
        }
        catch {
            parsed = undefined;
            // Public page state is sometimes assigned to a JavaScript variable. Parse
            // the first JSON object or array without evaluating the surrounding code.
            let start = text.search(/[\[{]/);
            let attempts = 0;
            while (start >= 0 && attempts < 16) {
                checkDeadline();
                const result = parseObjectAt(start);
                if (result) {
                    parsed = result.value;
                    break;
                }
                attempts += 1;
                const nextObject = text.indexOf("{", start + 1);
                const nextArray = text.indexOf("[", start + 1);
                if (nextObject < 0)
                    start = nextArray;
                else if (nextArray < 0)
                    start = nextObject;
                else
                    start = Math.min(nextObject, nextArray);
            }
        }
        if (parsed === undefined)
            return;
        const pending = [parsed];
        while (pending.length > 0) {
            checkDeadline();
            const value = pending.pop();
            if (!value || typeof value !== "object")
                continue;
            if (Array.isArray(value)) {
                for (let index = value.length - 1; index >= 0; index -= 1) {
                    checkDeadline();
                    pending.push(value[index]);
                }
                continue;
            }
            const object = value;
            const videoInfo = object["video_info"];
            if (typeof videoInfo === "object" && videoInfo !== null && !Array.isArray(videoInfo)) {
                const variants = videoInfo["variants"];
                if (Array.isArray(variants)) {
                    let best;
                    for (const variant of variants) {
                        checkDeadline();
                        if (typeof variant !== "object" || variant === null || Array.isArray(variant))
                            continue;
                        const candidate = variant;
                        if (typeof candidate["url"] !== "string")
                            continue;
                        const contentType = typeof candidate["content_type"] === "string"
                            ? candidate["content_type"].toLowerCase()
                            : typeof candidate["mime_type"] === "string" ? candidate["mime_type"].toLowerCase() : "";
                        let isMp4 = /^video\/mp4(?:\s*;|$)/i.test(contentType);
                        try {
                            const variantUrl = new URL(candidate["url"], document.baseURI || location.href);
                            isMp4 ||= /\.mp4$/i.test(variantUrl.pathname);
                            if ((variantUrl.protocol !== "http:" && variantUrl.protocol !== "https:") || !isMp4)
                                continue;
                        }
                        catch {
                            continue;
                        }
                        const bitrate = typeof candidate["bitrate"] === "number" && Number.isFinite(candidate["bitrate"])
                            ? candidate["bitrate"]
                            : 0;
                        if (!best || bitrate > best.bitrate)
                            best = { url: candidate["url"], bitrate };
                    }
                    if (best)
                        recordMedia(best.url, "video", script);
                }
            }
            const values = Object.values(object);
            for (let index = values.length - 1; index >= 0; index -= 1) {
                checkDeadline();
                const value = values[index];
                if (typeof value === "object" && value !== null)
                    pending.push(value);
            }
        }
    };
    const add = (value, positionElement, sourceElement) => {
        checkDeadline();
        const candidate = trimUrl(value);
        if (!candidate || candidate.startsWith("data:") || candidate.startsWith("blob:"))
            return;
        try {
            const url = new URL(candidate, document.baseURI || location.href).href;
            recordCandidate(url, positionElement, sourceElement);
        }
        catch {
            // Keep malformed values for the core normalizer to reject consistently.
            recordCandidate(candidate, positionElement, sourceElement);
        }
    };
    const recordCandidate = (url, positionElement, sourceElement) => {
        registry.recordImage(url, positionElement, sourceElement);
        recordMedia(url, mediaKindForUrl(url) ?? "image", sourceElement);
    };
    const scanText = (value, positionElement, sourceElement) => {
        if (!value)
            return;
        for (const match of value.matchAll(imageUrlPattern)) {
            checkDeadline();
            const candidate = trimTextUrl(match[0]);
            if (candidate && relativeImagePathPattern.test(candidate.split(/[?#]/, 1)[0] ?? "")) {
                add(candidate, positionElement, sourceElement);
            }
        }
        scanMediaText(value, sourceElement);
        checkDeadline();
    };
    const isRelativeImageCandidate = (value) => {
        const candidate = value.trim();
        if (!candidate || /^[a-z][a-z\d+.-]*:/i.test(candidate) || /[\s"'<>\\]/.test(candidate))
            return false;
        const path = candidate.split(/[?#]/, 1)[0] ?? "";
        return Boolean(path) && relativeImagePathPattern.test(path);
    };
    const parseSrcset = (value) => {
        const entries = [];
        const trimAscii = (text) => text.replace(/^[ \t\n\r\f]+|[ \t\n\r\f]+$/g, "");
        // Only srcset URL tokens lose trailing separators; internal/encoded commas remain URLs.
        const srcsetUrl = (text) => trimAscii(text).replace(/,+$/, "");
        let index = 0;
        while (index < value.length) {
            checkDeadline();
            while (index < value.length && (value[index] === "," || /[ \t\n\r\f]/.test(value[index] ?? ""))) {
                if (index % 256 === 0)
                    checkDeadline();
                index += 1;
            }
            if (index >= value.length)
                break;
            const start = index;
            let whitespace = -1;
            let commaSeparator = -1;
            while (index < value.length) {
                if (index % 256 === 0)
                    checkDeadline();
                if (/[ \t\n\r\f]/.test(value[index] ?? "")) {
                    whitespace = index;
                    break;
                }
                if (value[index] === ",") {
                    const beforeComma = value.slice(start, index);
                    const afterComma = value.slice(index + 1);
                    // A comma can also be part of a URL. Without whitespace, split only
                    // when both sides look like separate image filenames.
                    if (/[ \t\n\r\f]/.test(value[index + 1] ?? "") ||
                        (/\.(?:jpe?g|png|webp|avif|gif)$/i.test(beforeComma) &&
                            /^[^ \t\n\r\f,]+\.(?:jpe?g|png|webp|avif|gif)(?=[ \t\n\r\f,?#]|$)/i.test(afterComma))) {
                        commaSeparator = index;
                        break;
                    }
                }
                index += 1;
            }
            // Keep commas inside URLs such as /scan,page.jpg while recognizing
            // image filename pairs with or without whitespace after the comma.
            if (commaSeparator >= 0) {
                entries.push({ url: srcsetUrl(value.slice(start, commaSeparator)), value: 0, kind: null });
                index = commaSeparator + 1;
                continue;
            }
            if (whitespace < 0) {
                const rest = value.slice(start);
                entries.push({ url: srcsetUrl(rest), value: 0, kind: null });
                break;
            }
            const url = srcsetUrl(value.slice(start, whitespace));
            const comma = value.indexOf(",", whitespace);
            const descriptorText = trimAscii(comma < 0 ? value.slice(whitespace) : value.slice(whitespace, comma));
            const width = descriptorText.match(/^(\d+)w$/);
            const density = descriptorText.match(/^(-?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?)x$/);
            const number = Number((width ?? density)?.[1]);
            if (!descriptorText)
                entries.push({ url, value: 0, kind: null });
            else if (Number.isFinite(number) && (width ? number > 0 : density && number >= 0)) {
                entries.push({ url, value: number, kind: width ? "w" : "x" });
            }
            if (comma < 0)
                break;
            index = comma + 1;
        }
        return entries.filter(entry => entry.url.length > 0);
    };
    const srcsetImages = (value) => {
        if (!value)
            return [];
        const entries = parseSrcset(value);
        if (entries.length === 0)
            return [];
        // Width descriptors and density descriptors cannot be compared.  Prefer
        // the largest width when present, otherwise the largest density.  This
        // makes the result independent of the order used by the page. An omitted
        // descriptor is 1x when compared with densities; keep all unsized-only URLs.
        const widthEntries = entries.filter(entry => entry.kind === "w");
        const hasDensity = entries.some(entry => entry.kind === "x");
        const sized = widthEntries.length > 0 ? widthEntries
            : hasDensity ? entries.map(entry => entry.kind === null ? { ...entry, value: 1 } : entry) : [];
        if (sized.length === 0)
            return entries.map(entry => entry.url);
        const first = sized[0];
        if (!first)
            return [];
        let best = first;
        for (const entry of sized.slice(1)) {
            if (entry.value > best.value)
                best = entry;
        }
        return [best.url];
    };
    // Consume comments and non-URL strings as whole tokens. URL contents have
    // CSS escape rules, and their delimiters must never become query bytes.
    const cssEscape = String.raw `\\(?:[0-9a-f]{1,6}(?:\r\n|[ \t\r\n\f])?|[\s\S])`;
    const cssDoubleQuoted = String.raw `(?:${cssEscape}|[^"\\\r\n\f])*`;
    const cssSingleQuoted = String.raw `(?:${cssEscape}|[^'\\\r\n\f])*`;
    const cssUnquoted = String.raw `(?:${cssEscape}|[^()\s"'\\])*`;
    const cssTokens = new RegExp(String.raw `\/\*[\s\S]*?(?:\*\/|$)|"${cssDoubleQuoted}"|'${cssSingleQuoted}'|(?<![-\w])url\([ \t\r\n\f]*(?:"(${cssDoubleQuoted})"|'(${cssSingleQuoted})'|(${cssUnquoted}))[ \t\r\n\f]*\)`, "gi");
    const scanCss = (value, position, source, imageValue = false) => {
        if (!value)
            return;
        for (const match of value.matchAll(cssTokens)) {
            checkDeadline();
            const raw = match[1] ?? match[2] ?? match[3];
            if (raw === undefined)
                continue;
            const url = raw.replace(/\\([0-9a-f]{1,6})(?:\r\n|[ \t\r\n\f])?|\\(\r\n|[\s\S])/gi, (_match, hex, character) => {
                if (!hex)
                    return character && !/[\r\n\f]/.test(character) ? character : "";
                const point = Number.parseInt(hex, 16);
                return point === 0 || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff) ? "\ufffd" : String.fromCodePoint(point);
            });
            if (imageValue || /\.(?:jpe?g|png|webp|avif|gif)(?:[?#]|$)/i.test(url))
                add(url, position, source);
            else if (mediaKindForUrl(url) === "gif")
                recordMedia(url, "gif", source);
        }
    };
    const backgroundSnapshots = new Map();
    const backgroundFor = (element) => {
        checkDeadline();
        const backgrounds = [];
        try {
            const style = getComputedStyle(element);
            backgrounds.push(style.backgroundImage);
            const pseudoBackgrounds = [];
            for (const pseudo of ["::before", "::after"]) {
                checkDeadline();
                const computed = getComputedStyle(element, pseudo);
                checkDeadline();
                if (!computed.content || computed.content === "none" || computed.content === "normal"
                    || computed.display === "none" || computed.visibility === "hidden" || computed.visibility === "collapse"
                    || computed.opacity === "0")
                    continue;
                pseudoBackgrounds.push(computed.backgroundImage, computed.content);
            }
            if (pseudoBackgrounds.length) {
                // display:contents has no box of its own but may still generate pseudo boxes.
                let owner = element;
                let ownerStyle = style;
                while (owner && ownerStyle.display === "contents" && ownerStyle.opacity !== "0") {
                    checkDeadline();
                    owner = observation.parent(owner);
                    if (owner)
                        ownerStyle = getComputedStyle(owner);
                }
                const visible = owner && ownerStyle.display !== "none" && ownerStyle.opacity !== "0"
                    && (typeof owner.checkVisibility === "function" ? owner.checkVisibility({ checkOpacity: true })
                        : typeof owner.getClientRects !== "function" || owner.getClientRects().length > 0);
                if (visible)
                    backgrounds.push(...pseudoBackgrounds);
            }
        }
        catch {
            // A detached or browser-owned element may not have computed styles.
        }
        checkDeadline();
        return backgrounds.join(",");
    };
    const scanBackground = (element) => {
        const background = backgroundFor(element);
        backgroundSnapshots.set(element, background);
        scanCss(background, element, element, true);
    };
    // Visual ordering is resolved only after all candidate evidence is current.
    const orderedCandidates = (records) => {
        const documentOrder = new Map();
        for (const [index, element] of observation.elements(root, false).entries()) {
            checkDeadline();
            documentOrder.set(element, index);
        }
        const positionCache = new Map();
        const positioned = (element) => {
            checkDeadline();
            if (positionCache.has(element))
                return positionCache.get(element);
            let result;
            if (!documentOrder.has(element)) {
                positionCache.set(element, result);
                return result;
            }
            for (let current = element; current; current = observation.parent(current)) {
                checkDeadline();
                let style;
                try {
                    style = getComputedStyle(current);
                }
                catch {
                    // Detached or browser-owned elements may not have computed styles.
                }
                checkDeadline();
                if (style && (style.display === "none" || style.visibility === "hidden")) {
                    positionCache.set(element, result);
                    return result;
                }
            }
            checkDeadline();
            if (typeof element.getBoundingClientRect !== "function") {
                positionCache.set(element, result);
                return result;
            }
            try {
                const rect = element.getBoundingClientRect();
                if (!Number.isFinite(rect.top) || !Number.isFinite(rect.left)
                    || (Number.isFinite(rect.width) && Number.isFinite(rect.height) && rect.width <= 0 && rect.height <= 0)) {
                    positionCache.set(element, result);
                    return result;
                }
                result = { top: rect.top, left: rect.left, order: documentOrder.get(element) ?? Number.MAX_SAFE_INTEGER };
            }
            catch {
                result = undefined;
            }
            checkDeadline();
            positionCache.set(element, result);
            return result;
        };
        const ordered = records
            .map(record => ({
            record,
            position: record.positions
                .map(positioned).filter((value) => Boolean(value))
                .sort((a, b) => {
                checkDeadline();
                return a.top - b.top || a.left - b.left || a.order - b.order;
            })[0],
        }))
            .sort((a, b) => {
            checkDeadline();
            if (a.position && b.position) {
                return a.position.top - b.position.top
                    || a.position.left - b.position.left
                    || a.position.order - b.position.order
                    || a.record.detectionOrder - b.record.detectionOrder;
            }
            if (a.position)
                return -1;
            if (b.position)
                return 1;
            return a.record.detectionOrder - b.record.detectionOrder;
        })
            .map(({ record }) => record.url);
        checkDeadline();
        return ordered;
    };
    // Rebuild one element's evidence, including the sources owned by video/picture.
    const imagePositionElement = (element) => {
        if (element.tagName.toLowerCase() !== "source")
            return element;
        const parent = element.parentElement;
        if (parent?.tagName.toLowerCase() === "picture" && typeof parent.querySelector === "function") {
            return parent.querySelector("img") ?? element;
        }
        return element;
    };
    const collectVideoSources = (video) => {
        // Chrome can retain old currentSrc after load() empties the media element.
        const currentSrc = video.networkState === 0 ? "" : video.currentSrc;
        for (const value of [currentSrc, video.src, video.getAttribute("src")]) {
            let declaredType = video.getAttribute("type");
            if (value) {
                for (const source of Array.from(video.querySelectorAll("source"))) {
                    try {
                        const sourceUrl = source.getAttribute("src");
                        if (sourceUrl && new URL(sourceUrl, document.baseURI).href === new URL(value, document.baseURI).href) {
                            declaredType = source.getAttribute("type") ?? declaredType;
                            break;
                        }
                    }
                    catch { /* Ignore malformed source URLs. */ }
                }
            }
            recordDirectVideo(value, video, declaredType);
        }
    };
    const collectElement = (element) => {
        checkDeadline();
        if (!inTargetPost(element))
            return;
        const tagName = element.tagName.toLowerCase();
        if (targetPostId && (tagName === "script" || tagName === "style"))
            return;
        const finishElement = registry.beginElement(element);
        const declaredSourceType = tagName === "source" ? element.getAttribute("type") : null;
        if (tagName === "source" && (element.parentElement?.tagName.toLowerCase() === "audio"
            || /^audio\//i.test(declaredSourceType?.trim() ?? ""))) {
            finishElement();
            return;
        }
        const sourceUrl = tagName === "source"
            ? element.getAttribute("src") || element.src
            : null;
        let sourceHasVideoUrl = false;
        if (sourceUrl) {
            try {
                const parsedSourceUrl = new URL(sourceUrl, document.baseURI || location.href);
                sourceHasVideoUrl = /\.(?:mp4|webm)$/i.test(parsedSourceUrl.pathname)
                    || /^(?:mp4|webm)$/i.test(parsedSourceUrl.searchParams.get("format") ?? "");
            }
            catch {
                sourceHasVideoUrl = false;
            }
        }
        const isVideoSource = tagName === "source"
            && (element.parentElement?.tagName.toLowerCase() === "video"
                || /^video\//i.test(declaredSourceType ?? "")
                || sourceHasVideoUrl);
        const positionElement = imagePositionElement(element);
        if (tagName === "style") {
            scanCss(element.textContent, undefined, element);
        }
        else if (tagName === "script") {
            let json;
            let parsed = false;
            try {
                json = JSON.parse(element.textContent ?? "");
                parsed = true;
            }
            catch { /* Ordinary scripts remain text candidates. */ }
            if (parsed) {
                const pending = [json];
                while (pending.length > 0) {
                    checkDeadline();
                    const value = pending.pop();
                    if (typeof value === "string")
                        scanText(value, undefined, element);
                    else if (value && typeof value === "object") {
                        const keys = Object.keys(value);
                        // The stack pops last-in first, so enqueue children in reverse
                        // to visit arrays and nested objects in their original order.
                        for (let index = keys.length - 1; index >= 0; index--) {
                            checkDeadline();
                            pending.push(value[keys[index]]);
                        }
                    }
                }
            }
            else
                scanText(element.textContent, undefined, element);
            scanEmbeddedVideoJson(element);
        }
        else {
            // Rebuild all evidence owned by this element together. Only direct text
            // belongs here; descendants own their own text and removal lifecycle.
            for (const parent of [element, element.shadowRoot]) {
                if (!parent)
                    continue;
                for (const node of Array.from(parent.childNodes)) {
                    checkDeadline();
                    if (node.nodeType === 3)
                        scanText(node.textContent, undefined, element);
                }
            }
        }
        if (tagName === "video") {
            collectVideoSources(element);
        }
        else if (isVideoSource) {
            const source = element;
            recordDirectVideo(source.src, element, declaredSourceType);
            recordDirectVideo(element.getAttribute("src"), element, declaredSourceType);
        }
        if (tagName === "img" || tagName === "source") {
            for (const attribute of imageAttributes) {
                if (isVideoSource && attribute === "src")
                    continue;
                add(element.getAttribute(attribute), positionElement, element);
            }
            if (!isVideoSource) {
                for (const attribute of imageSrcsetAttributes) {
                    for (const candidate of srcsetImages(element.getAttribute(attribute)))
                        add(candidate, positionElement, element);
                }
            }
            if (tagName === "img") {
                const image = element;
                add(image.currentSrc || image.src, positionElement, element);
            }
        }
        else if (tagName === "image" && element.namespaceURI === "http://www.w3.org/2000/svg") {
            // SVG image references may be relative to the page and are not covered
            // by the generic absolute-URL scan. Keep ordinary anchor href handling
            // separate so it does not broaden image discovery.
            add(element.getAttribute("href"), element, element);
            add(element.getAttribute("xlink:href"), element, element);
        }
        else if (tagName === "a") {
            const anchor = element;
            const href = anchor.href || element.getAttribute("href") || "";
            if (/\.(?:jpe?g|png|webp|avif|gif)(?:[?#]|$)/i.test(href))
                add(href, element, element);
        }
        else if (tagName === "meta") {
            const property = element.getAttribute("property")?.toLowerCase();
            const name = element.getAttribute("name")?.toLowerCase();
            if (property === "og:image" || name === "twitter:image")
                add(element.getAttribute("content"), undefined, element);
        }
        for (const attribute of Array.from(element.attributes)) {
            const name = attribute.name.toLowerCase();
            if (name === "style") {
                scanCss(attribute.value, positionElement, element);
                continue;
            }
            if (imageSrcsetAttributes.includes(name))
                continue;
            if ((tagName === "img" || tagName === "source") && imageAttributes.includes(name))
                continue;
            if (tagName === "a" && name === "href" && /\.(?:jpe?g|png|webp|avif|gif)(?:[?#]|$)/i.test(attribute.value))
                continue;
            if (tagName === "meta" && name === "content" && (element.getAttribute("property") === "og:image" || element.getAttribute("name") === "twitter:image"))
                continue;
            const textPositionElement = tagName === "meta" || tagName === "script" || tagName === "style"
                ? undefined
                : positionElement;
            if (relativeImageAttributes.includes(name) && isRelativeImageCandidate(attribute.value)) {
                add(attribute.value, textPositionElement, element);
                continue;
            }
            scanText(attribute.value, textPositionElement, element);
        }
        scanBackground(element);
        finishElement();
    };
    // Observe and flush page mutations while yielding between bounded scan chunks.
    const yieldToPage = async () => {
        checkDeadline();
        await new Promise(resolve => setTimeout(resolve, 0));
        checkDeadline();
    };
    const root = document.documentElement;
    const chunkSize = 250;
    // The observer, root registrations, queues, timers and pending flush share
    // one owner. Callers can advance the scan phases without mutating that state.
    const observation = (() => {
        const observedShadowRoots = new Set();
        const pendingElements = new Set();
        const pendingTextElements = new Set();
        const pendingRemovedElements = new Set();
        let pendingFlushPromise;
        let observedBaseURI = document.baseURI;
        let observer;
        let resolveWait;
        let quietTimer;
        let maxTimer;
        let settled = false;
        let quietStarted = false;
        const maxWaitMs = 800;
        const quietWaitMs = 250;
        const finish = () => {
            if (settled)
                return;
            settled = true;
            if (quietTimer !== undefined)
                clearTimeout(quietTimer);
            if (maxTimer !== undefined)
                clearTimeout(maxTimer);
            observer?.disconnect();
            resolveWait?.();
        };
        const scheduleQuiet = () => {
            if (!quietStarted || settled)
                return;
            if (quietTimer !== undefined)
                clearTimeout(quietTimer);
            quietTimer = setTimeout(finish, quietWaitMs);
        };
        const flushPending = () => {
            if (pendingFlushPromise)
                return pendingFlushPromise;
            const run = async () => {
                for (;;) {
                    // A base change affects other elements' relative references. Rebuild
                    // their evidence together while keeping independently owned absolute URLs.
                    if (document.baseURI !== observedBaseURI) {
                        observedBaseURI = document.baseURI;
                        pendingElements.add(root);
                    }
                    if (!pendingElements.size && !pendingTextElements.size && !pendingRemovedElements.size)
                        break;
                    const removed = [...pendingRemovedElements];
                    pendingRemovedElements.clear();
                    for (const element of removed) {
                        const tree = pageElements(element, false);
                        for (const node of tree) {
                            checkDeadline();
                            if (isInPageTree(node))
                                continue;
                            registry.removeElement(node);
                        }
                    }
                    const textBatch = [...pendingTextElements];
                    pendingTextElements.clear();
                    for (let index = 0; index < textBatch.length; index += 1) {
                        const element = textBatch[index];
                        if (isInPageTree(element))
                            collectElement(element);
                        if ((index + 1) % chunkSize === 0)
                            await yieldToPage();
                    }
                    const batch = [...pendingElements];
                    pendingElements.clear();
                    // A pending ancestor already covers this subtree, including open
                    // shadow roots. This cache belongs only to the current batch.
                    const queued = new Set(batch);
                    const coverage = new Map();
                    const covered = (element) => {
                        const path = [];
                        let parent = composedParent(element);
                        let result = false;
                        while (parent) {
                            checkDeadline();
                            if (queued.has(parent)) {
                                result = true;
                                break;
                            }
                            const known = coverage.get(parent);
                            if (known !== undefined) {
                                result = known;
                                break;
                            }
                            path.push(parent);
                            parent = composedParent(parent);
                        }
                        for (const ancestor of path)
                            coverage.set(ancestor, result);
                        return result;
                    };
                    const roots = batch.filter(element => !covered(element));
                    for (const element of roots) {
                        if (!isInPageTree(element))
                            continue;
                        const tree = pageElements(element, true);
                        checkDeadline();
                        for (let start = 0; start < tree.length; start += chunkSize) {
                            for (const node of tree.slice(start, start + chunkSize))
                                collectElement(node);
                            if (start + chunkSize < tree.length)
                                await yieldToPage();
                        }
                    }
                }
            };
            pendingFlushPromise = run().finally(() => { pendingFlushPromise = undefined; });
            return pendingFlushPromise;
        };
        const queueMutationElements = (mutations) => {
            for (const mutation of mutations) {
                if (performance.now() >= deadline)
                    return false;
                const queueTextOwner = (node) => {
                    const owner = node.nodeType === 1 ? node
                        : node.nodeType === 11 && "host" in node ? node.host
                            : node.parentElement ?? (node.parentNode && "host" in node.parentNode ? node.parentNode.host : null);
                    if (owner)
                        pendingTextElements.add(owner);
                };
                if (mutation.type === "characterData") {
                    queueTextOwner(mutation.target);
                    continue;
                }
                if (mutation.type === "attributes") {
                    if (mutation.target.nodeType === 1) {
                        const element = mutation.target;
                        const parent = element.parentElement;
                        pendingElements.add(element.tagName.toLowerCase() === "source" && parent?.tagName.toLowerCase() === "video" ? parent : element);
                    }
                    continue;
                }
                // Child source additions/removals also invalidate the video's own evidence.
                if (mutation.target?.nodeType === 1 && mutation.target.tagName.toLowerCase() === "video") {
                    pendingElements.add(mutation.target);
                }
                for (const node of Array.from(mutation.addedNodes)) {
                    if (performance.now() >= deadline)
                        return false;
                    if (node.nodeType === 1)
                        pendingElements.add(node);
                    else if (node.nodeType === 3)
                        queueTextOwner(mutation.target);
                }
                for (const node of Array.from(mutation.removedNodes ?? [])) {
                    if (performance.now() >= deadline)
                        return false;
                    if (node.nodeType === 1)
                        pendingRemovedElements.add(node);
                    else if (node.nodeType === 3)
                        queueTextOwner(mutation.target);
                }
            }
            return true;
        };
        let waitPromise;
        if (root && typeof MutationObserver !== "undefined") {
            waitPromise = new Promise(resolve => { resolveWait = resolve; });
            observer = new MutationObserver(mutations => {
                if (performance.now() >= deadline) {
                    finish();
                    return;
                }
                if (!queueMutationElements(mutations)) {
                    finish();
                    return;
                }
                if (performance.now() >= deadline) {
                    finish();
                    return;
                }
                if (mutations.length > 0)
                    scheduleQuiet();
            });
            observer.observe(root, {
                childList: true,
                subtree: true,
                attributes: true,
                characterData: true,
            });
        }
        // Traverse the composed tree, including open shadow roots.
        const composedParent = (element) => {
            if (element.parentElement)
                return element.parentElement;
            const treeRoot = element.getRootNode?.();
            return treeRoot && "host" in treeRoot ? treeRoot.host : null;
        };
        const isInPageTree = (element) => {
            for (let current = element; current; current = composedParent(current)) {
                checkDeadline();
                if (current === root)
                    return true;
            }
            return false;
        };
        const pageElements = (start, observeRoots) => {
            const elements = [];
            const pending = [start];
            const pushChildren = (parent) => {
                const children = Array.from(parent.children);
                for (let index = children.length - 1; index >= 0; index -= 1) {
                    const child = children[index];
                    if (child)
                        pending.push(child);
                }
            };
            while (pending.length > 0) {
                checkDeadline();
                const element = pending.pop();
                if (!element)
                    continue;
                elements.push(element);
                const shadowRoot = element.shadowRoot;
                if (shadowRoot) {
                    if (observeRoots && !observedShadowRoots.has(shadowRoot)) {
                        observedShadowRoots.add(shadowRoot);
                        if (!settled)
                            observer?.observe(shadowRoot, { childList: true, subtree: true, attributes: true, characterData: true });
                    }
                    // Visit ordinary children first to preserve their existing document
                    // order, then include the host's open shadow tree.
                    pushChildren(shadowRoot);
                }
                pushChildren(element);
            }
            return elements;
        };
        const discoverShadowRoots = async () => {
            let discovered;
            do {
                discovered = false;
                for (const element of pageElements(root, false)) {
                    const shadow = element.shadowRoot;
                    if (!shadow || observedShadowRoots.has(shadow))
                        continue;
                    // Register the whole new subtree once, including nested roots. A root
                    // attached to an existing host does not emit a light-DOM mutation.
                    pageElements(element, true);
                    pendingElements.add(element);
                    discovered = true;
                }
                if (discovered)
                    await flushPending();
            } while (discovered);
        };
        return {
            elements: pageElements,
            contains: isInPageTree,
            parent: composedParent,
            flush: flushPending,
            discoverShadowRoots,
            close: finish,
            waitForQuiet() {
                checkDeadline();
                if (waitPromise && !settled) {
                    quietStarted = true;
                    maxTimer = setTimeout(finish, maxWaitMs);
                    scheduleQuiet();
                }
                return waitPromise;
            },
        };
    })();
    const refreshElementProperties = async () => {
        // Stylesheet edits can change another element without mutating that element.
        // Reconcile all scanned backgrounds once, including initially empty values
        // and CSSOM edits that never emit a MutationRecord. Rebuild changed owners
        // through the same evidence lifecycle so shared URLs and their order remain intact.
        const snapshots = [...backgroundSnapshots];
        for (let index = 0; index < snapshots.length; index += 1) {
            const [element, previous] = snapshots[index];
            checkDeadline();
            // currentSrc can change asynchronously after source mutation/load() without
            // another DOM record. Reconcile connected images and videos at the observation boundary.
            const tagName = element.tagName.toLowerCase();
            if (observation.contains(element) && (tagName === "img" || tagName === "video" || backgroundFor(element) !== previous))
                collectElement(element);
            if ((index + 1) % chunkSize === 0 && index + 1 < snapshots.length)
                await yieldToPage();
        }
    };
    // Initial scan, quiet observation window, and final reconciliation.
    try {
        checkDeadline();
        const elements = observation.elements(root, true);
        for (let start = 0; start < elements.length; start += chunkSize) {
            for (const element of elements.slice(start, start + chunkSize))
                collectElement(element);
            if (start + chunkSize < elements.length)
                await yieldToPage();
        }
        await observation.flush();
        await observation.discoverShadowRoots();
        await observation.waitForQuiet();
        checkDeadline();
        await observation.flush();
        await observation.discoverShadowRoots();
        await refreshElementProperties();
        registry.retainElements(observation.contains);
        checkDeadline();
    }
    finally {
        observation.close();
    }
    checkDeadline();
    if (targetPostId && ![...document.querySelectorAll('article[data-testid="tweet"], dialog, [role="dialog"]')].some(inTargetPost)) {
        throw new Error("Xの投稿を読み取れませんでした。");
    }
    if (targetPostId) {
        // A node can be moved into another post during the short observation window.
        registry.retainElements(inTargetPost);
    }
    const images = orderedCandidates(registry.images());
    checkDeadline();
    const candidates = registry.media();
    const byUrl = new Map(candidates.map(({ url, kind }) => [url, { url, kind }]));
    const media = orderedCandidates(candidates).map(url => byUrl.get(url));
    checkDeadline();
    const finalElements = observation.elements(root, false);
    const hasFrames = finalElements.some(element => /^(?:iframe|frame)$/i.test(element.tagName));
    const pageUrl = new URL(sourceUrl);
    const hasRecordingPlayer = /^[a-z0-9-]+\.sharepoint\.com$/i.test(pageUrl.hostname)
        && /\/_layouts\/(?:15\/)?(?:stream|onedrive|doc|embed)\.aspx$/i.test(pageUrl.pathname)
        && finalElements.some(element => /^video$/i.test(element.tagName));
    return { url: sourceUrl, title: document.title, images, ...(media.length > 0 ? { media } : {}),
        ...(hasFrames ? { hasFrames: true } : {}), ...(hasRecordingPlayer ? { hasRecordingPlayer: true } : {}), ...(framesOnly ? { framePath } : {}) };
}
