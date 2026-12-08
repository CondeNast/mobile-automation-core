'use strict';

const zlib = require('zlib');
const ExecutionLogger = require('../../reporting/ExecutionLogger');
const { CATEGORIES } = ExecutionLogger;

const WATCH_OVERLAY_COPY_X_RATIO = 0.735;
const WATCH_OVERLAY_CLOSE_X_RATIO = 0.86;
const WATCH_OVERLAY_HEADER_Y_RATIO = 0.162;
const DEFAULT_WDA_BUNDLE_ID = 'com.facebook.WebDriverAgentRunner.xctrunner';

/**
 * iOS-specific ad reading logic.
 * All methods receive selectors from the merged config (vogue.ios.json templates block)
 * so this class contains zero hardcoded strings — a new component is a new selectors object.
 *
 * Extracted from:
 *   - test/pageobjects/home.page.js  (tapAdDebugButton, tapNextAdDebugButton,
 *                                     _tapAdWhenCentred, closeAdDebugOverlay, getAdDebugText)
 *   - test/specs/ad-debug.spec.js    (parseAdDebugPayload)
 *
 * logger is injected by BaseTemplate after construction so both share one event stream.
 */
class IOSAdReader {
    constructor() {
        /** @type {ExecutionLogger|null} set by BaseTemplate after construction */
        this.logger = null;
        this._overlayWindowBaseline = null;
        this._watchFeedMode = false;
        this._watchVisualOverlayOpen = false;
        this._payloadDiagnostics = [];
        this._lastPayloadSourceState = '';
    }

    /** Emit a step-fail event when a logger is attached; never throws. */
    _logFail(stage, slot, reason, { error, details, attempt, category = CATEGORIES.LOCATOR } = {}) {
        if (!this.logger) return;
        const step = this.logger.stepStart({ stage, slot, category, attempt: attempt || 1 });
        this.logger.stepFail(step, { reason, error, details, category });
    }

    /** Emit a step-pass event when a logger is attached; never throws. */
    _logPass(stage, slot, { attempt } = {}) {
        if (!this.logger) return;
        const step = this.logger.stepStart({ stage, slot, category: CATEGORIES.AD_DEBUG, attempt: attempt || 1 });
        this.logger.stepPass(step);
    }

    /**
     * Taps an Ad Debug control only when its ad is already visible.
     * Unlike tapAdDebugButton(), this method never scrolls. Callers use it when
     * the number of content advances before an ad is itself under test.
     */
    async tapVisibleAdDebugButton(selectors) {
        const { width, height } = await driver.getWindowSize();
        this._watchFeedMode = true;

        // WATCH's continuously-playing Flutter feed can collapse the XCUITest
        // tree to an Application/Window shell. Preserve the pre-tap window count
        // so the native sheet can still be confirmed without its text labels.
        const beforeSource = typeof driver.getPageSource === 'function'
            ? await driver.getPageSource().catch(() => '')
            : '';
        this._overlayWindowBaseline = this._windowCountFromSource(beforeSource);
        try {
            const screenshot = await driver.takeScreenshot();
            const visualIcon = this._findWatchDebugIconInPng(screenshot, width, height);
            if (visualIcon) {
                console.log(
                    `  [iOS Ad Debug] WATCH visual icon at (${visualIcon.x}, ${visualIcon.y}); ` +
                    `pixelBounds=${JSON.stringify(visualIcon.pixelBounds)}`
                );
                await this._tapPoint(visualIcon.x, visualIcon.y);
                const visualSettleMs = Number(
                    selectors && selectors.watchFeed && selectors.watchFeed.adTapRetrySettleMs
                );
                await driver.pause(Number.isFinite(visualSettleMs) && visualSettleMs > 0
                    ? visualSettleMs
                    : 500);

                if (await this._isAdDebugOverlayOpen(selectors)) return true;

                // The native sheet can remain completely absent from WATCH XML.
                // In that state the rendered feed icon disappearing is the only
                // observable confirmation, and is the same transition verified
                // manually in locator discovery.
                const afterScreenshot = await driver.takeScreenshot();
                const iconStillVisible = this._findWatchDebugIconInPng(
                    afterScreenshot,
                    width,
                    height
                );
                if (!iconStillVisible) {
                    this._watchVisualOverlayOpen = true;
                    console.log(
                        '  [iOS Ad Debug] WATCH overlay confirmed by visual transition; ' +
                        'continuing with Copy and Close fallbacks.'
                    );
                    return true;
                }
                console.warn('  [iOS Ad Debug] WATCH icon remained visible after tap.');
                return false;
            }
            console.warn('  [iOS Ad Debug] WATCH screenshot did not contain an isolated debug icon.');
        } catch (error) {
            console.warn(`  [iOS Ad Debug] WATCH visual detection failed: ${error.message}`);
        }

        // Retain the accessibility path for builds exposing a compact control.
        return this._tapAdWhenCentred(selectors, width, height, false, true);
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
    async tapAdDebugButton(selectors, maxScrolls = 30, deadlineMs = Infinity) {
        const { width, height } = await driver.getWindowSize();
        this._lastInteractionFailureReason = null;
        if (this._recordWorkflowDeadline(deadlineMs)) return false;

        for (let scroll = 0; scroll < maxScrolls; scroll++) {
            if (this._recordWorkflowDeadline(deadlineMs)) return false;
            const tapped = await this._tapAdWhenCentred(selectors, width, height, true);
            if (tapped) {
                this._logPass('TAP_AD_DEBUG_BUTTON', '', { attempt: scroll + 1 });
                return true;
            }
            if (await this._recordUnexpectedInteraction(selectors)) return false;
            await this._moduleScroll(width, height, selectors);
        }
        this._logFail('TAP_AD_DEBUG_BUTTON', '', `Ad debug button not found after ${maxScrolls} scrolls`, {
            category: CATEGORIES.LOCATOR,
            attempt:  maxScrolls,
            details:  { maxScrolls, selector: selectors.adDebugButton },
        });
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
        await this._advancePastCurrentAd(width, height, selectors);
        await driver.pause(500);

        for (let scroll = 0; scroll < maxScrolls; scroll++) {
            const tapped = await this._tapAdWhenCentred(selectors, width, height, true);
            if (tapped) {
                this._logPass('TAP_NEXT_AD_DEBUG_BUTTON', '', { attempt: scroll + 1 });
                return true;
            }
            await this._moduleScroll(width, height, selectors);
        }
        this._logFail('TAP_NEXT_AD_DEBUG_BUTTON', '', `Next ad debug button not found after ${maxScrolls} scrolls`, {
            category: CATEGORIES.LOCATOR,
            attempt:  maxScrolls,
            details:  { maxScrolls, selector: selectors.adDebugButton },
        });
        return false;
    }

    /**
     * Like tapNextAdDebugButton but returns a structured result instead of a boolean.
     * Distinguishes between hitting the scroll limit and reaching the physical end of
     * the article (page source stopped changing for maxNoProgress consecutive scrolls).
     *
     * Returns one of:
     *   { opened: true,  reason: 'TAPPED' }
     *   { opened: false, reason: 'ARTICLE_END' }   — no more content; footer absent
     *   { opened: false, reason: 'SCROLL_LIMIT' }  — safety cap reached
     *
     * Callers must NOT change tapNextAdDebugButton — this is a separate method so
     * ListingPanelTemplate / DetailPanelTemplate keep working unchanged.
     *
     * @param {object} selectors
     * @param {number} maxScrolls
     * @param {number} maxNoProgress  consecutive no-change scrolls before ARTICLE_END
     */
    async tapNextAdDebugButtonEx(
        selectors,
        maxScrolls = 25,
        maxNoProgress = 4,
        deadlineMs = Infinity
    ) {
        const { width, height } = await driver.getWindowSize();
        this._lastInteractionFailureReason = null;
        if (this._recordWorkflowDeadline(deadlineMs)) {
            return { opened: false, reason: this.consumeLastInteractionFailureReason() };
        }

        // Always push the just-closed ad off screen before looking again.
        // Without this, the still-visible current button is reopened and the
        // same slot is incorrectly treated as the next slot.
        await this._advancePastCurrentAd(width, height, selectors);
        await driver.pause(500);

        let noProgressCount = 0;
        let lastSource = await driver.getPageSource().catch(() => '');

        for (let scroll = 0; scroll < maxScrolls; scroll++) {
            if (this._recordWorkflowDeadline(deadlineMs)) {
                return {
                    opened: false,
                    reason: this.consumeLastInteractionFailureReason(),
                };
            }
            const tapped = await this._tapAdWhenCentred(selectors, width, height, true);
            if (tapped) {
                this._logPass('TAP_NEXT_AD_DEBUG_BUTTON_EX', '', { attempt: scroll + 1 });
                return { opened: true, reason: 'TAPPED' };
            }
            if (await this._recordUnexpectedInteraction(selectors)) {
                return {
                    opened: false,
                    reason: this.consumeLastInteractionFailureReason(),
                };
            }

            await this._moduleScroll(width, height, selectors);
            await driver.pause(300);

            const currentSource = await driver.getPageSource().catch(() => '');
            if (currentSource && currentSource === lastSource) {
                noProgressCount++;
                if (noProgressCount >= maxNoProgress) {
                    this._logFail('TAP_NEXT_AD_DEBUG_BUTTON_EX', '', 'Article end detected — page source stable', {
                        category: CATEGORIES.LOCATOR,
                        attempt:  scroll + 1,
                        details:  { noProgressCount, maxNoProgress },
                    });
                    return { opened: false, reason: 'ARTICLE_END' };
                }
            } else {
                noProgressCount = 0;
                lastSource = currentSource;
            }
        }

        this._logFail('TAP_NEXT_AD_DEBUG_BUTTON_EX', '', `Next ad not found after ${maxScrolls} scrolls`, {
            category: CATEGORIES.LOCATOR,
            attempt:  maxScrolls,
            details:  { maxScrolls, selector: selectors.adDebugButton },
        });
        return { opened: false, reason: 'SCROLL_LIMIT' };
    }

    /** Returns and clears a specific interaction failure recorded by the last ad search. */
    consumeLastInteractionFailureReason() {
        const reason = this._lastInteractionFailureReason || null;
        this._lastInteractionFailureReason = null;
        return reason;
    }

    _recordWorkflowDeadline(deadlineMs) {
        if (!Number.isFinite(deadlineMs) || Date.now() < deadlineMs) return false;
        this._lastInteractionFailureReason = 'WORKFLOW_TIMEOUT';
        return true;
    }

    /** Stops scrolling when an ad-debug fallback activated an editorial save control. */
    async _recordUnexpectedInteraction(selectors = {}) {
        if (!selectors.unexpectedSavedItemMarker) return false;
        try {
            const marker = await $(selectors.unexpectedSavedItemMarker);
            const visible = await marker.isDisplayed().catch(() => false) ||
                await marker.isExisting().catch(() => false);
            if (!visible) return false;
            this._lastInteractionFailureReason = 'UNEXPECTED_ITEM_SAVED_POPUP';
            this._logFail(
                'TAP_AD_DEBUG_BUTTON',
                '',
                'Editorial save control was activated instead of Ad Debug',
                { category: CATEGORIES.LOCATOR }
            );
            return true;
        } catch (_) {
            return false;
        }
    }

    /**
     * Reads the GAM debug payload from the open overlay and returns it as a
     * flat key→value map: { adUnitId, ctx_cns_version, ctx_slot_name, slot_name, ... }.
     *
     * Reads from copied debug JSON when the provider permits clipboard access,
     * then falls back to accessibility-tree StaticText/source parsing.
     *
     * @param {object} selectors
     * @returns {object} flat key→value payload, empty object if not readable
     */
    async readAdDebugPayload(selectors, { appBundleId = '' } = {}) {
        this._payloadDiagnostics = [];
        this._lastPayloadSourceState = '';
        await driver.pause(2000); // overlay entrance animation
        let copyClicked = false;

        // Exercise the same mandatory workflow as a manual validation. Clipboard
        // access varies across LambdaTest iOS images, so all source fallbacks remain.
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
                    await driver.pause(800);
                    copyClicked = true;
                    break;
                }
            } catch (_) {}
        }

        // WATCH collapsed-tree fallback. The visible native sheet retains a
        // stable header layout even when Copy has no accessible XCUI node.
        if (this._watchFeedMode && !copyClicked && await this._isAdDebugOverlayOpen(selectors)) {
            try {
                const { width, height } = await driver.getWindowSize();
                await this._tapPoint(
                    Math.round(width * WATCH_OVERLAY_COPY_X_RATIO),
                    Math.round(height * WATCH_OVERLAY_HEADER_Y_RATIO)
                );
                copyClicked = true;
                await driver.pause(300);
            } catch (_) {}
        }

        // In WATCH mode the WDA foreground path sends Vogue to the background,
        // which dismisses the native AD DEBUG INFO sheet before the JSON/source
        // readers can extract the payload. Try the page-source and
        // mobile:source reads while the overlay is still mounted, then fall
        // through to clipboard only when those reads come up empty.
        if (copyClicked && this._watchFeedMode) {
            // Page-source (XML) attempt — works for partially-expanded trees.
            const earlyPageSource = await driver.getPageSource().catch(() => '');
            if (earlyPageSource) {
                const xmlMatch = earlyPageSource.match(/value="(\{[^"]{20,})"/) ||
                    earlyPageSource.match(/label="(\{[^"]{20,})"/);
                if (xmlMatch) {
                    const unescaped = xmlMatch[1]
                        .replace(/&quot;/g, '"')
                        .replace(/&amp;/g, '&')
                        .replace(/&lt;/g, '<')
                        .replace(/&gt;/g, '>');
                    if (unescaped.startsWith('{')) {
                        const earlyXmlParsed = this._parsePayload(unescaped);
                        if (Object.keys(earlyXmlParsed).length > 0) {
                            this._payloadDiagnostics.push('earlyXml=hit');
                            return {
                                ...earlyXmlParsed,
                                _copyClicked: copyClicked,
                                _diagnostics: this._payloadDiagnosticSummary(),
                            };
                        }
                    }
                }
                const earlyFields = this._parseOverlayFieldsFromSource(earlyPageSource);
                if (Object.keys(earlyFields).length > 0) {
                    this._payloadDiagnostics.push('earlyXmlFields=hit');
                    return {
                        ...earlyFields,
                        _copyClicked: copyClicked,
                        _diagnostics: this._payloadDiagnosticSummary(),
                    };
                }
            }
            // mobile:source (description + json) — exposes native sheet content
            // even when XCUITest compresses the standard XML to a shell tree.
            const earlyAlt = await this._readAlternativeWatchSources();
            if (Object.keys(earlyAlt).length > 0) {
                this._payloadDiagnostics.push('earlyAlt=hit');
                return {
                    ...earlyAlt,
                    _copyClicked: copyClicked,
                    _diagnostics: this._payloadDiagnosticSummary(),
                };
            }
        }

        // Prefer the copied payload when the provider exposes clipboard reads.
        // LambdaTest availability varies by real-device image, so failure falls
        // through to the accessibility/source parsing paths below.
        if (copyClicked) {
            const clipboardPayload = await this._readCopiedDebugInfo({
                appBundleId,
                foregroundSettleMs: Number(
                    selectors && selectors.watchFeed &&
                    selectors.watchFeed.clipboardForegroundSettleMs
                ),
                maxReadAttempts: Number(
                    selectors && selectors.watchFeed &&
                    selectors.watchFeed.maxAdTapAttemptsAtPosition
                ),
                pastePromptTimeoutMs: Number(
                    selectors && selectors.watchFeed &&
                    selectors.watchFeed.sourceRecoveryTimeoutMs
                ),
                pastePromptPollMs: Number(
                    selectors && selectors.watchFeed &&
                    selectors.watchFeed.sourceRecoveryPollMs
                ),
            });
            if (Object.keys(clipboardPayload).length > 0) {
                return {
                    ...clipboardPayload,
                    _copyClicked: true,
                    _diagnostics: this._payloadDiagnosticSummary(),
                };
            }
        }

        // The overlay exposes the GAM payload under a collapsible "REQUEST DETAILS"
        // section. Tap it to expand before reading JSON — without this tap the
        // section header is visible but the JSON StaticText is not.
        const tryReadJson = async () => {
            // Search by content across value/name/label. The overlay has exposed
            // the payload under different XCUI element types across app builds.
            const jsonSelectors = [
                selectors && selectors.adDebugJsonText,
                '-ios predicate string:value BEGINSWITH "{"',
                '-ios predicate string:name BEGINSWITH "{"',
                '-ios predicate string:label BEGINSWITH "{"',
                '-ios predicate string:value CONTAINS[c] "ctx_slot_name"',
                '-ios predicate string:name CONTAINS[c] "ctx_slot_name"',
                '-ios predicate string:label CONTAINS[c] "ctx_slot_name"',
            ].filter(Boolean);

            for (const jsonSelector of [...new Set(jsonSelectors)]) {
                try {
                    const elements = await $$(jsonSelector).catch(() => []);
                    for (const el of elements) {
                        const values = [
                            await el.getAttribute('value').catch(() => null),
                            await el.getAttribute('name').catch(() => null),
                            await el.getAttribute('label').catch(() => null),
                            await el.getText().catch(() => null),
                        ];
                        for (const value of values) {
                            if (!value) continue;
                            const jsonStart = value.indexOf('{');
                            if (jsonStart < 0) continue;
                            const parsed = this._parsePayload(value.slice(jsonStart));
                            if (Object.keys(parsed).length > 0) return parsed;
                        }
                    }
                } catch (_) {}
            }

            // Page-source fallback: when the accessibility tree is collapsed
            // (WATCH mode), element queries return nothing but the page source
            // XML still carries the overlay content in element attributes.
            // Extract the JSON by matching the first attribute value that is a
            // JSON object, then XML-unescape it.
            try {
                const src = await driver.getPageSource().catch(() => '');
                this._lastPayloadSourceState =
                    `xml=${src.length}B,overlay=${/AD DEBUG INFO|REQUEST DETAILS/i.test(src)},` +
                    `json=${/value="\{|label="\{/.test(src)},ctxSlot=${/ctx_slot_name/i.test(src)}`;
                if (this._watchFeedMode) {
                    console.log(`  [iOS Ad Debug] WATCH page source size: ${src.length}B` +
                        ` hasOverlay=${/AD DEBUG INFO|REQUEST DETAILS/i.test(src)}` +
                        ` hasJson=${/value="\{/.test(src) || /label="\{/.test(src)}` +
                        ` hasCtxSlot=${/ctx_slot_name/i.test(src)}`);
                }
                const xmlMatch = src.match(/value="(\{[^"]{20,})"/) ||
                    src.match(/label="(\{[^"]{20,})"/);
                if (xmlMatch) {
                    const unescaped = xmlMatch[1]
                        .replace(/&quot;/g, '"')
                        .replace(/&amp;/g, '&')
                        .replace(/&lt;/g, '<')
                        .replace(/&gt;/g, '>');
                    if (unescaped.startsWith('{')) return this._parsePayload(unescaped);
                }

                // Current GAM SDK builds expose REQUEST DETAILS as individual
                // accessibility values instead of one JSON StaticText. This is
                // the representation seen on LambdaTest real iOS devices, for
                // example `value="ctx_slot_name: mid_content_1"`.
                const visibleFields = this._parseOverlayFieldsFromSource(src);
                if (Object.keys(visibleFields).length > 0) return visibleFields;
            } catch (_) {}

            return null;
        };

        // First attempt: JSON might already be visible after Copy click.
        const firstRead = await tryReadJson();
        if (firstRead) {
            return {
                ...firstRead,
                _copyClicked: copyClicked,
                _diagnostics: this._payloadDiagnosticSummary(),
            };
        }

        // Expand "REQUEST DETAILS" (collapsed by default) and retry.
        try {
            const reqDetailsSelectors = [
                '~REQUEST DETAILS',
                '-ios predicate string:name == "REQUEST DETAILS"',
                '-ios predicate string:label == "REQUEST DETAILS"',
                '~Request Details',
                '-ios predicate string:name == "Request Details"',
            ];
            for (const sel of reqDetailsSelectors) {
                try {
                    const btn = await $(sel);
                    if (await btn.isExisting().catch(() => false)) {
                        await btn.click();
                        await driver.pause(1000);
                        break;
                    }
                } catch (_) {}
            }
        } catch (_) {}

        const secondRead = await tryReadJson();
        if (secondRead) {
            return {
                ...secondRead,
                _copyClicked: copyClicked,
                _diagnostics: this._payloadDiagnosticSummary(),
            };
        }

        // Standard XML can remain an Application/Window shell on WATCH even
        // while the native sheet is visibly populated. XCUITest also exposes
        // XCTest's internal description and JSON representations through
        // `mobile: source`; these do not depend on provider clipboard support.
        if (this._watchFeedMode) {
            const alternativePayload = await this._readAlternativeWatchSources();
            if (Object.keys(alternativePayload).length > 0) {
                return {
                    ...alternativePayload,
                    _copyClicked: copyClicked,
                    _diagnostics: this._payloadDiagnosticSummary(),
                };
            }
        }

        // Zero idle timeout is required while WATCH video plays, but it can
        // leave the newly-mounted native sheet collapsed. With the overlay
        // static (video paused), re-enable idle wait and poll until WDA fully
        // rebuilds the native accessibility tree — 300ms was not enough on
        // LambdaTest iPhone 16 Pro; poll for up to 6 seconds instead.
        if (this._watchFeedMode && typeof driver.updateSettings === 'function') {
            try {
                await driver.updateSettings({ waitForIdleTimeout: 1 });
                const treeDeadline = Date.now() + 6000;
                let recoveredRead = null;
                while (Date.now() < treeDeadline && !recoveredRead) {
                    await driver.pause(400);
                    recoveredRead = await tryReadJson();
                }
                if (recoveredRead) {
                    return {
                        ...recoveredRead,
                        _copyClicked: copyClicked,
                        _diagnostics: this._payloadDiagnosticSummary(),
                    };
                }
                console.warn('  [iOS Ad Debug] WATCH tree did not expose payload within 6 s recovery window.');
            } catch (_) {
                // Some LambdaTest device configurations reject runtime updates.
            } finally {
                await driver.updateSettings({ waitForIdleTimeout: 0 }).catch(() => {});
            }
        }

        // Last resort: confirm overlay is open even if the JSON StaticText wasn't matched.
        try {
            const header = await $(selectors.adDebugInfoHeader);
            if (await header.isExisting().catch(() => false)) {
                return {
                    _overlayOpen: true,
                    _jsonNotMatched: true,
                    _copyClicked: copyClicked,
                    _diagnostics: this._payloadDiagnosticSummary(),
                };
            }
        } catch (_) {}

        // Check page source for overlay markers when element queries return nothing.
        try {
            const src = await driver.getPageSource().catch(() => '');
            if (/AD DEBUG INFO|REQUEST DETAILS|RESPONSE DETAILS/i.test(src)) {
                return {
                    _overlayOpen: true,
                    _jsonNotMatched: true,
                    _copyClicked: copyClicked,
                    _diagnostics: this._payloadDiagnosticSummary(),
                };
            }
        } catch (_) {}

        if (await this._isAdDebugOverlayOpen(selectors)) {
            return {
                _overlayOpen: true,
                _jsonNotMatched: true,
                _copyClicked: copyClicked,
                _diagnostics: this._payloadDiagnosticSummary(),
            };
        }

        this._logFail('READ_AD_DEBUG_PAYLOAD', '', 'Overlay opened but JSON payload could not be read', {
            category: CATEGORIES.AD_DEBUG,
            details:  { copyClicked },
        });
        return { _copyClicked: copyClicked, _diagnostics: this._payloadDiagnosticSummary() };
    }

    /**
     * Closes the ad debug overlay by tapping the Close button.
     * Returns true if closed, false if overlay was not found.
     *
     * @param {object} selectors
     */
    async closeAdDebugOverlay(selectors) {
        if (!await this._isAdDebugOverlayOpen(selectors)) return true;

        // Try every known close label. A successful Appium click only means the
        // gesture was delivered; it does not prove the overlay was dismissed.
        const dismissSelectors = [
            selectors && selectors.closeOverlayButton,
            '~Dismiss',
            '-ios predicate string:name == "Dismiss"',
            '-ios predicate string:label == "Dismiss"',
            '~Close',
            '-ios predicate string:name == "Close"',
            '-ios predicate string:label == "Close"',
        ].filter(Boolean);
        for (const sel of [...new Set(dismissSelectors)]) {
            try {
                const el = await $(sel);
                if (await el.isExisting().catch(() => false)) {
                    await el.click();
                    this._watchVisualOverlayOpen = false;
                    if (await this._waitForAdDebugOverlayClosed(selectors)) return true;
                }
            } catch (_) {}
        }

        // Some article/gallery sheets expose the header but recycle the Close
        // accessibility node. Use the platform-configured header coordinate
        // before attempting a swipe dismissal.
        const closeXRatio = Number(selectors && selectors.overlayCloseXRatio);
        const headerYRatio = Number(selectors && selectors.overlayHeaderYRatio);
        if (closeXRatio > 0 && closeXRatio < 1 && headerYRatio > 0 && headerYRatio < 1) {
            try {
                const { width, height } = await driver.getWindowSize();
                await this._tapPoint(
                    Math.round(width * closeXRatio),
                    Math.round(height * headerYRatio)
                );
                this._watchVisualOverlayOpen = false;
                if (await this._waitForAdDebugOverlayClosed(selectors)) return true;
            } catch (_) {}
        }

        // WATCH collapsed-tree fallback for the visible Close header control.
        if (this._watchFeedMode) {
            try {
                const { width, height } = await driver.getWindowSize();
                await this._tapPoint(
                    Math.round(width * WATCH_OVERLAY_CLOSE_X_RATIO),
                    Math.round(height * WATCH_OVERLAY_HEADER_Y_RATIO)
                );
                this._watchVisualOverlayOpen = false;
                if (await this._waitForAdDebugOverlayClosed(selectors)) return true;
            } catch (_) {}
        }

        // Last resort: when the overlay IS visible in the page source but no
        // dismiss element is reachable (collapsed tree), swipe-down to dismiss.
        try {
            const src = await driver.getPageSource().catch(() => '');
            if (/AD DEBUG INFO|REQUEST DETAILS|RESPONSE DETAILS/i.test(src)) {
                const { width, height } = await driver.getWindowSize();
                await driver.action('pointer')
                    .move({ x: Math.floor(width / 2), y: Math.floor(height * 0.3) })
                    .down().pause(80)
                    .move({ x: Math.floor(width / 2), y: Math.floor(height * 0.8) }, 400)
                    .up().perform();
                return await this._waitForAdDebugOverlayClosed(selectors);
            }
        } catch (_) {}

        return false;
    }

    /** Returns true while the native Ad Debug sheet is still mounted. */
    async _isAdDebugOverlayOpen(selectors) {
        const probes = [
            selectors && selectors.adDebugInfoHeader,
            '~AD DEBUG INFO',
            '-ios predicate string:name == "AD DEBUG INFO"',
            '-ios predicate string:label == "AD DEBUG INFO"',
        ].filter(Boolean);

        for (const selector of [...new Set(probes)]) {
            try {
                const elements = await $$(selector).catch(() => []);
                if (elements.length > 0) return true;
            } catch (_) {}
        }

        // Element queries can return an empty result while WDA is rebuilding
        // the native tree. The page source still identifies an open sheet, so
        // it is the final authority before allowing any feed swipe.
        try {
            const source = await driver.getPageSource().catch(() => '');
            if (/AD DEBUG INFO|REQUEST DETAILS|RESPONSE DETAILS/i.test(source)) return true;
            if (this._watchFeedMode && this._watchVisualOverlayOpen) return true;
            return this._watchFeedMode && Number.isFinite(this._overlayWindowBaseline) &&
                this._windowCountFromSource(source) > this._overlayWindowBaseline;
        } catch (_) {}
        return false;
    }

    /** Waits for two consecutive absent snapshots before allowing feed scrolling. */
    async _waitForAdDebugOverlayClosed(selectors, timeoutMs = 5000) {
        const deadline = Date.now() + timeoutMs;
        let absentPolls = 0;
        while (Date.now() < deadline) {
            if (!await this._isAdDebugOverlayOpen(selectors)) {
                absentPolls++;
                if (absentPolls >= 2) return true;
            } else {
                absentPolls = 0;
            }
            await driver.pause(300);
        }
        return false;
    }

    // ── Private helpers ──────────────────────────────────────────────────────

    /** Performs a native coordinate tap through the W3C pointer action API. */
    async _tapPoint(x, y) {
        await driver.action('pointer')
            .move({ x, y })
            .down().pause(80).up().perform();
    }

    _windowCountFromSource(source) {
        return (String(source || '').match(/<XCUIElementTypeWindow\b/gi) || []).length;
    }

    _parseCopiedDebugInfo(raw) {
        if (!raw || typeof raw !== 'string') return {};
        const candidates = [raw];
        try {
            const decoded = Buffer.from(raw, 'base64').toString('utf8');
            if (decoded && decoded !== raw) candidates.push(decoded);
        } catch (_) {}

        for (const candidate of candidates) {
            const jsonStart = candidate.indexOf('{');
            if (jsonStart < 0) continue;
            const parsed = this._parsePayload(candidate.slice(jsonStart));
            if (Object.keys(parsed).length > 0) return parsed;
        }
        return {};
    }

    async _readCopiedDebugInfo({
        appBundleId = '',
        foregroundSettleMs = 500,
        maxReadAttempts = 3,
        pastePromptTimeoutMs = 7000,
        pastePromptPollMs = 250,
    } = {}) {
        const reads = [];
        if (this._watchFeedMode && typeof driver.execute === 'function') {
            reads.push({
                label: 'xpc',
                read: async () => driver.execute('mobile: getClipboard', {
                    contentType: 'plaintext',
                    mode: 'xpc',
                }),
            });
        }
        // LambdaTest's Appium 2 endpoint supports the legacy protocol route,
        // while its execute/sync proxy can reject `mobile: getClipboard` with
        // wording WebdriverIO does not recognise for its automatic fallback.
        if (typeof driver.appiumGetClipboard === 'function') {
            reads.push({
                label: 'appiumRaw',
                read: async () => driver.appiumGetClipboard('plaintext'),
            });
        }
        if (typeof driver.getClipboard === 'function') {
            reads.push({ label: 'standard', read: async () => driver.getClipboard('plaintext') });
        }
        if (reads.length === 0) this._payloadDiagnostics.push('clipboardMethods=unavailable');

        for (const { label, read } of reads) {
            try {
                const raw = await read();
                this._payloadDiagnostics.push(`${label}Clipboard=${String(raw || '').length}B`);
                const parsed = this._parseCopiedDebugInfo(raw);
                if (Object.keys(parsed).length > 0) {
                    console.log('  [iOS Ad Debug] Copied WATCH debug JSON retrieved from clipboard.');
                    return parsed;
                }
            } catch (error) {
                this._payloadDiagnostics.push(`${label}ClipboardError=${error.message}`);
            }
        }
        if (reads.length > 0) {
            console.warn('  [iOS Ad Debug] WATCH clipboard returned no readable debug JSON.');
        }

        // Apple restricts real-device clipboard access while the AUT is in the
        // foreground. Bring WDA forward only after direct/XPC reads fail, then
        // immediately restore Vogue and its video-friendly idle setting.
        if (this._watchFeedMode && appBundleId && typeof driver.execute === 'function') {
            const capabilities = driver.capabilities || {};
            const wdaBundleId = capabilities['appium:updatedWDABundleId'] ||
                capabilities.updatedWDABundleId ||
                (capabilities['lt:options'] && capabilities['lt:options'].wdaBundleId) ||
                DEFAULT_WDA_BUNDLE_ID;
            const settleMs = Number.isFinite(foregroundSettleMs) && foregroundSettleMs > 0
                ? foregroundSettleMs
                : 500;
            const readAttempts = Number.isInteger(maxReadAttempts) && maxReadAttempts > 0
                ? maxReadAttempts
                : 3;
            let wdaActivated = false;
            this._payloadDiagnostics.push(`wdaBundle=${wdaBundleId}`);
            try {
                await driver.execute('mobile: activateApp', { bundleId: wdaBundleId });
                wdaActivated = true;
                this._payloadDiagnostics.push('wdaActivated=true');
                await driver.pause(settleMs);
                const readWdaClipboard = async () => typeof driver.appiumGetClipboard === 'function'
                    ? driver.appiumGetClipboard('plaintext')
                    : typeof driver.getClipboard === 'function'
                        ? driver.getClipboard('plaintext')
                        : driver.execute('mobile: getClipboard', { contentType: 'plaintext' });

                // iOS creates the first-use paste permission alert only when
                // WDA actually reads the pasteboard. Prime once to trigger it,
                // then accept the alert before performing validation reads.
                const primed = await readWdaClipboard();
                this._payloadDiagnostics.push(
                    `wdaClipboardPrime=${String(primed || '').length}B`
                );
                const primedPayload = this._parseCopiedDebugInfo(primed);
                if (Object.keys(primedPayload).length > 0) {
                    console.log('  [iOS Ad Debug] Copied WATCH JSON read during WDA clipboard prime.');
                    return primedPayload;
                }
                await this._acceptPastePermissionIfPresent(driver, {
                    timeoutMs: pastePromptTimeoutMs,
                    pollMs: pastePromptPollMs,
                });
                for (let attempt = 1; attempt <= readAttempts; attempt++) {
                    const copied = await readWdaClipboard();
                    this._payloadDiagnostics.push(
                        `wdaClipboardAttempt${attempt}=${String(copied || '').length}B`
                    );
                    const parsed = this._parseCopiedDebugInfo(copied);
                    if (Object.keys(parsed).length > 0) {
                        console.log(
                            `  [iOS Ad Debug] Copied WATCH JSON read with WDA foregrounded ` +
                            `(attempt ${attempt}/${readAttempts}).`
                        );
                        return parsed;
                    }
                    if (attempt < readAttempts) await driver.pause(settleMs);
                }
                console.warn('  [iOS Ad Debug] WDA foreground clipboard was empty.');
            } catch (error) {
                this._payloadDiagnostics.push(`wdaClipboardError=${error.message}`);
                console.warn(`  [iOS Ad Debug] WDA foreground clipboard failed: ${error.message}`);
            } finally {
                if (wdaActivated) {
                    await driver.execute('mobile: activateApp', { bundleId: appBundleId }).catch(() => {});
                    this._payloadDiagnostics.push('appRestored=true');
                    await driver.pause(settleMs);
                    if (typeof driver.updateSettings === 'function') {
                        await driver.updateSettings({ waitForIdleTimeout: 0 }).catch(() => {});
                    }
                }
            }
        }
        return {};
    }

    /** Accepts iOS's first-use WDA paste prompt without touching unrelated alerts. */
    async _acceptPastePermissionIfPresent(
        ui = global.driver,
        { timeoutMs = 7000, pollMs = 250 } = {}
    ) {
        if (!ui) return false;
        const waitTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 7000;
        const waitPoll = Number.isFinite(pollMs) && pollMs > 0 ? pollMs : 250;
        const deadline = Date.now() + waitTimeout;
        let textUnavailableRecorded = false;

        while (Date.now() < deadline) {
            let alertText = '';
            let alertTextAvailable = false;
            if (typeof ui.getAlertText === 'function') {
                try {
                    alertText = String(await ui.getAlertText());
                    alertTextAvailable = true;
                } catch (_) {
                    if (!textUnavailableRecorded) {
                        this._payloadDiagnostics.push('pastePromptText=unavailable');
                        textUnavailableRecorded = true;
                    }
                }
            }

            // When LambdaTest exposes alert text, reject unrelated alerts. When
            // the text endpoint itself is unsupported, accepting is safe here:
            // this helper runs only after a WDA pasteboard read triggered iOS's
            // first-use paste permission prompt.
            if (alertTextAvailable && !/would like to paste from/i.test(alertText)) return false;

            try {
                if (typeof ui.acceptAlert === 'function') {
                    await ui.acceptAlert();
                    this._payloadDiagnostics.push('pastePrompt=accepted');
                    await ui.pause(300); // allow iOS to commit the paste permission choice
                    return true;
                }
            } catch (_) {}

            if (typeof ui.execute === 'function') {
                try {
                    await ui.execute('mobile: alert', { action: 'accept' });
                    this._payloadDiagnostics.push('pastePrompt=acceptedViaMobileAlert');
                    await ui.pause(300); // allow iOS to commit the paste permission choice
                    return true;
                } catch (_) {}
            }

            // LambdaTest may render the system alert without exposing it to
            // either W3C alert endpoint. Detect the light native dialog in the
            // WDA screenshot and tap its lower Allow Paste action.
            if (typeof ui.takeScreenshot === 'function' &&
                typeof ui.getWindowSize === 'function' &&
                typeof ui.action === 'function') {
                try {
                    const [{ width, height }, screenshot] = await Promise.all([
                        ui.getWindowSize(),
                        ui.takeScreenshot(),
                    ]);
                    const allowPoint = this._findPastePromptAllowPointInPng(
                        screenshot, width, height
                    );
                    if (allowPoint) {
                        await ui.action('pointer')
                            .move({ x: allowPoint.x, y: allowPoint.y })
                            .down().pause(50).up().perform();
                        this._payloadDiagnostics.push('pastePrompt=acceptedVisually');
                        await ui.pause(300); // allow iOS to commit the paste permission choice
                        return true;
                    }
                } catch (_) {}
            }

            await ui.pause(waitPoll);
        }
        this._payloadDiagnostics.push('pastePrompt=notAccepted');
        return false;
    }

    _payloadDiagnosticSummary() {
        return [...this._payloadDiagnostics, this._lastPayloadSourceState]
            .filter(Boolean)
            .join('; ');
    }

    async _readAlternativeWatchSources(ui = global.driver) {
        if (!ui || typeof ui.execute !== 'function') {
            this._payloadDiagnostics.push('alternateSource=unavailable');
            return {};
        }

        for (const format of ['description', 'json']) {
            try {
                const source = await ui.execute('mobile: source', { format });
                const serialized = typeof source === 'string' ? source : JSON.stringify(source);
                const overlay = /AD DEBUG INFO|REQUEST DETAILS|RESPONSE DETAILS/i.test(serialized);
                const ctxSlot = /ctx_slot_name/i.test(serialized);
                this._payloadDiagnostics.push(
                    `source.${format}=${serialized.length}B,overlay=${overlay},ctxSlot=${ctxSlot}`
                );
                const parsed = this._parseAlternativeWatchSource(source);
                if (Object.keys(parsed).length > 0) return parsed;
            } catch (error) {
                this._payloadDiagnostics.push(`source.${format}Error=${error.message}`);
            }
        }
        return {};
    }

    _parseAlternativeWatchSource(source) {
        const values = [];
        let nestedPayload = {};
        const visit = value => {
            if (value == null) return;
            if (typeof value === 'string') {
                values.push(value);
                const jsonStart = value.indexOf('{');
                if (jsonStart >= 0 && Object.keys(nestedPayload).length === 0) {
                    nestedPayload = this._parsePayload(value.slice(jsonStart));
                }
                return;
            }
            if (Array.isArray(value)) {
                value.forEach(visit);
                return;
            }
            if (typeof value === 'object') {
                if (value.request && Object.keys(nestedPayload).length === 0) {
                    nestedPayload = this._parsePayload(JSON.stringify(value));
                }
                Object.values(value).forEach(visit);
            }
        };
        visit(source);
        if (Object.keys(nestedPayload).length > 0) return nestedPayload;

        const joined = values.join('\n')
            .replace(/\\n/g, '\n')
            .replace(/&quot;/g, '"')
            .replace(/&amp;/g, '&');
        if (!/AD DEBUG INFO|REQUEST DETAILS|RESPONSE DETAILS/i.test(joined)) return {};

        const aliases = {
            'Ad Unit ID': 'adUnitId',
            'Publisher Provided ID': 'publisherProvidedId',
            'Non-Personalized': 'nonPersonalizedAds',
            'Response ID': 'responseId',
            'Mediation Adapter': 'mediationAdapterClassName',
            'Loaded Ad Size': 'loadedAdSize',
        };
        const fieldNames = [
            ...Object.keys(aliases),
            'slot_name', 'content_type', 'ctx_page_channel', 'ctx_template',
            'ctx_slot_name', 'ctx_slot_type', 'ctx_slot_instance',
            'env_device_type', 'pos', 'pos_instance', 'ctx_cns_version',
        ];
        const payload = {};
        for (const field of fieldNames) {
            const escaped = field.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const match = joined.match(new RegExp(
                `(?:^|[\\s,;])${escaped}\\s*[:=]\\s*["']?([^"'\\n,;}]+)`,
                'im'
            ));
            if (!match) continue;
            const key = aliases[field] || field;
            payload[key] = match[1].trim();
        }
        return payload;
    }

    _decodePng(base64Png) {
        try {
            const png = Buffer.from(base64Png, 'base64');
            if (png.subarray(1, 4).toString('ascii') !== 'PNG') return null;

            let offset = 8;
            let width = 0;
            let height = 0;
            let bitDepth = 0;
            let colorType = 0;
            const idat = [];
            while (offset + 12 <= png.length) {
                const length = png.readUInt32BE(offset);
                const type = png.subarray(offset + 4, offset + 8).toString('ascii');
                const data = png.subarray(offset + 8, offset + 8 + length);
                offset += length + 12;
                if (type === 'IHDR') {
                    width = data.readUInt32BE(0);
                    height = data.readUInt32BE(4);
                    bitDepth = data[8];
                    colorType = data[9];
                } else if (type === 'IDAT') {
                    idat.push(data);
                } else if (type === 'IEND') {
                    break;
                }
            }

            const bytesPerPixel = colorType === 6 ? 4 : (colorType === 2 ? 3 : 0);
            if (!width || !height || bitDepth !== 8 || !bytesPerPixel || !idat.length) return null;

            const inflated = zlib.inflateSync(Buffer.concat(idat));
            const stride = width * bytesPerPixel;
            const rows = [];
            let inputOffset = 0;
            let previous = Buffer.alloc(stride);
            const paeth = (a, b, c) => {
                const p = a + b - c;
                const pa = Math.abs(p - a);
                const pb = Math.abs(p - b);
                const pc = Math.abs(p - c);
                return pa <= pb && pa <= pc ? a : (pb <= pc ? b : c);
            };

            for (let y = 0; y < height; y++) {
                const filter = inflated[inputOffset++];
                const row = Buffer.from(inflated.subarray(inputOffset, inputOffset + stride));
                inputOffset += stride;
                for (let i = 0; i < stride; i++) {
                    const left = i >= bytesPerPixel ? row[i - bytesPerPixel] : 0;
                    const above = previous[i];
                    const upperLeft = i >= bytesPerPixel ? previous[i - bytesPerPixel] : 0;
                    if (filter === 1) row[i] = (row[i] + left) & 0xff;
                    else if (filter === 2) row[i] = (row[i] + above) & 0xff;
                    else if (filter === 3) row[i] = (row[i] + Math.floor((left + above) / 2)) & 0xff;
                    else if (filter === 4) row[i] = (row[i] + paeth(left, above, upperLeft)) & 0xff;
                    else if (filter !== 0) return null;
                }
                rows.push(row);
                previous = row;
            }
            return { width, height, bytesPerPixel, rows };
        } catch (_) {
            return null;
        }
    }

    /** Locates the lower Allow Paste action in the rendered iOS system dialog. */
    _findPastePromptAllowPointInPng(base64Png, logicalWidth, logicalHeight) {
        const decoded = this._decodePng(base64Png);
        if (!decoded || !logicalWidth || !logicalHeight) return null;
        const { width, height, bytesPerPixel, rows } = decoded;
        const scaleX = width / logicalWidth;
        const scaleY = height / logicalHeight;
        const minX = Math.floor(width * 0.15);
        const maxX = Math.floor(width * 0.85);
        const minY = Math.floor(height * 0.25);
        const maxY = Math.floor(height * 0.75);

        // Two-pass detection: light-mode dialogs have white backgrounds (>205),
        // dark-mode dialogs have medium-gray backgrounds (~70-120) over a dark
        // surrounding. Try the strict threshold first, then fall back to a
        // relaxed threshold that catches dark-mode iOS system alerts.
        for (const threshold of [205, 55]) {
            const requiredBright = Math.floor((maxX - minX) * 0.35);
            const brightRows = [];

            for (let y = minY; y < maxY; y++) {
                let count = 0;
                let rowMinX = maxX;
                let rowMaxX = minX;
                for (let x = minX; x < maxX; x++) {
                    const pixel = x * bytesPerPixel;
                    if (rows[y][pixel] < threshold || rows[y][pixel + 1] < threshold ||
                        rows[y][pixel + 2] < threshold) {
                        continue;
                    }
                    count++;
                    rowMinX = Math.min(rowMinX, x);
                    rowMaxX = Math.max(rowMaxX, x);
                }
                if (count >= requiredBright) brightRows.push({ y, minX: rowMinX, maxX: rowMaxX });
            }

            const clusters = [];
            for (const brightRow of brightRows) {
                let cluster = clusters[clusters.length - 1];
                if (!cluster || brightRow.y - cluster.maxY > Math.max(2, Math.round(scaleY * 2))) {
                    cluster = { ...brightRow, minY: brightRow.y, maxY: brightRow.y };
                    clusters.push(cluster);
                } else {
                    cluster.minX = Math.min(cluster.minX, brightRow.minX);
                    cluster.maxX = Math.max(cluster.maxX, brightRow.maxX);
                    cluster.maxY = brightRow.y;
                }
            }

            const dialog = clusters
                .filter(cluster => {
                    const boxWidth = (cluster.maxX - cluster.minX + 1) / scaleX;
                    const boxHeight = (cluster.maxY - cluster.minY + 1) / scaleY;
                    return boxWidth >= logicalWidth * 0.40 && boxWidth <= logicalWidth * 0.85 &&
                        boxHeight >= logicalHeight * 0.10 && boxHeight <= logicalHeight * 0.35;
                })
                .sort((a, b) => (b.maxY - b.minY) - (a.maxY - a.minY))[0];
            if (!dialog) continue;

            const dialogHeight = dialog.maxY - dialog.minY + 1;
            return {
                x: Math.round((dialog.minX + dialog.maxX) / 2 / scaleX),
                y: Math.round((dialog.maxY - dialogHeight * 0.12) / scaleY),
            };
        }
        return null;
    }

    /** Returns the logical centre of the rendered WATCH Ad Debug glyph. */
    _findWatchDebugIconInPng(base64Png, logicalWidth, logicalHeight) {
        try {
            const decoded = this._decodePng(base64Png);
            if (!decoded) return null;
            const {
                width: pngWidth,
                height: pngHeight,
                bytesPerPixel,
                rows,
            } = decoded;

            const startX = Math.floor(pngWidth * 0.90);
            const startY = Math.floor(pngHeight * 0.18);
            const endY = Math.floor(pngHeight * 0.65);
            const scaleX = pngWidth / logicalWidth;
            const scaleY = pngHeight / logicalHeight;

            // Brightness gate: scan a broader right-side column (x > 70%) to
            // count total bright pixels in the ad content region. When the
            // screen is mostly dark (video loading, black creative, or no ad
            // yet rendered), the scan area has almost no bright content and any
            // small cluster found is a stray UI element, not the debug icon.
            // Skip visual detection entirely so the caller waits and retries.
            const broadStartX = Math.floor(pngWidth * 0.70);
            let totalBrightInRegion = 0;
            for (let y = startY; y < endY; y++) {
                const row = rows[y];
                for (let x = broadStartX; x < pngWidth; x++) {
                    const pixel = x * bytesPerPixel;
                    if (row[pixel] > 210 && row[pixel + 1] > 210 && row[pixel + 2] > 210) {
                        totalBrightInRegion++;
                    }
                }
            }
            // Require at least 400 bright pixels in the broader region. A real
            // ad creative with a white/light background generates thousands; a
            // dark or unloaded frame produces near-zero.
            const minBrightPixelsForAd = 400;
            if (totalBrightInRegion < minBrightPixelsForAd) {
                console.warn(
                    `  [iOS Ad Debug] WATCH screen too dark for icon detection ` +
                    `(${totalBrightInRegion} bright pixels in region, need ${minBrightPixelsForAd}); ` +
                    'ad creative not yet rendered — skipping visual tap.'
                );
                return null;
            }

            const brightRows = [];
            for (let y = startY; y < endY; y++) {
                const row = rows[y];
                let rowMinX = pngWidth;
                let rowMaxX = -1;
                let rowBrightPixels = 0;
                for (let x = startX; x < pngWidth; x++) {
                    const pixel = x * bytesPerPixel;
                    if (row[pixel] <= 210 || row[pixel + 1] <= 210 || row[pixel + 2] <= 210) continue;
                    rowMinX = Math.min(rowMinX, x);
                    rowMaxX = Math.max(rowMaxX, x);
                    rowBrightPixels++;
                }
                if (rowBrightPixels > 0) {
                    brightRows.push({ y, minX: rowMinX, maxX: rowMaxX, brightPixels: rowBrightPixels });
                }
            }

            // Split bright rows into compact vertical clusters. This prevents a
            // white area elsewhere in the creative from expanding one global
            // bounding box and hiding the small debug glyph.
            const clusters = [];
            const maxRowGap = Math.max(2, Math.round(scaleY * 3));
            for (const brightRow of brightRows) {
                let cluster = clusters[clusters.length - 1];
                if (!cluster || brightRow.y - cluster.maxY > maxRowGap) {
                    cluster = {
                        minX: brightRow.minX,
                        maxX: brightRow.maxX,
                        minY: brightRow.y,
                        maxY: brightRow.y,
                        brightPixels: brightRow.brightPixels,
                    };
                    clusters.push(cluster);
                    continue;
                }
                cluster.minX = Math.min(cluster.minX, brightRow.minX);
                cluster.maxX = Math.max(cluster.maxX, brightRow.maxX);
                cluster.maxY = brightRow.y;
                cluster.brightPixels += brightRow.brightPixels;
            }

            const candidates = clusters.filter(cluster => {
                const boxWidth = (cluster.maxX - cluster.minX + 1) / scaleX;
                const boxHeight = (cluster.maxY - cluster.minY + 1) / scaleY;
                return cluster.brightPixels >= 50 &&
                    boxWidth >= 8 && boxWidth <= 80 &&
                    boxHeight >= 8 && boxHeight <= 80;
            });
            candidates.sort((a, b) => {
                const targetX = pngWidth * 0.95;
                const aDistance = Math.abs((a.minX + a.maxX) / 2 - targetX);
                const bDistance = Math.abs((b.minX + b.maxX) / 2 - targetX);
                return aDistance - bDistance || b.brightPixels - a.brightPixels;
            });
            const icon = candidates[0];
            if (!icon) return null;

            return {
                x: Math.round((icon.minX + icon.maxX) / 2 / scaleX),
                y: Math.round((icon.minY + icon.maxY) / 2 / scaleY),
                pixelBounds: {
                    minX: icon.minX,
                    minY: icon.minY,
                    maxX: icon.maxX,
                    maxY: icon.maxY,
                },
                brightPixels: icon.brightPixels,
            };
        } catch (_) {
            return null;
        }
    }

    /**
     * Locates the black READ article Ad Debug glyph at the extreme-right edge.
     * READ renders a dark bug icon on a light ad rail, unlike WATCH's bright
     * glyph. Connected-component and density gates deliberately reject solid
     * image regions, text, bookmarks, and expand controls. Ambiguous matches
     * return null so callers scroll instead of risking a content-image tap.
     */
    _findReadDebugIconInPng(base64Png, logicalWidth, logicalHeight) {
        try {
            const decoded = this._decodePng(base64Png);
            if (!decoded || !logicalWidth || !logicalHeight) return null;
            const {
                width: pngWidth,
                height: pngHeight,
                bytesPerPixel,
                rows,
            } = decoded;
            const scaleX = pngWidth / logicalWidth;
            const scaleY = pngHeight / logicalHeight;
            const startX = Math.floor(pngWidth * 0.90);
            const startY = Math.floor(pngHeight * 0.10);
            const endY = Math.floor(pngHeight * 0.99);
            const scanWidth = pngWidth - startX;
            const visited = new Uint8Array(scanWidth * (endY - startY));
            const joinRadius = Math.max(1, Math.round(Math.max(scaleX, scaleY) * 0.75));
            const isDark = (x, y) => {
                const pixel = x * bytesPerPixel;
                return rows[y][pixel] < 80 &&
                    rows[y][pixel + 1] < 80 &&
                    rows[y][pixel + 2] < 80;
            };
            const matches = [];

            for (let y = startY; y < endY; y++) {
                for (let x = startX; x < pngWidth; x++) {
                    const index = (y - startY) * scanWidth + x - startX;
                    if (visited[index] || !isDark(x, y)) continue;

                    const queue = [[x, y]];
                    visited[index] = 1;
                    let minX = x;
                    let maxX = x;
                    let minY = y;
                    let maxY = y;
                    let darkPixels = 0;

                    for (let cursor = 0; cursor < queue.length; cursor++) {
                        const [currentX, currentY] = queue[cursor];
                        darkPixels++;
                        minX = Math.min(minX, currentX);
                        maxX = Math.max(maxX, currentX);
                        minY = Math.min(minY, currentY);
                        maxY = Math.max(maxY, currentY);

                        for (let dy = -joinRadius; dy <= joinRadius; dy++) {
                            for (let dx = -joinRadius; dx <= joinRadius; dx++) {
                                const nextX = currentX + dx;
                                const nextY = currentY + dy;
                                if (nextX < startX || nextX >= pngWidth ||
                                    nextY < startY || nextY >= endY) continue;
                                const nextIndex = (nextY - startY) * scanWidth + nextX - startX;
                                if (visited[nextIndex] || !isDark(nextX, nextY)) continue;
                                visited[nextIndex] = 1;
                                queue.push([nextX, nextY]);
                            }
                        }
                    }

                    const pixelWidth = maxX - minX + 1;
                    const pixelHeight = maxY - minY + 1;
                    const boxWidth = pixelWidth / scaleX;
                    const boxHeight = pixelHeight / scaleY;
                    const density = darkPixels / (pixelWidth * pixelHeight);
                    const aspect = boxWidth / boxHeight;
                    const centerX = (minX + maxX) / 2 / scaleX;
                    if (boxWidth < 10 || boxWidth > 30 ||
                        boxHeight < 12 || boxHeight > 30 ||
                        aspect < 0.72 || aspect > 1.25 ||
                        density < 0.30 || density > 0.75 ||
                        centerX < logicalWidth * 0.93 ||
                        centerX > logicalWidth * 0.97) continue;

                    matches.push({
                        x: Math.round(centerX),
                        y: Math.round((minY + maxY) / 2 / scaleY),
                        pixelBounds: { minX, minY, maxX, maxY },
                        darkPixels,
                    });
                }
            }

            if (matches.length === 0) return null;
            // When multiple icons are visible (e.g. footer_1 and the previous
            // mid-content are both partially on screen), pick the topmost one —
            // that is the sequential next ad. Returning null here was causing the
            // loop to scroll past footer_1 instead of tapping it.
            matches.sort((a, b) => a.y - b.y);
            return matches[0];
        } catch (_) {
            return null;
        }
    }

    /**
     * Finds a visible compact Ad Debug control and reports success only after
     * the native sheet is observable. Wrapper-sized semantic matches are not
     * clicked because their hit points do not correspond to the rendered icon.
     */
    async _tapAdWhenCentred(
        selectors,
        width,
        height,
        centrePartialAd = false,
        locatorOnly = false
    ) {
        const screenMidY = height / 2;
        const safeBottom = height - Math.max(20, Math.floor(height * 0.03));
        const requireCentredAd = selectors.adTapTargetCenterYRatio != null &&
            selectors.adTapCenterToleranceRatio != null;
        const targetCenterY = height * this._ratio(
            selectors.adTapTargetCenterYRatio,
            0.50,
            'adTapTargetCenterYRatio'
        );
        const centerTolerance = height * this._ratio(
            selectors.adTapCenterToleranceRatio,
            0.08,
            'adTapCenterToleranceRatio'
        );

        // The debug button sits at the top-right of the ad. Reserve enough space
        // below it for the tallest configured creative before allowing a tap.
        // This prevents clicking as soon as the button enters the viewport while
        // most of the ad remains below the screen. Components without configured
        // sizes retain the legacy conservative viewport ratio.
        const configuredHeights = (selectors.expectedAdSizes || [])
            .map(size => String(size).match(/^\d+x(\d+)$/))
            .filter(Boolean)
            .map(match => Number(match[1]))
            .filter(size => Number.isFinite(size) && size > 0 && size <= height);
        const tallestConfiguredAd = configuredHeights.length > 0
            ? Math.max(...configuredHeights)
            : null;
        const AD_BTN_MAX_Y = tallestConfiguredAd
            ? Math.max(0, safeBottom - tallestConfiguredAd)
            : height * 0.72;

        const visibleAdvertisementRects = async () => {
            if (!selectors.advertisementLabel) return [];
            const labels = await $$(selectors.advertisementLabel).catch(() => []);
            const rects = [];
            for (const label of labels) {
                const rect = await driver.getElementRect(label.elementId).catch(() => null);
                if (!rect || rect.width <= 0 || rect.height <= 0) continue;
                if (rect.x < 0 || rect.x >= width || rect.y < 0 || rect.y >= height) continue;
                rects.push(rect);
            }
            return rects;
        };

        const closestViewportButton = async () => {
            const elements = await $$(selectors.adDebugButton).catch(() => []);
            // A zero-bounds Ad Debug node is not proof that its ad is visible.
            // Always resolve configured containers so visual fallback cannot
            // confuse an editorial Save glyph with the debug control.
            const containers = selectors.adContainer
                ? await $$(selectors.adContainer).catch(() => [])
                : [];
            const containerRects = [];
            for (const container of containers) {
                const rect = await driver.getElementRect(container.elementId).catch(() => null);
                if (rect && rect.width > 0 && rect.height > 0) containerRects.push(rect);
            }
            // Some READ builds expose no XCUIElementTypeCell for an ad. Their
            // ADVERTISEMENT semantic node instead spans the complete creative
            // (for example y=603, height=271 in the LambdaTest failure). Treat
            // that wrapper as the ad boundary when it contains the debug button.
            // Compact disclosure-label rects do not contain the button and
            // therefore continue through the conservative fallback below.
            const advertisementRects = await visibleAdvertisementRects();
            const adBoundaryRects = [...containerRects, ...advertisementRects];
            const candidates = [];
            let partial = null;
            let zeroBoundsButtonFound = false;
            let belowGateButton = null; // non-zero bounds but y > AD_BTN_MAX_Y
            for (const el of elements) {
                try {
                    if (!await el.isExisting().catch(() => false)) continue;
                    const r = await driver.getElementRect(el.elementId);
                    // Article-detail builds can expose every Ad Debug semantic
                    // node with a 0x0 rect, including off-screen ads. Never use
                    // element.click() for those nodes: XCTest may activate an
                    // arbitrary off-screen slot. The rendered-icon path below
                    // identifies the one control actually visible on screen.
                    if (r.width <= 0 || r.height <= 0) {
                        zeroBoundsButtonFound = true;
                        continue;
                    }
                    if (r.x < 0 || r.x >= width) continue;
                    if (r.y < 0 || r.y >= height) continue;

                    // Flutter may expose both the real Ad Debug control and a
                    // full-creative semantic wrapper under the same accessibility
                    // id. element.click() taps the matched element's hit point, so
                    // the Watch locator-only path must reject wrapper-sized matches
                    // and fall back to a coordinate tap at the icon's known position
                    // (top-right corner of the wrapper rect, inset 20pt).
                    const compactControl = r.width > 0 && r.height > 0 &&
                        r.width <= width * 0.50 && r.height <= height * 0.20;
                    if (locatorOnly && !compactControl) {
                        // Record this wrapper so the caller can attempt a coordinate tap.
                        if (!partial || r.height < (partial.r && partial.r.height || Infinity)) {
                            partial = { el, r, wrapperOnly: true };
                        }
                        continue;
                    }

                    const buttonMidY = r.y + r.height / 2;
                    const containingCells = adBoundaryRects.filter(cell =>
                        buttonMidY >= cell.y && buttonMidY <= cell.y + cell.height
                    );
                    const cell = containingCells.sort((a, b) => a.height - b.height)[0] || null;
                    if (cell) {
                        const cellBottom = cell.y + cell.height;
                        const cellCenterY = cell.y + cell.height / 2;
                        const centred = !requireCentredAd ||
                            Math.abs(cellCenterY - targetCenterY) <= centerTolerance;
                        if (cell.y < 0 || cellBottom > safeBottom || !centred) {
                            const positionDistance = Math.abs(cellCenterY - targetCenterY);
                            if (!partial || positionDistance < partial.positionDistance) {
                                partial = { el, r, cell, cellCenterY, positionDistance };
                            }
                            continue;
                        }
                        candidates.push({
                            el,
                            r,
                            cell,
                            dist: Math.abs(cell.y + cell.height / 2 - screenMidY),
                        });
                        continue;
                    }

                    // Compatibility fallback for screens whose accessibility tree
                    // does not expose a containing cell.
                    if (r.y <= AD_BTN_MAX_Y) {
                        candidates.push({ el, r, dist: Math.abs(buttonMidY - screenMidY) });
                    } else if (r.y < safeBottom) {
                        // Button is visible on screen but the full ad height won't fit
                        // above safeBottom yet. Record for micro-scroll / article-end tap.
                        if (!belowGateButton || r.y < belowGateButton.r.y) {
                            belowGateButton = { el, r };
                        }
                    }
                } catch (_) {}
            }
            candidates.sort((a, b) => a.dist - b.dist);
            return {
                candidate: candidates[0] || null,
                partial,
                zeroBoundsButtonFound,
                // Keep configured ad cells separate from ADVERTISEMENT wrappers.
                // Bounded controls may use either as their boundary, but a
                // screenshot-only glyph must be inside a real configured cell
                // when this screen supplies an adContainer selector.
                containerRects,
                belowGateButton,
            };
        };

        // Fast path: tap exactly once and wait for the overlay.
        // If the click was already delivered (overlay may open slowly), guard
        // against a second tap by checking isAdDebugOverlayOpen first.
        let unresolvedPartialCell = false;
        let lastPartialBounds = null;
        let stablePartialBoundsPolls = 0;
        for (let attempt = 0; attempt <= (centrePartialAd ? 8 : 0); attempt++) {
            try {
                const { candidate, partial, zeroBoundsButtonFound, containerRects, belowGateButton } =
                    await closestViewportButton();
                unresolvedPartialCell = Boolean(partial) && !partial.wrapperOnly;
                if (!candidate && partial && centrePartialAd && attempt < 8) {
                    if (requireCentredAd && partial.cellCenterY < targetCenterY - centerTolerance) {
                        // Searches move forward. Anything already above the
                        // middle band belongs to the previous placement.
                        return false;
                    }
                    const partialCellBottom = partial.cell.y + partial.cell.height;
                    const centredPartialCell = requireCentredAd &&
                        Math.abs(partial.cellCenterY - targetCenterY) <= centerTolerance;
                    const clippedOnlyBySafeArea = partial.cell.y >= 0 &&
                        partialCellBottom > safeBottom && partialCellBottom <= height &&
                        centredPartialCell;
                    if (!partial.wrapperOnly && clippedOnlyBySafeArea) {
                        console.log(
                            `  [iOS Ad Debug] Centred footer wrapper is clipped only by ` +
                            `the iOS safe area; clicking bounded button at ` +
                            `(${Math.round(partial.r.x + partial.r.width / 2)}, ` +
                            `${Math.round(partial.r.y + partial.r.height / 2)}).`
                        );
                        if (await this._isAdDebugOverlayOpen(selectors)) return true;
                        await partial.el.click();
                        const opened = await this._waitForAdDebugOverlay(selectors);
                        if (!opened) {
                            console.warn(
                                '  [iOS Ad Debug] Safe-area footer click did not open AD DEBUG INFO.'
                            );
                        }
                        return opened;
                    }
                    // A footer wrapper can remain clipped by the iOS safe-area
                    // inset even at the physical end of the article. If two
                    // boundary-reveal attempts leave both the real bounded
                    // Ad Debug control and its wrapper unchanged, further
                    // centering cannot help. Click the bounded accessibility
                    // element directly; never use a screenshot coordinate here.
                    const partialBounds = [
                        partial.r.x,
                        partial.r.y,
                        partial.r.width,
                        partial.r.height,
                        partial.cell.x,
                        partial.cell.y,
                        partial.cell.width,
                        partial.cell.height,
                    ].map(value => Math.round(value)).join(':');
                    if (partialBounds === lastPartialBounds) {
                        stablePartialBoundsPolls++;
                    } else {
                        lastPartialBounds = partialBounds;
                        stablePartialBoundsPolls = 0;
                    }
                    if (!partial.wrapperOnly && stablePartialBoundsPolls >= 2) {
                        console.log(
                            `  [iOS Ad Debug] Physical-end fallback after clipped wrapper ` +
                            `remained stable: clicking bounded button at ` +
                            `(${Math.round(partial.r.x + partial.r.width / 2)}, ` +
                            `${Math.round(partial.r.y + partial.r.height / 2)}).`
                        );
                        if (await this._isAdDebugOverlayOpen(selectors)) return true;
                        await partial.el.click();
                        const opened = await this._waitForAdDebugOverlay(selectors);
                        if (!opened) {
                            console.warn(
                                '  [iOS Ad Debug] Clipped-wrapper footer click did not open AD DEBUG INFO.'
                            );
                        }
                        return opened;
                    }
                    console.log(
                        `  [iOS Ad Debug] Centering complete ad ` +
                        `(${Math.round(partial.cell.y)}-${Math.round(partial.cell.y + partial.cell.height)}).`
                    );
                    await this._boundaryRevealScroll(width, height, selectors);
                    continue;
                }
                // A real bounded control is authoritative. Some article builds
                // return it alongside stale 0x0 Ad Debug semantics; entering the
                // visual fallback in that state can mistake the top-right Save
                // glyph for Ad Debug. Centre the bounded control instead and use
                // screenshot matching only when no bounded control is available.
                if (!candidate && !belowGateButton && zeroBoundsButtonFound && centrePartialAd) {
                    const screenshot = await driver.takeScreenshot().catch(() => '');
                    const visualIcon = screenshot
                        ? this._findReadDebugIconInPng(screenshot, width, height)
                        : null;
                    const containingAd = visualIcon
                        ? containerRects
                            .filter(cell => visualIcon.y >= cell.y && visualIcon.y <= cell.y + cell.height)
                            .sort((a, b) => a.height - b.height)[0] || null
                        : null;
                    const zeroBoundsVisualFallback = Boolean(
                        selectors.allowZeroBoundsVisualAdDebug && zeroBoundsButtonFound
                    );
                    const advertisementRects = visualIcon
                        ? await visibleAdvertisementRects()
                        : [];
                    const alignedAdvertisement = visualIcon
                        ? advertisementRects.find(label => {
                            const expectedIconY = label.y - 20;
                            const tolerance = Math.max(36, label.height * 2);
                            return Math.abs(visualIcon.y - expectedIconY) <= tolerance;
                        }) || null
                        : null;
                    // A rendered glyph and zero-bounds semantic node do not prove
                    // an ad is present. When this screen defines an ad container,
                    // require the glyph to be inside that real container. This
                    // prevents an aligned ARTICLE label from authorizing a tap on
                    // the editorial Save control. Screens without a container
                    // selector retain the conservative ADVERTISEMENT correlation.
                    const requiresContainerCorrelation = Boolean(selectors.adContainer);
                    const adContextConfirmed = Boolean(
                        containingAd ||
                        (!requiresContainerCorrelation && alignedAdvertisement)
                    );
                    const completeAdVisible = containingAd
                        ? containingAd.y >= 0 && containingAd.y + containingAd.height <= safeBottom
                        : Boolean(
                            alignedAdvertisement &&
                            visualIcon.y <= AD_BTN_MAX_Y
                        );
                    const estimatedAdCenterY = containingAd
                        ? containingAd.y + containingAd.height / 2
                        : visualIcon
                            ? visualIcon.y + (tallestConfiguredAd || height * 0.50) / 2
                            : null;
                    const renderedAdCentred = !requireCentredAd || (
                        estimatedAdCenterY != null &&
                        Math.abs(estimatedAdCenterY - targetCenterY) <= centerTolerance
                    );

                    if (visualIcon && !adContextConfirmed) {
                        console.warn(
                            `  [iOS Ad Debug] Rejecting uncorroborated right-edge glyph at ` +
                            `(${visualIcon.x}, ${visualIcon.y}); no visible ad cell or ` +
                            (requiresContainerCorrelation
                                ? 'configured ad container contains it.'
                                : 'ADVERTISEMENT label aligns with it.')
                        );
                    }
                    if (visualIcon && adContextConfirmed && completeAdVisible && renderedAdCentred) {
                        console.log(
                            `  [iOS Ad Debug] Complete rendered ad visible; ` +
                            `tapping visual icon at (${visualIcon.x}, ${visualIcon.y}).`
                        );
                        if (await this._isAdDebugOverlayOpen(selectors)) return true;
                        await this._tapPoint(visualIcon.x, visualIcon.y);
                        const opened = await this._waitForAdDebugOverlay(selectors);
                        if (!opened) {
                            console.warn(
                                '  [iOS Ad Debug] Visual icon tap did not open AD DEBUG INFO.'
                            );
                        }
                        return opened;
                    }
                    if (visualIcon && adContextConfirmed && requireCentredAd &&
                        estimatedAdCenterY < targetCenterY - centerTolerance) {
                        return false;
                    }
                    if (visualIcon && adContextConfirmed && attempt < 8) {
                        console.log(
                            `  [iOS Ad Debug] Rendered icon y=${visualIcon.y} is below ` +
                            `the complete-ad gate y=${Math.round(AD_BTN_MAX_Y)}; micro-scrolling.`
                        );
                        await this._boundaryRevealScroll(width, height, selectors);
                        continue;
                    }
                    // Micro-scroll attempts exhausted but the icon is still on screen.
                    // This happens at the physical end of the article (e.g. footer_1)
                    // where no further scrolling is possible. The zero-bounds semantic
                    // node confirms an ad is present; tap the visible icon directly.
                    if (visualIcon && adContextConfirmed && zeroBoundsVisualFallback &&
                            visualIcon.y < safeBottom) {
                        console.log(
                            `  [iOS Ad Debug] Physical-end fallback after centering stalled: ` +
                            `tapping icon at ` +
                            `(${visualIcon.x}, ${visualIcon.y}) (y>${Math.round(AD_BTN_MAX_Y)} ` +
                            `but no further scroll possible).`
                        );
                        if (await this._isAdDebugOverlayOpen(selectors)) return true;
                        await this._tapPoint(visualIcon.x, visualIcon.y);
                        const openedFallback = await this._waitForAdDebugOverlay(selectors);
                        if (!openedFallback) {
                            console.warn(
                                '  [iOS Ad Debug] Article-end fallback tap did not open AD DEBUG INFO.'
                            );
                        }
                        return openedFallback;
                    }
                }
                // Button found with real bounds but y > AD_BTN_MAX_Y and no cell wrapper.
                // Micro-scroll to bring it into the full-ad viewport zone.
                // After 8 attempts (article physical end) tap it directly.
                if (!candidate && belowGateButton && centrePartialAd) {
                    if (attempt < 8) {
                        console.log(
                            `  [iOS Ad Debug] Button y=${Math.round(belowGateButton.r.y)} is below ` +
                            `full-ad gate y=${Math.round(AD_BTN_MAX_Y)}; micro-scrolling (${attempt + 1}/8).`
                        );
                        await this._boundaryRevealScroll(width, height, selectors);
                        continue;
                    }
                    if (belowGateButton.r.y < safeBottom) {
                        console.log(
                            `  [iOS Ad Debug] Physical-end fallback after centering stalled: ` +
                            `tapping below-gate button at ` +
                            `(${Math.round(belowGateButton.r.x + belowGateButton.r.width / 2)}, ` +
                            `${Math.round(belowGateButton.r.y + belowGateButton.r.height / 2)}).`
                        );
                        if (await this._isAdDebugOverlayOpen(selectors)) return true;
                        await this._tapPoint(
                            Math.round(belowGateButton.r.x + belowGateButton.r.width / 2),
                            Math.round(belowGateButton.r.y + belowGateButton.r.height / 2)
                        );
                        return await this._waitForAdDebugOverlay(selectors);
                    }
                }
                if (!candidate) break;
                if (candidate.cell) {
                    console.log(
                        `  [iOS Ad Debug] Complete ad visible ` +
                        `(${Math.round(candidate.cell.y)}-${Math.round(candidate.cell.y + candidate.cell.height)}).`
                    );
                }
                // Guard: overlay may be open from a prior interaction.
                if (await this._isAdDebugOverlayOpen(selectors)) return true;
                await candidate.el.click();
                const opened = await this._waitForAdDebugOverlay(selectors);
                if (opened) return true;
                // If overlay still not open, do not fall through to ADVERTISEMENT
                // fallback which would tap the same button a second time.
                // Check once more after a short settle in case of slow animation.
                await driver.pause(500);
                if (await this._isAdDebugOverlayOpen(selectors)) return true;
                console.warn('  [iOS Ad Debug] Button click did not open AD DEBUG INFO.');
                return false;
            } catch (_) {
                break;
            }
        }

        // A known container is authoritative. Never bypass its clipped bounds
        // through the label-coordinate fallback after positioning is exhausted.
        if (unresolvedPartialCell) return false;

        // WATCH locatorOnly path: Flutter semantic rects are misaligned from the
        // visual render position on some iOS versions, so coordinate taps derived
        // from accessibility element rects land in empty space. Instead, anchor on
        // the ADVERTISEMENT label — a native UIKit element whose rect is accurate —
        // and tap at the right edge of its row where the debug icon always sits.
        if (locatorOnly) {
            if (selectors.advertisementLabel) {
                try {
                    const labels = await $$(selectors.advertisementLabel).catch(() => []);
                    for (const lbl of labels) {
                        const r = await driver.getElementRect(lbl.elementId).catch(() => null);
                        if (!r || r.y < 0 || r.y >= height) continue;
                        const tapX = width - 20;
                        const tapY = Math.round(r.y + r.height / 2);
                        console.log(`  [iOS Ad Debug] WATCH label-anchored tap at (${tapX}, ${tapY}) via ADVERTISEMENT y=${Math.round(r.y)}.`);
                        if (await this._isAdDebugOverlayOpen(selectors)) return true;
                        await driver.action('pointer')
                            .move({ x: tapX, y: tapY })
                            .down().pause(50).up().perform();
                        const opened = await this._waitForAdDebugOverlay(selectors);
                        if (opened) return true;
                        console.warn('  [iOS Ad Debug] WATCH label-anchored tap did not open overlay.');
                        return false;
                    }
                } catch (_) {}
            }
            return false;
        }

        // ADVERTISEMENT label fallback: used only when no debug button was found
        // in the viewport. Confirms the ad is visible (label centred on screen),
        // waits briefly for the button to load, then tries coordinate tap.
        // Guarded with a client-side timeout to avoid blocking on video trees.
        try {
            const centreTop    = height * 0.25;
            const centreBottom = height * 0.75;
            const labelsRaw = await Promise.race([
                $$(selectors.advertisementLabel),
                new Promise(resolve => setTimeout(() => resolve([]), 5000)),
            ]).catch(() => []);

            let centredLabel = null;
            for (const lbl of labelsRaw) {
                try {
                    const r = await driver.getElementRect(lbl.elementId);
                    const cy = r.y + r.height / 2;
                    const debugButtonY = r.y - 20;
                    if (cy >= centreTop && cy <= centreBottom &&
                        debugButtonY <= AD_BTN_MAX_Y && r.x >= 0 && r.x < width) {
                        centredLabel = { lbl, r };
                        break;
                    }
                } catch (_) {}
            }
            if (!centredLabel) return false;

            // Guard: overlay may already be open before attempting any tap here.
            if (await this._isAdDebugOverlayOpen(selectors)) return true;

            // Poll once: button may still be loading when the ad mounts.
            await driver.pause(1500);
            const delayed = await closestViewportButton();
            if (delayed.candidate) {
                if (await this._isAdDebugOverlayOpen(selectors)) return true;
                await delayed.candidate.el.click();
                const opened = await this._waitForAdDebugOverlay(selectors);
                if (!opened) console.warn('  [iOS Ad Debug] Delayed button click did not open AD DEBUG INFO.');
                return opened;
            }

            // Coordinate fallback: debug button sits ~30px above the ADVERTISEMENT
            // label's top edge, at the right edge of the ad.
            const tapX = Math.min(centredLabel.r.x + centredLabel.r.width - 15, width - 15);
            const tapY = Math.max(centredLabel.r.y - 20, 10);
            if (selectors.adContainer) {
                const containingConfiguredAd = delayed.containerRects.find(cell =>
                    tapX >= cell.x && tapX <= cell.x + cell.width &&
                    tapY >= cell.y && tapY <= cell.y + cell.height &&
                    cell.y >= 0 && cell.y + cell.height <= safeBottom
                );
                if (!containingConfiguredAd) {
                    console.warn(
                        `  [iOS Ad Debug] Rejecting label-derived coordinate (${tapX}, ${tapY}); ` +
                        'it is not inside a fully visible configured ad container.'
                    );
                    return false;
                }
            }
            await driver.action('pointer')
                .move({ x: tapX, y: tapY })
                .down().up().perform();
            const opened = await this._waitForAdDebugOverlay(selectors);
            if (!opened) console.warn('  [iOS Ad Debug] Coordinate fallback did not open AD DEBUG INFO.');
            return opened;
        } catch (_) {}

        return false;
    }

    /** A tap only succeeds when the native AD DEBUG INFO overlay is observable. */
    async _waitForAdDebugOverlay(selectors, timeoutMs = 7000) {
        const overlaySelectors = [
            selectors && selectors.adDebugInfoHeader,
            selectors && selectors.copyDebugButton,
            '-ios predicate string:label CONTAINS[c] "Copy debug"',
            '-ios predicate string:name CONTAINS[c] "Copy debug"',
        ].filter(Boolean);
        const deadline = Date.now() + timeoutMs;

        while (Date.now() < deadline) {
            // Element query path — works when the accessibility tree is fully built.
            for (const selector of [...new Set(overlaySelectors)]) {
                try {
                    const element = await $(selector);
                    if (await element.isExisting().catch(() => false)) {
                        await driver.pause(300);
                        return true;
                    }
                } catch (_) {}
            }
            // Page-source fallback — required for WATCH feed where waitForIdleTimeout:0
            // leaves the XCUITest tree collapsed (≈2 kB) so element queries return
            // nothing even while the overlay is physically on screen.
            try {
                const src = await driver.getPageSource().catch(() => '');
                if (/AD DEBUG INFO|REQUEST DETAILS|RESPONSE DETAILS/i.test(src)) {
                    await driver.pause(300);
                    return true;
                }
                if (this._watchFeedMode && Number.isFinite(this._overlayWindowBaseline) &&
                    this._windowCountFromSource(src) > this._overlayWindowBaseline) {
                    await driver.pause(300);
                    return true;
                }
            } catch (_) {}
            await driver.pause(250);
        }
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
                flat.requestedAdSizes = req.requestedAdSizes ??
                    req.requested_ad_sizes ?? req.requstedAdSizes ??
                    req['Requested Ad Sizes'];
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

                return this._canonicalizeRequestedAdSizes(flat);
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
            return this._canonicalizeRequestedAdSizes(flat);
        } catch (_) {
            // Query-string fallback: key=value&key=value or key=value\nkey=value
            const map = {};
            for (const pair of raw.split(/[&\n]+/)) {
                const idx = pair.indexOf('=');
                if (idx > 0) map[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
            }
            return this._canonicalizeRequestedAdSizes(map);
        }
    }

    /** Normalizes SDK/UI size aliases to the framework's requestedAdSizes key. */
    _canonicalizeRequestedAdSizes(payload) {
        const value = payload.requestedAdSizes ??
            payload.requested_ad_sizes ?? payload.requstedAdSizes ??
            payload['Requested Ad Sizes'];
        const entries = Array.isArray(value)
            ? value
            : typeof value === 'string'
                ? value.split(/[,;\n]+/)
                : [];
        const normalized = entries.map(entry => {
            if (entry && typeof entry === 'object' &&
                Number.isFinite(Number(entry.width)) && Number.isFinite(Number(entry.height))) {
                return `${Number(entry.width)}x${Number(entry.height)}`;
            }
            const match = String(entry || '').match(/(\d+)\s*[x×]\s*(\d+)/i);
            return match ? `${match[1]}x${match[2]}` : null;
        }).filter(Boolean);

        delete payload.requested_ad_sizes;
        delete payload.requstedAdSizes;
        delete payload['Requested Ad Sizes'];
        if (normalized.length > 0) payload.requestedAdSizes = normalized;
        else delete payload.requestedAdSizes;
        return payload;
    }

    /**
     * Parses the field-per-element representation used by the native iOS GAM
     * debug sheet. Only sources containing the Ad Debug overlay are accepted so
     * unrelated video/page labels cannot be mistaken for targeting fields.
     */
    _parseOverlayFieldsFromSource(source) {
        if (!source || !/AD DEBUG INFO|REQUEST DETAILS|RESPONSE DETAILS/i.test(source)) {
            return {};
        }

        const decodeXml = value => String(value || '')
            .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
            .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
            .replace(/&quot;/g, '"')
            .replace(/&apos;/g, "'")
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&amp;/g, '&');
        const keyAliases = {
            'Ad Unit ID': 'adUnitId',
            'Publisher Provided ID': 'publisherProvidedId',
            'Non-Personalized': 'nonPersonalizedAds',
            'Requested Ad Sizes': 'requestedAdSizes',
            requestedAdSizes: 'requestedAdSizes',
            requested_ad_sizes: 'requestedAdSizes',
            requstedAdSizes: 'requestedAdSizes',
            'Response ID': 'responseId',
            'Mediation Adapter': 'mediationAdapterClassName',
            'Loaded Ad Size': 'loadedAdSize',
        };
        const payload = {};
        const requestedAdSizes = [];
        let collectingRequestedAdSizes = false;
        const seen = new Set();
        const attributePattern = /\s(?:value|name|label)="([^"]+)"/gi;
        let match;

        while ((match = attributePattern.exec(source)) !== null) {
            const text = decodeXml(match[1]).trim();
            if (!text || seen.has(text)) continue;
            seen.add(text);

            const sizesHeader = text.match(
                /^(?:Requested Ad Sizes|requestedAdSizes|requested_ad_sizes|requstedAdSizes)\s*:?\s*(.*)$/i
            );
            if (sizesHeader) {
                collectingRequestedAdSizes = true;
                if (sizesHeader[1]) requestedAdSizes.push(sizesHeader[1]);
                continue;
            }
            if (collectingRequestedAdSizes) {
                if (/^\d+\s*[x×]\s*\d+$/i.test(text)) {
                    requestedAdSizes.push(text);
                    continue;
                }
                collectingRequestedAdSizes = false;
            }

            const separator = text.indexOf(':');
            if (separator <= 0) continue;
            const rawKey = text.slice(0, separator).trim();
            const rawValue = text.slice(separator + 1).trim();
            if (!rawKey || !rawValue) continue;

            const key = keyAliases[rawKey] || rawKey;
            payload[key] = rawValue;
        }

        if (requestedAdSizes.length > 0) payload.requestedAdSizes = requestedAdSizes;
        return this._canonicalizeRequestedAdSizes(payload);
    }

    /**
     * Scrolls the feed down by one content-module height (~300px via 55%→20% gesture).
     * Ad slots appear every 3 modules so module-sized steps catch every slot without skipping.
     * Must be called with cached width/height — avoids a getWindowSize() call per scroll.
     */
    async _moduleScroll(width, height, selectors = {}) {
        const xRatio = this._ratio(
            selectors.adSearchScrollXRatio, 0.50, 'adSearchScrollXRatio'
        );
        const startYRatio = this._ratio(
            selectors.adSearchScrollStartYRatio, 0.55, 'adSearchScrollStartYRatio'
        );
        const endYRatio = this._ratio(
            selectors.adSearchScrollEndYRatio, 0.20, 'adSearchScrollEndYRatio'
        );
        if (startYRatio <= endYRatio) {
            throw new Error('[IOSAdReader] adSearchScrollStartYRatio must exceed adSearchScrollEndYRatio');
        }
        const durationMs = this._positiveInteger(selectors.adSearchScrollDurationMs, 400);
        const settleMs = this._positiveInteger(selectors.adSearchScrollSettleMs, 800);
        await driver.action('pointer')
            .move({ x: Math.floor(width * xRatio), y: Math.floor(height * startYRatio) })
            .down().pause(100)
            .move({
                x: Math.floor(width * xRatio),
                y: Math.floor(height * endYRatio),
            }, durationMs)
            .up().perform();
        await driver.pause(settleMs);
    }

    /** Small forward-only adjustment used to move a partial ad into the middle band. */
    async _boundaryRevealScroll(width, height, selectors = {}) {
        const xRatio = this._ratio(
            selectors.adBoundaryRevealScrollXRatio,
            0.50,
            'adBoundaryRevealScrollXRatio'
        );
        const startYRatio = this._ratio(
            selectors.adBoundaryRevealScrollStartYRatio,
            0.60,
            'adBoundaryRevealScrollStartYRatio'
        );
        const endYRatio = this._ratio(
            selectors.adBoundaryRevealScrollEndYRatio,
            0.57,
            'adBoundaryRevealScrollEndYRatio'
        );
        if (startYRatio <= endYRatio) {
            throw new Error(
                '[IOSAdReader] adBoundaryRevealScrollStartYRatio must exceed ' +
                'adBoundaryRevealScrollEndYRatio'
            );
        }
        const durationMs = this._positiveInteger(selectors.adSearchScrollDurationMs, 350);
        const settleMs = this._positiveInteger(selectors.adSearchScrollSettleMs, 500);
        await driver.action('pointer')
            .move({
                x: Math.floor(width * xRatio),
                y: Math.floor(height * startYRatio),
            })
            .down().pause(100)
            .move({
                x: Math.floor(width * xRatio),
                y: Math.floor(height * endYRatio),
            }, durationMs)
            .up().perform();
        await driver.pause(settleMs);
    }

    /** Clears the previous ad once, then returns to incremental search steps. */
    async _advancePastCurrentAd(width, height, selectors = {}) {
        await this._moduleScroll(width, height, {
            ...selectors,
            adSearchScrollStartYRatio: selectors.adNextAdvanceStartYRatio,
            adSearchScrollEndYRatio: selectors.adNextAdvanceEndYRatio,
        });
    }

    _ratio(value, fallback, name) {
        if (value === undefined || value === null) return fallback;
        const ratio = Number(value);
        if (!Number.isFinite(ratio) || ratio <= 0 || ratio >= 1) {
            throw new Error(`[IOSAdReader] ${name} must be between 0 and 1; received ${value}`);
        }
        return ratio;
    }

    _positiveInteger(value, fallback) {
        const parsed = Number(value);
        return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
    }
}

module.exports = IOSAdReader;
