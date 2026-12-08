'use strict';

const { readFormattedAdPayload } = require('../../helpers/FormattedAdPayload');
const { parseStringPromise } = require('xml2js');
const { assertAdTapSource } = require('../../helpers/IOSAdTapGuard');

/**
 * iOS-specific ad reading logic.
 * All methods receive selectors from the merged config (vogue.ios.json templates block)
 * so this class contains zero hardcoded strings — a new component is a new selectors object.
 *
 * Extracted from:
 *   - test/pageobjects/home.page.js  (tapAdDebugButton, tapNextAdDebugButton,
 *                                     _tapAdWhenCentred, closeAdDebugOverlay, getAdDebugText)
 *   - test/specs/ad-debug.spec.js    (parseAdDebugPayload)
 */
class IOSAdReader {

    // Inspect the current viewport without advancing the collection feed.
    async tapVisibleAdDebugButton(selectors, inspectedElements = new Set(), options = {}) {
        const { width, height } = await driver.getWindowSize();
        const inViewport = rect => rect && [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) &&
            rect.width >= 8 && rect.height >= 8 && rect.width <= 80 && rect.height <= 80 &&
            rect.x >= 0 && rect.x + rect.width <= width && rect.y >= height * (selectors.adDebugViewportTop ?? 0.2) &&
            rect.y + rect.height <= height * (selectors.adDebugViewportBottom ?? 0.82);
        const candidates = await $$(selectors.adDebugButton);
        if (selectors.requireAdPlacementContext && !candidates.length) {
            console.log('[Ad debug] No visible Ad debug button exposed in the current accessibility tree');
        }
        for (const button of candidates) {
            if (inspectedElements.has(button.elementId)) continue;
            if (!await button.isDisplayed() || !await button.isEnabled()) continue;
            if (await button.getAttribute('type') !== 'XCUIElementTypeButton' ||
                await button.getAttribute('name') !== 'Ad debug') continue;
            const rect = await driver.getElementRect(button.elementId).catch(() => null);
            if (!rect || (!selectors.requireAdPlacementContext && !inViewport(rect))) continue;
            // Flutter can move/recycle the node as a scroll settles. Never tap an
            // old rect, a card-sized container, or XCTest's inferred hit point.
            await driver.pause(250);
            const current = await driver.getElementRect(button.elementId).catch(() => null);
            if (!current || (!selectors.requireAdPlacementContext && !inViewport(current)) || ['x', 'y', 'width', 'height'].some(key => Math.abs(current[key] - rect[key]) > 1)) continue;
            if (!await button.isDisplayed() || !await button.isEnabled() ||
                await button.getAttribute('type') !== 'XCUIElementTypeButton' ||
                await button.getAttribute('name') !== 'Ad debug') continue;
            let target;
            const galleryOptions = { allowGallery: selectors.allowGalleryAdContext === true, galleryIndex: options.galleryIndex };
            try {
                target = selectors.requireAdPlacementContext
                    ? await assertAdTapSource(await driver.getPageSource(), current, { width, height }, galleryOptions)
                    : { rect: current, transformed: false };
            } catch (error) { if (error.code === 'GALLERY_TARGET_MISMATCH') continue; throw error; }
            if (!inViewport(target.rect)) {
                if (selectors.requireAdPlacementContext) console.log(`[Ad debug] Candidate outside safe viewport: ${JSON.stringify(target.rect)}`);
                // Return verified geometry to the caller so it can center this
                // control rather than continue an ordinary gallery swipe.
                options.onOutsideViewport?.(target.rect);
                continue;
            }
            const center = { x: target.rect.x + target.rect.width / 2, y: target.rect.y + target.rect.height / 2 };
            if ([...inspectedElements].some(seen => seen?.kind === 'ad-debug-position' &&
                Math.abs(seen.x - center.x) <= 8 && Math.abs(seen.y - center.y) <= 8)) continue;
            await options.beforeTap?.({ elementId: button.elementId, rect: target.rect });
            if (selectors.requireAdPlacementContext) {
                let refreshed;
                try { refreshed = await assertAdTapSource(await driver.getPageSource(), current, { width, height }, galleryOptions); }
                catch (error) { if (error.code === 'GALLERY_TARGET_MISMATCH') continue; throw error; }
                if (!inViewport(refreshed.rect) || ['x', 'y', 'width', 'height'].some(key =>
                    Math.abs(refreshed.rect[key] - target.rect[key]) > 1)) continue;
                target = refreshed;
            }
            const tap = target.transformed
                ? { x: Math.round(target.rect.x + target.rect.width / 2), y: Math.round(target.rect.y + target.rect.height / 2) }
                : { elementId: button.elementId, x: Math.round(current.width / 2), y: Math.round(current.height / 2) };
            console.log(`[Ad debug] Tapping verified button ${button.elementId}; transformed=${target.transformed}; bounds=${JSON.stringify(target.rect)}; tap=${JSON.stringify(tap)}`);
            await driver.execute('mobile: tap', tap);
            inspectedElements.add(button.elementId);
            inspectedElements.add({ kind: 'ad-debug-position', ...center });
            for (let attempt = 0; attempt < 10; attempt++) {
                if (await $(selectors.adDebugInfoHeader).isDisplayed().catch(() => false)) return true;
                await driver.pause(500);
            }
            throw new Error('Ad debug button tap did not open the debugger; stopping to avoid interacting with a model gallery');
        }
        return false;
    }

    /**
     * Scrolls the feed from its current position until the first ad debug button is
     * visible and taps it. Returns true if tapped, false if maxScrolls exhausted.
     *
     * Caller (template) is responsible for calling gestures.scrollToTop() and the
     * initial ad-load pause BEFORE calling this method.
     *
     * @param {object} selectors - config.selectors from vogue.ios.json templates block
     * @param {number} maxScrolls
     */
    async tapAdDebugButton(selectors, maxScrolls = 30) {
        const { width, height } = await driver.getWindowSize();

        for (let scroll = 0; scroll < maxScrolls; scroll++) {
            const tapped = await this._tapAdWhenCentred(selectors, width, height);
            if (tapped) return true;
            await this._moduleScroll(width, height);
        }
        return false;
    }

    /**
     * After the current overlay is closed, pushes the last ad off screen and
     * finds + taps the next ad debug button.
     * Returns true if tapped, false if maxScrolls exhausted.
     *
     * @param {object} selectors
     * @param {number} maxScrolls
     */
    async tapNextAdDebugButton(selectors, maxScrolls = 25) {
        const { width, height } = await driver.getWindowSize();

        // Push the just-closed ad off the top of the screen before searching for the next one.
        await this._moduleScroll(width, height);
        await driver.pause(500);

        for (let scroll = 0; scroll < maxScrolls; scroll++) {
            const tapped = await this._tapAdWhenCentred(selectors, width, height);
            if (tapped) return true;
            await this._moduleScroll(width, height);
        }
        return false;
    }

    /**
     * Reads the GAM debug payload from the open overlay and returns it as a
     * flat key→value map: { adUnitId, ctx_cns_version, ctx_slot_name, slot_name, ... }.
     *
     * Reads from accessibility tree StaticText — clipboard is blocked on LambdaTest
     * real devices via WDA so driver.getClipboard() is not used.
     *
     * @param {object} selectors
     * @returns {object} flat key→value payload, empty object if not readable
     */
    async readAdDebugPayload(selectors) {
        await driver.pause(2000); // overlay entrance animation
        let copyClicked = false;

        // Exercise the same mandatory workflow as a manual validation. LambdaTest
        // blocks reliable clipboard retrieval on iOS, so the payload is still read
        // from the overlay's JSON StaticText after the Copy action.
        // The iOS app has exposed this control as both "Copy debug info" and
        // "Copy debug information" across builds.  Discovery intentionally
        // uses a contains-match, so keep the framework equally tolerant while
        // still preferring the app-configured selector.
        const copySelectors = [
            selectors && selectors.copyDebugButton,
            '-ios predicate string:label CONTAINS[c] "Copy debug"',
            '-ios predicate string:name CONTAINS[c] "Copy debug"',
        ].filter(Boolean);

        for (const copySelector of [...new Set(copySelectors)]) {
            try {
                const copyBtn = await $(copySelector);
                if (await copyBtn.isExisting().catch(() => false)) {
                    await copyBtn.click();
                    await driver.pause(500);
                    copyClicked = true;
                    break;
                }
            } catch (_) {}
        }

        if (selectors.requireCopyAction && !copyClicked) {
            throw new Error('Copy debug info could not be clicked; JSON validation will not continue');
        }
        console.log(`[Ad debug] Copy action ${copyClicked ? 'completed' : 'not available'}; reading debugger values`);
        const payload = {};
        const mergeJson = value => {
            if (typeof value !== 'string' || !value.trim().startsWith('{')) return;
            Object.assign(payload, this._parsePayload(value.trim()));
        };
        // Some Flutter builds expose JSON only in label/name, with no value/text.
        for (const element of await $$(selectors.adDebugJsonText)) {
            for (const attribute of ['value', 'label', 'name']) {
                mergeJson(await element.getAttribute(attribute).catch(() => null));
            }
            mergeJson(await element.getText().catch(() => null));
        }
        if (!payload.ctx_slot_type || !payload.ctx_slot_name || !payload.adUnitId) {
            // The selector can miss split request/response nodes. Parse their
            // accessibility strings from the open overlay's current XML.
            const tree = await parseStringPromise(await driver.getPageSource());
            const walk = node => {
                if (!node || typeof node !== 'object') return;
                for (const attribute of ['value', 'label', 'name']) mergeJson(node.$?.[attribute]);
                for (const [key, value] of Object.entries(node)) {
                    if (key !== '$') (Array.isArray(value) ? value : [value]).forEach(walk);
                }
            };
            walk(tree);
            if (!payload.ctx_slot_type || !payload.ctx_slot_name || !payload.adUnitId) {
                Object.assign(payload, readFormattedAdPayload(tree));
            }
        }
        console.log(`[Ad debug] Payload source: ${payload._payloadSource || 'JSON accessibility'}; slot=${payload.ctx_slot_name || 'unreadable'}`);
        return { ...payload, _copyClicked: copyClicked,
            ...(!payload.ctx_slot_type ? { _jsonNotMatched: true } : {}) };
    }

    /**
     * Closes the ad debug overlay by tapping the Close button.
     * Returns true if closed, false if overlay was not found.
     *
     * @param {object} selectors
     */
    async closeAdDebugOverlay(selectors) {
        try {
            const el = await $(selectors.closeOverlayButton);
            if (await el.isExisting().catch(() => false)) {
                await el.click();
                await driver.pause(1000);
                return true;
            }
        } catch (_) {}
        return false;
    }

    // ── Private helpers ──────────────────────────────────────────────────────

    /**
     * Checks whether an ad debug button is in the viewport — taps it if found.
     * If not found directly, checks whether the ADVERTISEMENT label is centred on
     * screen (ad fully visible), waits up to 7.5s for the button to load, then falls
     * back to a coordinate tap derived from the label's position.
     *
     * Returns true if a button was tapped, false if no centred ad was found
     * (caller should scroll one module and retry).
     *
     * Critical behaviour confirmed from XML:
     *   - "Ad debug" button can have zero dimensions in the a11y tree — use isExisting(),
     *     not isDisplayed(), and filter by getElementRect() to confirm it's on screen.
     *   - Coordinate fallback: debug button sits ~30px above the ADVERTISEMENT label, right edge.
     */
    async _tapAdWhenCentred(selectors, width, height) {
        const centreTop    = height * 0.25;
        const centreBottom = height * 0.75;

        // Fast path: debug button already in viewport
        try {
            const allBtns = await $$(selectors.adDebugButton);
            for (const btn of allBtns) {
                try {
                    if (!await btn.isExisting().catch(() => false)) continue;
                    const r = await driver.getElementRect(btn.elementId);
                    if (r.y >= 0 && r.y < height && r.x >= 0 && r.x < width) {
                        await btn.click();
                        await driver.pause(3000);
                        return true;
                    }
                } catch (_) {}
            }
        } catch (_) {}

        // Check if ADVERTISEMENT label is centred — ad is fully visible, wait for button
        try {
            const labels = await $$(selectors.advertisementLabel);
            for (const label of labels) {
                try {
                    const labelRect = await driver.getElementRect(label.elementId);
                    if (labelRect.y < centreTop || labelRect.y > centreBottom) continue;

                    // Ad is centred — poll for the debug button (creative may still be loading)
                    for (let wait = 0; wait < 5; wait++) {
                        await driver.pause(1500);
                        const btns = await $$(selectors.adDebugButton);
                        for (const btn of btns) {
                            try {
                                const r = await driver.getElementRect(btn.elementId);
                                if (r.y >= 0 && r.y < height && r.x >= 0 && r.x < width) {
                                    await btn.click();
                                    await driver.pause(3000);
                                    return true;
                                }
                            } catch (_) {}
                        }
                    }

                    // Button never appeared — coordinate tap at the confirmed position
                    // From XML: debug button sits ~30px above ADVERTISEMENT label, right edge
                    const tapX = Math.min(labelRect.x + labelRect.width - 15, width - 15);
                    const tapY = Math.max(labelRect.y - 20, 10);
                    await driver.action('pointer')
                        .move({ x: tapX, y: tapY })
                        .down().up().perform();
                    await driver.pause(3000);
                    return true;
                } catch (_) {}
            }
        } catch (_) {}

        return false;
    }

    /**
     * Parses the GAM debug overlay JSON into a flat key→value map.
     *
     * The iOS debug overlay exposes the full GAM request/response as a nested JSON blob:
     *   { request: { adUnitId, customTargeting: {…}, customTargetingLists: {…},
     *                extras: { correlator }, requestedAdSizes, nonPersonalizedAds },
     *     response: { loadedAdSize, responseExtras: { creative_id, line_item_id }, … } }
     *
     * All fields are flattened to one level so callers can read payload.ctx_slot_name,
     * payload.adUnitId, payload['ias-kw'], payload.loadedAdSize etc. directly.
     *
     * Fallback: query-string format key=value&key=value or key=value\nkey=value.
     */
    _parsePayload(raw) {
        if (!raw) return {};
        try {
            const parsed = JSON.parse(raw);
            if (typeof parsed !== 'object' || Array.isArray(parsed)) return {};

            // Nested format: { request: {…}, response: {…} }
            if (parsed.request) {
                const req = parsed.request || {};
                const res = parsed.response || {};
                const flat = {};

                // Request top-level scalars
                if (req.adUnitId             != null) flat.adUnitId             = req.adUnitId;
                if (req.nonPersonalizedAds   != null) flat.nonPersonalizedAds   = req.nonPersonalizedAds;
                if (req.publisherProvidedId  != null) flat.publisherProvidedId  = req.publisherProvidedId;
                if (Array.isArray(req.requestedAdSizes)) flat.requestedAdSizes  = req.requestedAdSizes;
                if (Array.isArray(req.keywords)) flat.keywords = req.keywords;
                if (req.extras?.correlator   != null) flat.correlator           = req.extras.correlator;

                // All customTargeting fields (ctx_slot_name, permutive, pos, etc.)
                Object.assign(flat, req.customTargeting || {});

                // All customTargetingLists fields as arrays (ias-kw, buckets, experiments)
                Object.assign(flat, req.customTargetingLists || {});

                // Response fields
                if (res.loadedAdSize                  != null) flat.loadedAdSize                  = res.loadedAdSize;
                if (res.mediationAdapterClassName     != null) flat.mediationAdapterClassName     = res.mediationAdapterClassName;
                if (res.responseId                    != null) flat.responseId                    = res.responseId;
                if (res.responseExtras?.creative_id   != null) flat.creative_id                  = res.responseExtras.creative_id;
                if (res.responseExtras?.line_item_id  != null) flat.line_item_id                 = res.responseExtras.line_item_id;

                return flat;
            }

            // Legacy one-level nested format (pre-v12.77 or non-standard builds)
            const flat = {};
            for (const [k, v] of Object.entries(parsed)) {
                if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
                    Object.assign(flat, v);
                } else {
                    flat[k] = v;
                }
            }
            return flat;
        } catch (_) {
            // Query-string fallback: key=value&key=value or key=value\nkey=value
            const map = {};
            for (const pair of raw.split(/[&\n]+/)) {
                const idx = pair.indexOf('=');
                if (idx > 0) map[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
            }
            return map;
        }
    }

    /**
     * Scrolls the feed down by one content-module height (~300px via 55%→20% gesture).
     * Ad slots appear every 3 modules so module-sized steps catch every slot without skipping.
     * Must be called with cached width/height — avoids a getWindowSize() call per scroll.
     */
    async _moduleScroll(width, height) {
        await driver.action('pointer')
            .move({ x: Math.floor(width / 2), y: Math.floor(height * 0.55) })
            .down().pause(100)
            .move({ x: Math.floor(width / 2), y: Math.floor(height * 0.20) }, 400)
            .up().perform();
        await driver.pause(800);
    }
}

module.exports = IOSAdReader;
