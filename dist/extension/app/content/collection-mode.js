/**
 * Capture ordinary clicks on links in the page where this function is injected.
 * Keep the implementation self-contained because Chrome serializes the function
 * passed to scripting.executeScript before running it in the page.
 */
export function captureCollectionLinks(session, expectedUrl) {
    const initialPage = location.href;
    if (expectedUrl !== undefined && initialPage !== expectedUrl)
        return false;
    const port = chrome.runtime.connect({ name: session });
    let ended = false;
    let navigationTimer;
    const navigation = window.navigation;
    let busy = false;
    let pdfUrl = null;
    let canExport = false;
    let lastHover = null;
    let focusedLink = null;
    let focusStatus = null;
    const pendingClicks = new Map();
    const analyzedLinks = new Map();
    const markedTargets = new Map();
    const scrollRoots = new Set();
    const targetAnchors = new WeakMap();
    const overlayElements = new WeakSet();
    // Each fading overlay has one animation owner, including hover ghosts.
    // Completion, cancellation, ghost eviction and disconnect use the same release.
    const motion = (() => {
        const overlays = new Map();
        const frames = new Set();
        const release = (overlay, animation) => {
            const entry = overlays.get(overlay);
            if (entry?.animation !== animation)
                return;
            overlays.delete(overlay);
            overlay.remove();
            entry.clip?.remove();
        };
        const cancel = (overlay, animation) => {
            animation.cancel();
            release(overlay, animation);
        };
        return {
            track(overlay, animation, ghost = false, clip) {
                overlays.set(overlay, { animation, ghost, ...(clip ? { clip } : {}) });
                const finish = () => release(overlay, animation);
                animation.onfinish = finish;
                animation.oncancel = finish;
                if (!ghost)
                    return;
                const ghosts = [...overlays].filter(([, entry]) => entry.ghost);
                for (const [old, entry] of ghosts.slice(0, Math.max(0, ghosts.length - 3)))
                    cancel(old, entry.animation);
            },
            nextFrame(draw) {
                const frame = window.requestAnimationFrame(() => {
                    frames.delete(frame);
                    draw();
                });
                frames.add(frame);
            },
            cancelAll() {
                for (const frame of frames)
                    window.cancelAnimationFrame(frame);
                frames.clear();
                for (const [overlay, { animation }] of [...overlays])
                    cancel(overlay, animation);
            },
        };
    })();
    let hideTimer = null;
    const prefersReducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    const animateOut = (overlay, clip) => {
        if (prefersReducedMotion() || typeof overlay.animate !== "function") {
            overlay.remove();
            clip?.remove();
            return;
        }
        const style = getComputedStyle(overlay);
        const animation = overlay.animate([
            { opacity: style.opacity, transform: style.transform },
            { opacity: "0", transform: "scale(.78)" },
        ], { duration: 160, easing: "cubic-bezier(.2,.75,.25,1)" });
        motion.track(overlay, animation, false, clip);
    };
    const resolveLinkUrl = (anchor) => {
        const href = anchor.getAttribute("href");
        if (!href)
            return null;
        try {
            const url = new URL(href, document.baseURI || location.href);
            return url.protocol === "http:" || url.protocol === "https:" ? url : null;
        }
        catch {
            return null;
        }
    };
    const unlinkTargetForUrl = (target, url) => {
        for (const links of [pendingClicks, analyzedLinks]) {
            const targets = links.get(url);
            if (!targets)
                continue;
            targets.delete(target);
            if (targets.size === 0)
                links.delete(url);
        }
        const state = markedTargets.get(target);
        if (state?.url === url) {
            animateOut(state.overlay, state.clip);
            markedTargets.delete(target);
        }
    };
    const onMessage = (message) => {
        if (typeof message !== "object" || message === null)
            return;
        if ("busy" in message && typeof message.busy === "boolean")
            busy = message.busy;
        if ("pdfUrl" in message)
            pdfUrl = typeof message.pdfUrl === "string" ? message.pdfUrl : null;
        if ("canExport" in message && typeof message.canExport === "boolean")
            canExport = message.canExport;
        pruneDetachedTargets();
        if (!busy && typeof pdfUrl === "string") {
            const targets = pendingClicks.get(pdfUrl) ?? analyzedLinks.get(pdfUrl);
            if (targets) {
                const analyzed = analyzedLinks.get(pdfUrl) ?? new Set();
                for (const target of targets) {
                    if (!target.isConnected)
                        continue;
                    const anchor = targetAnchors.get(target);
                    if (!anchor || resolveLinkUrl(anchor)?.href !== pdfUrl) {
                        unlinkTargetForUrl(target, pdfUrl);
                        continue;
                    }
                    analyzed.add(target);
                    markTarget(target, pdfUrl, anchor);
                }
                if (analyzed.size > 0)
                    analyzedLinks.set(pdfUrl, analyzed);
                else
                    analyzedLinks.delete(pdfUrl);
            }
        }
        redrawMarkedTargets();
        redrawHover();
        syncScrollRoots();
    };
    const glow = document.createElement("div");
    const focusGlow = { overlay: glow };
    overlayElements.add(glow);
    glow.setAttribute("aria-hidden", "true");
    glow.setAttribute("data-harvest-collection-hover", "true");
    glow.style.cssText = "position:fixed;pointer-events:none;z-index:2147483647;display:none;opacity:0;transform:scale(.82);transform-origin:center;border-radius:5px;transition:opacity 160ms cubic-bezier(.2,.75,.25,1),transform 160ms cubic-bezier(.2,.75,.25,1),box-shadow 160ms ease;background:transparent;";
    document.documentElement.append(glow);
    let hovered = null;
    let visualTarget = null;
    const hideGlow = () => {
        hovered = null;
        if (hideTimer !== null)
            window.clearTimeout(hideTimer);
        if (glow.style.display === "none")
            return;
        if (prefersReducedMotion()) {
            glow.style.display = "none";
            glow.style.opacity = "0";
            visualTarget = null;
            return;
        }
        glow.style.opacity = "0";
        glow.style.transform = "scale(.82)";
        hideTimer = window.setTimeout(() => {
            hideTimer = null;
            if (hovered === null) {
                glow.style.display = "none";
                visualTarget = null;
            }
        }, 180);
    };
    const pruneDetachedTargets = () => {
        for (const [target, state] of markedTargets) {
            if (target.isConnected)
                continue;
            animateOut(state.overlay, state.clip);
            markedTargets.delete(target);
        }
        for (const links of [pendingClicks, analyzedLinks]) {
            for (const [url, targets] of links) {
                for (const target of targets)
                    if (!target.isConnected)
                        targets.delete(target);
                if (targets.size === 0)
                    links.delete(url);
            }
        }
        if (lastHover && (!lastHover.anchor.isConnected || !lastHover.target.isConnected)) {
            lastHover = null;
            hideGlow();
        }
    };
    const observer = new MutationObserver(records => {
        for (const record of records) {
            if (record.type !== "attributes" || record.attributeName !== "href")
                continue;
            const anchor = record.target;
            const currentUrl = resolveLinkUrl(anchor)?.href ?? null;
            for (const links of [pendingClicks, analyzedLinks]) {
                for (const [url, targets] of links) {
                    if (url === currentUrl)
                        continue;
                    for (const target of targets) {
                        if (target === anchor || targetAnchors.get(target) === anchor)
                            unlinkTargetForUrl(target, url);
                    }
                }
            }
            for (const [target, state] of markedTargets) {
                if (state.anchor === anchor && state.url !== currentUrl)
                    unlinkTargetForUrl(target, state.url);
            }
        }
        if (records.some(record => record.removedNodes.length > 0))
            pruneDetachedTargets();
        const isOwnedOverlay = (node) => node instanceof Element && overlayElements.has(node);
        const pageChanged = records.some(record => {
            if (record.type === "attributes" && overlayElements.has(record.target))
                return false;
            if (record.type === "childList") {
                const changedNodes = [...record.addedNodes, ...record.removedNodes];
                return changedNodes.some(node => !isOwnedOverlay(node));
            }
            return !overlayElements.has(record.target);
        });
        if (pageChanged)
            scheduleRedraw();
    });
    observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });
    const cyanGlow = "inset 0 0 0 3px rgba(125,235,255,.95),0 0 0 2px rgba(125,235,255,.9),0 0 12px 5px rgba(70,210,255,.7),0 0 26px 8px rgba(70,210,255,.35)";
    const goldGlow = "inset 0 0 0 4px rgba(255,235,140,1),0 0 0 3px rgba(255,205,65,1),0 0 16px 7px rgba(255,190,40,.9),0 0 34px 12px rgba(255,170,20,.55)";
    const actionFor = (url) => url !== pdfUrl ? "collectionAnalyze"
        : canExport ? "collectionSave" : "collectionSelect";
    const decorate = (overlay, url) => {
        const action = actionFor(url);
        const save = action === "collectionSave";
        overlay.style.boxShadow = save ? goldGlow : cyanGlow;
        // Unlike shadows, the line style survives forced colors.
        overlay.style.outline = save ? "4px double #825300"
            : action === "collectionSelect" ? "2px solid #075b71" : "2px dashed #075b71";
        overlay.style.outlineOffset = save ? "-4px" : "-2px";
    };
    const positionGlow = (target, overlay) => {
        const rect = target.getBoundingClientRect();
        overlay.style.left = `${rect.left}px`;
        overlay.style.top = `${rect.top}px`;
        overlay.style.width = `${rect.width}px`;
        overlay.style.height = `${rect.height}px`;
        return rect;
    };
    const positionClippedGlow = (target, state) => {
        const { overlay } = state;
        const rect = positionGlow(target, overlay);
        let left = 0, top = 0;
        let right = document.documentElement.clientWidth || window.innerWidth;
        let bottom = document.documentElement.clientHeight || window.innerHeight;
        const viewportRight = right, viewportBottom = bottom;
        let clipped = false;
        const parentOf = (element) => {
            if (element.assignedSlot)
                return element.assignedSlot;
            if (element.parentElement)
                return element.parentElement;
            const root = element.getRootNode?.();
            return root && "host" in root ? root.host : null;
        };
        for (let parent = parentOf(target); parent; parent = parentOf(parent)) {
            // Root overflow clips the viewport itself. When the root is visible,
            // HTML body overflow is propagated to that same viewport as well.
            // Their scrolling client boxes are not nested clipping rectangles.
            if (parent === document.documentElement)
                continue;
            if (parent === document.body) {
                const rootStyle = getComputedStyle(document.documentElement);
                if (rootStyle.overflowX === "visible" && rootStyle.overflowY === "visible")
                    continue;
            }
            const style = getComputedStyle(parent);
            const clipsX = /^(auto|scroll|hidden|clip|overlay)$/.test(style.overflowX);
            const clipsY = /^(auto|scroll|hidden|clip|overlay)$/.test(style.overflowY);
            if (!clipsX && !clipsY)
                continue;
            clipped = true;
            const bounds = parent.getBoundingClientRect();
            const scaleX = bounds.width / (parent.offsetWidth || bounds.width || 1);
            const scaleY = bounds.height / (parent.offsetHeight || bounds.height || 1);
            const x = bounds.left + parent.clientLeft * scaleX;
            const y = bounds.top + parent.clientTop * scaleY;
            if (clipsX) {
                left = Math.max(left, x);
                right = Math.min(right, x + parent.clientWidth * scaleX);
            }
            if (clipsY) {
                top = Math.max(top, y);
                bottom = Math.min(bottom, y + parent.clientHeight * scaleY);
            }
        }
        if (!clipped && !state.clip)
            return;
        if (!state.clip) {
            const clip = document.createElement("div");
            overlayElements.add(clip);
            clip.setAttribute(overlay === glow ? "data-harvest-collection-focus-clip" : "data-harvest-collection-clip", "true");
            clip.style.cssText = "position:fixed;inset:0;pointer-events:none;";
            clip.style.zIndex = overlay.style.zIndex;
            document.documentElement.append(clip);
            clip.append(overlay);
            state.clip = clip;
        }
        // Clip a stationary viewport-sized parent, so the child's existing scale
        // and opacity animation cannot move its shadow outside the visible region.
        state.clip.style.clipPath = clipped
            ? `inset(${top}px ${Math.max(0, viewportRight - right)}px ${Math.max(0, viewportBottom - bottom)}px ${left}px)` : "";
        state.clip.style.display = Math.min(rect.left + rect.width, right) <= Math.max(rect.left, left)
            || Math.min(rect.top + rect.height, bottom) <= Math.max(rect.top, top) ? "none" : "block";
    };
    const markTarget = (target, url, anchor) => {
        if (!target.isConnected)
            return;
        let state = markedTargets.get(target);
        if (!state) {
            const overlay = document.createElement("div");
            overlayElements.add(overlay);
            overlay.setAttribute("aria-hidden", "true");
            overlay.setAttribute("data-harvest-collection-marker", "true");
            overlay.style.cssText = "position:fixed;pointer-events:none;z-index:2147483646;display:block;opacity:0;transform:scale(.88);transform-origin:center;border-radius:5px;transition:opacity 180ms cubic-bezier(.2,.75,.25,1),transform 180ms cubic-bezier(.2,.75,.25,1),box-shadow 180ms ease;background:transparent;";
            document.documentElement.append(overlay);
            if (!prefersReducedMotion())
                void overlay.offsetWidth;
            state = { url, anchor, overlay };
            markedTargets.set(target, state);
            if (!prefersReducedMotion()) {
                motion.nextFrame(() => {
                    if (markedTargets.get(target)?.overlay !== overlay)
                        return;
                    overlay.style.opacity = "1";
                    overlay.style.transform = "scale(1)";
                });
            }
            else {
                overlay.style.transition = "none";
                overlay.style.opacity = "1";
                overlay.style.transform = "scale(1)";
            }
        }
        else {
            state.url = url;
            state.anchor = anchor;
        }
        decorate(state.overlay, url);
        positionClippedGlow(target, state);
    };
    const redrawMarkedTargets = () => {
        for (const [target, state] of markedTargets) {
            if (resolveLinkUrl(state.anchor)?.href !== state.url) {
                unlinkTargetForUrl(target, state.url);
                continue;
            }
            state.overlay.style.transition = prefersReducedMotion()
                ? "none"
                : "opacity 180ms cubic-bezier(.2,.75,.25,1),transform 180ms cubic-bezier(.2,.75,.25,1),box-shadow 180ms ease";
            decorate(state.overlay, state.url);
            positionClippedGlow(target, state);
        }
    };
    const findLink = (event) => {
        const anchor = event.composedPath().find((node) => {
            if (!node || typeof node !== "object")
                return false;
            const element = node;
            return element.nodeType === 1 && element.tagName.toLowerCase() === "a" && element.hasAttribute("href");
        });
        if (!anchor)
            return null;
        const url = resolveLinkUrl(anchor);
        return url ? { anchor, url } : null;
    };
    const onFocus = (event) => {
        const link = findLink(event);
        if (!link || !link.anchor.matches(":focus-visible"))
            return;
        focusedLink = link.anchor;
        lastHover = null;
        // Announce actions without mutating the page's link names, descriptions or URLs.
        if (!focusStatus) {
            focusStatus = document.createElement("span");
            focusStatus.setAttribute("role", "status");
            focusStatus.setAttribute("aria-live", "polite");
            focusStatus.style.cssText = "position:fixed;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);pointer-events:none;";
            overlayElements.add(focusStatus);
            document.documentElement.append(focusStatus);
        }
        scheduleRedraw();
    };
    const onBlur = () => {
        if (!focusedLink)
            return;
        focusedLink = null;
        if (scrollRoots.size)
            scheduleRedraw();
        if (focusStatus)
            focusStatus.textContent = "";
        if (!lastHover)
            hideGlow();
    };
    const onHover = (event) => {
        if (busy || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
            return onLeave();
        const link = findLink(event);
        if (!link)
            return onLeave();
        const image = event.composedPath().find((node) => node instanceof Element && node.tagName.toLowerCase() === "img");
        const target = image ?? link.anchor;
        lastHover = { anchor: link.anchor, url: link.url, target, modifier: false };
        if (hovered === target)
            scheduleRedraw();
        else {
            drawHover(lastHover);
            const root = target.getRootNode?.();
            if (root && "host" in root)
                scheduleRedraw();
        }
    };
    const positionInteractiveGlow = (target) => {
        if (target === focusedLink) {
            positionClippedGlow(target, focusGlow);
            return;
        }
        if (focusGlow.clip) {
            document.documentElement.append(glow);
            focusGlow.clip.remove();
            delete focusGlow.clip;
        }
        positionGlow(target, glow);
    };
    const drawHover = (state) => {
        if (busy || state.modifier) {
            hideGlow();
            return;
        }
        const { target, url } = state;
        if (hovered === target || (visualTarget === target && glow.style.display !== "none")) {
            if (hideTimer !== null) {
                window.clearTimeout(hideTimer);
                hideTimer = null;
            }
            hovered = target;
            glow.style.transition = prefersReducedMotion()
                ? "none"
                : "opacity 160ms cubic-bezier(.2,.75,.25,1),transform 160ms cubic-bezier(.2,.75,.25,1),box-shadow 160ms ease";
            glow.style.opacity = "1";
            glow.style.transform = "scale(1)";
            decorate(glow, url.href);
            positionInteractiveGlow(target);
            return;
        }
        if (hideTimer !== null) {
            window.clearTimeout(hideTimer);
            hideTimer = null;
        }
        if (glow.style.display !== "none" && !prefersReducedMotion() && typeof glow.animate === "function") {
            const oldGlow = glow.cloneNode(false);
            overlayElements.add(oldGlow);
            oldGlow.setAttribute("data-harvest-collection-motion-ghost", "true");
            oldGlow.style.transition = "none";
            const oldStyle = getComputedStyle(glow);
            // The fading copy retains the old clip, even when the next link is outside it.
            const oldClip = focusGlow.clip;
            if (oldClip) {
                document.documentElement.append(glow);
                delete focusGlow.clip;
            }
            (oldClip ?? document.documentElement).append(oldGlow);
            const animation = oldGlow.animate([
                { opacity: oldStyle.opacity, transform: oldStyle.transform },
                { opacity: "0", transform: "scale(.78)" },
            ], { duration: 140, easing: "cubic-bezier(.2,.75,.25,1)" });
            motion.track(oldGlow, animation, true, oldClip);
        }
        hovered = target;
        visualTarget = target;
        decorate(glow, url.href);
        positionInteractiveGlow(target);
        glow.style.display = "block";
        if (prefersReducedMotion()) {
            glow.style.transition = "none";
            glow.style.opacity = "1";
            glow.style.transform = "scale(1)";
            return;
        }
        glow.style.transition = "none";
        glow.style.opacity = "0";
        glow.style.transform = "scale(.82)";
        void glow.offsetWidth;
        glow.style.transition = "opacity 160ms cubic-bezier(.2,.75,.25,1),transform 160ms cubic-bezier(.2,.75,.25,1),box-shadow 160ms ease";
        glow.style.opacity = "1";
        glow.style.transform = "scale(1)";
    };
    const redrawHover = () => {
        if (focusedLink && focusStatus) {
            const url = focusedLink.isConnected ? resolveLinkUrl(focusedLink) : null;
            if (!url)
                onBlur();
            else {
                const label = chrome.i18n?.getMessage?.(busy ? "collectionBusy" : actionFor(url.href)) ?? "";
                if (focusStatus.textContent !== label)
                    focusStatus.textContent = label;
                if (!lastHover && !busy) {
                    drawHover({ anchor: focusedLink, target: focusedLink, url, modifier: false });
                    return;
                }
            }
        }
        if (busy) {
            hideGlow();
            return;
        }
        if (!lastHover)
            return;
        const url = resolveLinkUrl(lastHover.anchor);
        if (!url || !lastHover.anchor.isConnected || !lastHover.target.isConnected) {
            lastHover = null;
            hideGlow();
            return;
        }
        lastHover.url = url;
        drawHover(lastHover);
    };
    let redrawFrame = null;
    const scheduleRedraw = () => {
        if (redrawFrame !== null)
            return;
        redrawFrame = window.requestAnimationFrame(() => {
            redrawFrame = null;
            pruneDetachedTargets();
            redrawMarkedTargets();
            redrawHover();
            syncScrollRoots();
        });
    };
    const resizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(scheduleRedraw);
    resizeObserver?.observe(document.documentElement);
    const onResourceLoad = () => scheduleRedraw();
    document.addEventListener("load", onResourceLoad, true);
    document.addEventListener("transitionend", scheduleRedraw, true);
    document.addEventListener("animationend", scheduleRedraw, true);
    document.fonts?.addEventListener("loadingdone", scheduleRedraw);
    const onLeave = () => {
        if (lastHover && scrollRoots.size)
            scheduleRedraw();
        lastHover = null;
        hideGlow();
    };
    const onScroll = () => {
        onLeave();
        pruneDetachedTargets();
        scheduleRedraw();
    };
    // Neither href mutations nor scroll events cross shadow boundaries. Track
    // only ancestors of marked links and the current keyboard and pointer targets.
    const syncScrollRoots = () => {
        const next = new Set();
        const include = (target) => {
            for (let element = target; element;) {
                const root = element.getRootNode?.();
                const shadow = root && "host" in root ? root : null;
                if (shadow)
                    next.add(shadow);
                element = element.assignedSlot ?? element.parentElement ?? shadow?.host ?? null;
            }
        };
        for (const target of markedTargets.keys())
            include(target);
        if (focusedLink)
            include(focusedLink);
        if (lastHover)
            include(lastHover.target);
        let changed = false;
        for (const root of scrollRoots) {
            if (next.has(root))
                continue;
            root.removeEventListener("scroll", onScroll, true);
            scrollRoots.delete(root);
            changed = true;
        }
        for (const root of next) {
            if (scrollRoots.has(root))
                continue;
            root.addEventListener("scroll", onScroll, true);
            scrollRoots.add(root);
            changed = true;
        }
        if (!changed)
            return;
        // Rebind to release removed roots as well as detect moves within a marked
        // shadow tree. Every redraw still shares the existing single-frame queue.
        observer.disconnect();
        const options = { childList: true, subtree: true, attributes: true, characterData: true };
        observer.observe(document.documentElement, options);
        for (const root of scrollRoots)
            observer.observe(root, options);
    };
    const onResize = () => {
        onLeave();
        pruneDetachedTargets();
        scheduleRedraw();
    };
    const checkPage = () => {
        if (ended)
            return false;
        if (location.href === initialPage)
            return true;
        stop();
        port.disconnect();
        return false;
    };
    const onPageChange = () => { checkPage(); };
    const onPageHide = () => { stop(); port.disconnect(); };
    const onClick = (event) => {
        if (!checkPage() || !event.isTrusted)
            return;
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
            return;
        const link = findLink(event);
        if (!link)
            return;
        event.preventDefault();
        event.stopImmediatePropagation();
        hideGlow();
        if (!busy) {
            const image = event.composedPath().find((node) => node instanceof Element && node.tagName.toLowerCase() === "img");
            const target = image ?? link.anchor;
            targetAnchors.set(target, link.anchor);
            const targets = pendingClicks.get(link.url.href) ?? new Set();
            targets.add(target);
            pendingClicks.set(link.url.href, targets);
            port.postMessage({ url: link.url.href });
        }
    };
    port.onMessage.addListener(onMessage);
    const stop = () => {
        if (ended)
            return;
        ended = true;
        if (navigationTimer !== undefined)
            window.clearInterval(navigationTimer);
        navigation?.removeEventListener("currententrychange", onPageChange);
        window.removeEventListener("popstate", onPageChange);
        window.removeEventListener("hashchange", onPageChange);
        window.removeEventListener("pagehide", onPageHide);
        observer.disconnect();
        for (const root of scrollRoots)
            root.removeEventListener("scroll", onScroll, true);
        scrollRoots.clear();
        resizeObserver?.disconnect();
        document.fonts?.removeEventListener("loadingdone", scheduleRedraw);
        document.removeEventListener("click", onClick, true);
        document.removeEventListener("focusin", onFocus, true);
        document.removeEventListener("focusout", onBlur, true);
        focusStatus?.remove();
        focusStatus = null;
        focusedLink = null;
        document.removeEventListener("pointermove", onHover, true);
        document.removeEventListener("pointerout", onLeave, true);
        document.removeEventListener("scroll", onScroll, true);
        document.removeEventListener("load", onResourceLoad, true);
        document.removeEventListener("transitionend", scheduleRedraw, true);
        document.removeEventListener("animationend", scheduleRedraw, true);
        window.removeEventListener("resize", onResize);
        if (redrawFrame !== null)
            window.cancelAnimationFrame(redrawFrame);
        if (hideTimer !== null)
            window.clearTimeout(hideTimer);
        motion.cancelAll();
        for (const state of markedTargets.values())
            animateOut(state.overlay, state.clip);
        markedTargets.clear();
        pendingClicks.clear();
        analyzedLinks.clear();
        lastHover = null;
        visualTarget = null;
        animateOut(glow, focusGlow.clip);
    };
    port.onDisconnect.addListener(stop);
    navigation?.addEventListener("currententrychange", onPageChange);
    window.addEventListener("popstate", onPageChange);
    window.addEventListener("hashchange", onPageChange);
    window.addEventListener("pagehide", onPageHide);
    // Fallback for History API changes on browsers without Navigation events.
    navigationTimer = window.setInterval?.(onPageChange, 250);
    document.addEventListener("focusin", onFocus, true);
    document.addEventListener("focusout", onBlur, true);
    document.addEventListener("click", onClick, true);
    document.addEventListener("pointermove", onHover, true);
    document.addEventListener("pointerout", onLeave, true);
    document.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return true;
}
