'use strict';

const ExecutionLogger = require('../../reporting/ExecutionLogger');
const { CATEGORIES } = ExecutionLogger;

/**
 * Android-specific ad reading logic. Mirrors the IOSAdReader interface.
 * Confirmed on Pixel 9 / Android 15 / LambdaTest real device.
 *
 * Payload reading uses driver.getPageSource() — the debug overlay renders each
 * GAM field as a separate TextView with text="key: value", which is reliably
 * extractable from the page XML without any clipboard interaction.
 *
 * logger is injected by BaseTemplate after construction so both share one event stream.
 */
class AndroidAdReader {
    constructor() {
        /** @type {ExecutionLogger|null} set by BaseTemplate after construction */
        this.logger = null;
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
     * This intentionally performs no scrolling so placement tests can enforce
     * an exact content-to-ad cadence.
     */
    async tapVisibleAdDebugButton(selectors) {
        const { width, height } = await driver.getWindowSize();
        return (await this._tapIfVisible(selectors, height, width)) === 'tapped';
    }

    /**
     * STEP 2 — Reads ("copies") the GAM debug payload from the open "AD DEBUG INFO"
     * overlay.  Taps the "Copy debug info" button when the selector is available so
     * the automation mirrors the manual tester's workflow, then extracts key→value
     * pairs from the page source XML (TextView text="key: value" attributes).
     *
     * Returns a flat key→value map, or {} if the overlay was not detected.
     *
     * Note: getClipboard() is not used — it is unreliable on Android LambdaTest
     * real devices with WDA.  Page source XML is the stable extraction path.
     */
    async readAdDebugPayload(selectors) {
        let copyClicked = false;
        let overlayOpen = false;

        // Tap "Copy debug info" button to replicate the human-tester workflow step.
        // This also serves as a smoke-test that the overlay is fully rendered.
        // Support both labels used by current app builds: "Copy debug info"
        // and "Copy debug information". Prefer configuration, then fall back
        // to content-description/text contains selectors.
        const copySelectors = [
            selectors && selectors.copyDebugButton,
            'android=new UiSelector().descriptionContains("Copy debug")',
            'android=new UiSelector().textContains("Copy debug")',
        ].filter(Boolean);

        // Poll for the control instead of paying a fixed entrance wait on every ad.
        for (let poll = 0; poll < 6 && !copyClicked; poll++) {
            for (const copySelector of [...new Set(copySelectors)]) {
                try {
                    const copyBtn = await $(copySelector);
                    if (await copyBtn.isDisplayed().catch(() => false) ||
                        await copyBtn.isExisting().catch(() => false)) {
                        await copyBtn.click();
                        copyClicked = true;
                        break;
                    }
                } catch (_) {}
            }
            if (!copyClicked) {
                const source = await driver.getPageSource().catch(() => '');
                overlayOpen = /AD DEBUG INFO/i.test(source);
                await driver.pause(150);
            }
        }

        // Copying updates the overlay asynchronously. READ overlays expose only
        // the currently visible rows in XML, so collect every configured overlay
        // viewport before returning the payload.
        for (let poll = 0; poll < 6; poll++) {
            try {
                const source = await driver.getPageSource();
                overlayOpen = overlayOpen || /AD DEBUG INFO/i.test(source);
                const payload = this._parsePageSource(source);
                if (Object.keys(payload).length > 0) {
                    const collected = await this._collectOverlayPayload(selectors, source, payload);
                    return { ...collected, _copyClicked: copyClicked, _overlayOpen: overlayOpen };
                }
            } catch (_) {}
            if (poll < 5) await driver.pause(150);
        }
        this._logFail('READ_AD_DEBUG_PAYLOAD', '', 'Overlay opened but GAM fields could not be extracted from page source', {
            category: CATEGORIES.AD_DEBUG,
            details:  { copyClicked, overlayOpen },
        });
        return { _copyClicked: copyClicked, _overlayOpen: overlayOpen };
    }

    async _collectOverlayPayload(selectors = {}, initialSource = '', initialPayload = {}) {
        const maxScrolls = Number(selectors.adDebugPayloadMaxScrolls);
        if (!Number.isInteger(maxScrolls) || maxScrolls <= 0) return initialPayload;

        const { width, height } = await driver.getWindowSize();
        const xRatio = this._ratio(
            selectors.adDebugPayloadScrollXRatio, 0.50, 'adDebugPayloadScrollXRatio'
        );
        const startRatio = this._ratio(
            selectors.adDebugPayloadScrollStartYRatio, 0.78, 'adDebugPayloadScrollStartYRatio'
        );
        const endRatio = this._ratio(
            selectors.adDebugPayloadScrollEndYRatio, 0.35, 'adDebugPayloadScrollEndYRatio'
        );
        if (startRatio <= endRatio) {
            throw new Error(
                '[AndroidAdReader] adDebugPayloadScrollStartYRatio must exceed ' +
                'adDebugPayloadScrollEndYRatio'
            );
        }
        const durationMs = this._positiveInteger(selectors.adDebugPayloadScrollDurationMs, 400);
        const settleMs = this._positiveInteger(selectors.adDebugPayloadScrollSettleMs, 300);
        const aggregate = { ...initialPayload };
        let previousSource = initialSource;
        let stablePolls = 0;

        for (let scroll = 0; scroll < maxScrolls && stablePolls < 2; scroll++) {
            await this._performArticleScroll(
                Math.floor(width * xRatio),
                Math.floor(height * startRatio),
                Math.floor(height * endRatio),
                durationMs
            );
            await driver.pause(settleMs);
            const source = await driver.getPageSource().catch(() => '');
            if (!source || !/AD DEBUG INFO/i.test(source)) break;
            Object.assign(aggregate, this._parsePageSource(source));
            stablePolls = source === previousSource ? stablePolls + 1 : 0;
            previousSource = source;
        }
        return aggregate;
    }

    /**
     * Closes the ad debug overlay. Tries primary selector then fallback.
     * Returns true if closed, false if overlay was not found.
     */
    async closeAdDebugOverlay(selectors) {
        const candidates = [selectors.closeOverlayButton, selectors.closeOverlayButtonFallback].filter(Boolean);
        for (const sel of candidates) {
            try {
                const el = await $(sel);
                if (await el.isExisting().catch(() => false)) {
                    await el.click();
                    if (await this._waitForAdDebugOverlayClosed(selectors)) return true;
                }
            } catch (_) {}
        }
        return false;
    }

    // ── Private helpers ──────────────────────────────────────────────────────────

    async _isAdDebugOverlayOpen(selectors = {}) {
        if (selectors.adDebugInfoHeader) {
            try {
                const header = await $(selectors.adDebugInfoHeader);
                return await header.isDisplayed().catch(() => false) ||
                    await header.isExisting().catch(() => false);
            } catch (_) {}
        }
        const source = await driver.getPageSource().catch(() => '');
        return /AD DEBUG INFO/i.test(source);
    }

    async _waitForAdDebugOverlayClosed(selectors = {}) {
        const feedConfig = selectors.watchFeed || {};
        const timeoutMs = Number(feedConfig.overlayCloseTimeoutMs);
        const pollMs = Number(feedConfig.overlayClosePollMs);
        if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 ||
            !Number.isInteger(pollMs) || pollMs <= 0) {
            await driver.pause(250); // preserve the brief legacy close-settle for non-WATCH callers
            return !await this._isAdDebugOverlayOpen(selectors);
        }
        const deadline = Date.now() + timeoutMs;

        while (Date.now() < deadline) {
            if (!await this._isAdDebugOverlayOpen(selectors)) return true;
            await driver.pause(pollMs);
        }
        return !await this._isAdDebugOverlayOpen(selectors);
    }

    async _tapIfVisible(
        selectors,
        height,
        width,
        excludeLastTapped = false,
        allowPhysicalEndFallback = false
    ) {
        // Tap only after both the complete ad container and its debug icon are
        // visible, with the ad centred in the viewport. This prevents a button
        // at the bottom edge from receiving a premature tap before positioning.
        const AD_BTN_MAX_Y = height * 0.72;
        const requireCentredAd = selectors.adTapTargetCenterYRatio != null &&
            selectors.adTapCenterToleranceRatio != null;
        const targetCenterY = requireCentredAd
            ? height * this._ratio(
                selectors.adTapTargetCenterYRatio, 0.50, 'adTapTargetCenterYRatio'
            )
            : null;
        const centerTolerance = requireCentredAd
            ? height * this._ratio(
                selectors.adTapCenterToleranceRatio, 0.08, 'adTapCenterToleranceRatio'
            )
            : null;
        const safeViewportTop = selectors.adTapViewportTopRatio != null
            ? height * this._ratio(
                selectors.adTapViewportTopRatio, 0.05, 'adTapViewportTopRatio'
            )
            : 0;
        const safeViewportBottom = selectors.adTapViewportBottomRatio != null
            ? height * this._ratio(
                selectors.adTapViewportBottomRatio, 0.84, 'adTapViewportBottomRatio'
            )
            : height;
        if (safeViewportTop >= safeViewportBottom) {
            throw new Error(
                '[AndroidAdReader] adTapViewportTopRatio must be less than ' +
                'adTapViewportBottomRatio'
            );
        }
        const candidates = [selectors.adDebugButton, selectors.adDebugButtonFallback].filter(Boolean);
        const containers = selectors.adContainer
            ? await $$(selectors.adContainer).catch(() => [])
            : [];
        const containerRects = [];
        for (const container of containers) {
            const rect = await driver.getElementRect(container.elementId).catch(() => null);
            if (rect && rect.width > 0 && rect.height > 0) {
                containerRects.push({ ...rect, _elementId: container.elementId });
            }
        }
        let partialBtn = null;
        this._pendingAdRect = null;

        for (const sel of candidates) {
            try {
                const btns = await $$(sel);
                for (const btn of btns) {
                    if (!await btn.isExisting().catch(() => false)) continue;
                    const r = await driver.getElementRect(btn.elementId).catch(() => null);
                    if (!r || r.y < 0 || r.x < 0 ||
                        r.y + r.height > height || r.x + r.width > width) continue;

                    const buttonMidX = r.x + r.width / 2;
                    const buttonMidY = r.y + r.height / 2;
                    const containingContainers = containerRects.filter(container =>
                        buttonMidX >= container.x && buttonMidX <= container.x + container.width &&
                        buttonMidY >= container.y && buttonMidY <= container.y + container.height
                    );
                    let adContainer = containingContainers
                        .sort((a, b) => a.width * a.height - b.width * b.height)[0] || null;
                    if (!adContainer && selectors.adDebugToContainerMaxGapRatio != null) {
                        const maximumGap = height * this._ratio(
                            selectors.adDebugToContainerMaxGapRatio,
                            0.20,
                            'adDebugToContainerMaxGapRatio'
                        );
                        adContainer = containerRects
                            .filter(container =>
                                buttonMidX >= container.x &&
                                buttonMidX <= container.x + container.width
                            )
                            .map(container => {
                                const buttonBottom = r.y + r.height;
                                const containerBottom = container.y + container.height;
                                const gap = container.y > buttonBottom
                                    ? container.y - buttonBottom
                                    : r.y > containerBottom
                                        ? r.y - containerBottom
                                        : 0;
                                return { container, gap };
                            })
                            .filter(candidate => candidate.gap <= maximumGap)
                            .sort((a, b) => a.gap - b.gap)[0]?.container || null;
                    }
                    const adIdentity = adContainer ? adContainer._elementId : btn.elementId;

                    if (excludeLastTapped && adIdentity === this._lastTappedAdIdentity) {
                        continue;
                    }

                    if (adContainer) {
                        // A terminal footer can be fully visible on the physical
                        // device while remaining below the normal centre-safe
                        // band because there is no content after it to provide
                        // more scroll range. The fallback is enabled only after
                        // repeated unchanged container rectangles, so relax the
                        // lower centre-safe boundary to the real device viewport
                        // without allowing a genuinely clipped creative.
                        const effectiveViewportBottom = allowPhysicalEndFallback
                            ? height
                            : safeViewportBottom;
                        const fullyVisible = adContainer.y >= safeViewportTop &&
                            adContainer.y + adContainer.height <= effectiveViewportBottom;
                        const adCenterY = adContainer.y + adContainer.height / 2;
                        const centred = !requireCentredAd ||
                            Math.abs(adCenterY - targetCenterY) <= centerTolerance;
                        if (!fullyVisible || (!centred && !allowPhysicalEndFallback)) {
                            if (!partialBtn) {
                                partialBtn = { btn, r, adContainer };
                                this._pendingAdRect = adContainer;
                            }
                            continue;
                        }
                    } else if (r.y > AD_BTN_MAX_Y) {
                        if (!partialBtn) partialBtn = { btn, r };
                        continue;
                    }

                    if (adContainer || r.y <= AD_BTN_MAX_Y) {
                        await btn.click();
                        this._lastTappedAdIdentity = adIdentity;
                        await driver.pause(400);
                        return 'tapped';
                    }
                }
            } catch (_) {}
        }
        // The icon is visible but the ad container is clipped at the bottom (or
        // the container is unavailable and the icon is below the safe gate).
        // Signal the caller to use a micro-scroll rather than tapping or making
        // a full module advance.
        return partialBtn ? 'partial' : 'none';
    }

    async tapAdDebugButton(selectors, maxScrolls = 30, deadlineMs = Infinity) {
        const { width, height } = await driver.getWindowSize();
        this._lastTappedAdIdentity = null;
        const maxStalls = this._positiveInteger(selectors.maxAdScrollStalls, 3);
        let scrolls = 0;
        let stalls = 0;
        this._lastInteractionFailureReason = null;
        if (this._recordWorkflowDeadline(deadlineMs)) return false;
        while (scrolls < maxScrolls && stalls < maxStalls) {
            if (this._recordWorkflowDeadline(deadlineMs)) return false;
            const result = await this._tapIfVisible(selectors, height, width);
            if (result === 'tapped') {
                this._logPass('TAP_AD_DEBUG_BUTTON', '', { attempt: scrolls + 1 });
                return true;
            }
            if (result === 'partial') {
                await this._microScroll(width, height, selectors);
                scrolls += 1;
                continue;
            }
            const advanced = await this._moduleScroll(width, height, selectors);
            if (advanced === false) {
                stalls += 1;
                continue;
            }
            scrolls += 1;
            stalls = 0;
        }
        this._logFail('TAP_AD_DEBUG_BUTTON', '', `Ad debug button not found after ${maxScrolls} scrolls`, {
            category: CATEGORIES.LOCATOR,
            attempt:  scrolls,
            details:  { maxScrolls, stalls, selector: selectors.adDebugButton },
        });
        return false;
    }

    async tapNextAdDebugButton(selectors, maxScrolls = 25) {
        const { width, height } = await driver.getWindowSize();
        const maxStalls = this._positiveInteger(selectors.maxAdScrollStalls, 3);
        let scrolls = 0;
        let stalls = 0;
        const initialAdvance = await this._moduleScroll(width, height, selectors);
        if (initialAdvance === false) stalls += 1;
        else scrolls += 1;
        await driver.pause(500);
        while (scrolls < maxScrolls && stalls < maxStalls) {
            const result = await this._tapIfVisible(selectors, height, width, true);
            if (result === 'tapped') {
                this._logPass('TAP_NEXT_AD_DEBUG_BUTTON', '', { attempt: scrolls + 1 });
                return true;
            }
            if (result === 'partial') {
                await this._microScroll(width, height, selectors);
                scrolls += 1;
                continue;
            }
            const advanced = await this._moduleScroll(width, height, selectors);
            if (advanced === false) {
                stalls += 1;
                continue;
            }
            scrolls += 1;
            stalls = 0;
        }
        this._logFail('TAP_NEXT_AD_DEBUG_BUTTON', '', `Next ad debug button not found after ${maxScrolls} scrolls`, {
            category: CATEGORIES.LOCATOR,
            attempt:  scrolls,
            details:  { maxScrolls, stalls, selector: selectors.adDebugButton },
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
        const maxStalls = this._positiveInteger(selectors.maxAdScrollStalls, 3);
        const centeringStallMaxAttempts = this._positiveInteger(
            selectors.adCenteringStallMaxAttempts,
            3
        );
        const centeringStallTolerancePx = this._positiveInteger(
            selectors.adCenteringStallTolerancePx,
            6
        );
        let scrolls = 0;
        let stalls = 0;
        let noProgressCount = 0;
        let centeringStalls = 0;
        let previousPendingRect = null;
        this._lastInteractionFailureReason = null;
        if (this._recordWorkflowDeadline(deadlineMs)) {
            return { opened: false, reason: this.consumeLastInteractionFailureReason() };
        }

        const recordCenteringProgress = () => {
            const rect = this._pendingAdRect;
            if (!rect) {
                centeringStalls = 0;
                previousPendingRect = null;
                return;
            }
            const unchanged = previousPendingRect &&
                Math.abs(rect.x - previousPendingRect.x) <= centeringStallTolerancePx &&
                Math.abs(rect.y - previousPendingRect.y) <= centeringStallTolerancePx &&
                Math.abs(rect.width - previousPendingRect.width) <= centeringStallTolerancePx &&
                Math.abs(rect.height - previousPendingRect.height) <= centeringStallTolerancePx;
            centeringStalls = unchanged ? centeringStalls + 1 : 0;
            previousPendingRect = { ...rect };
        };

        // A footer can mount in the same viewport as the previously validated
        // mid-content ad. Inspect all visible candidates before advancing so a
        // displayed footer_1 is centred and tapped instead of being scrolled past.
        const visibleResult = await this._tapIfVisible(selectors, height, width, true);
        if (visibleResult === 'tapped') {
            this._logPass('TAP_NEXT_AD_DEBUG_BUTTON_EX', '', { attempt: 1 });
            return { opened: true, reason: 'TAPPED' };
        }
        if (visibleResult === 'partial') {
            recordCenteringProgress();
            await this._microScroll(width, height, selectors);
            scrolls++;
        } else {
            const initialAdvance = await this._moduleScroll(width, height, selectors);
            if (initialAdvance === false) { stalls++; noProgressCount++; } else scrolls++;
        }
        await driver.pause(500);

        while (scrolls < maxScrolls && stalls < maxStalls) {
            if (this._recordWorkflowDeadline(deadlineMs)) {
                return {
                    opened: false,
                    reason: this.consumeLastInteractionFailureReason(),
                };
            }
            const result = await this._tapIfVisible(selectors, height, width, true);
            if (result === 'tapped') {
                this._logPass('TAP_NEXT_AD_DEBUG_BUTTON_EX', '', { attempt: scrolls + 1 });
                return { opened: true, reason: 'TAPPED' };
            }
            if (result === 'partial') {
                recordCenteringProgress();
                noProgressCount = 0;
                if (centeringStalls >= centeringStallMaxAttempts) {
                    // At the physical article end, a fully device-visible footer
                    // creative may be unable to enter the normal centre-safe band.
                    // Re-run the same correlated-container gate against the real
                    // device viewport; creatives clipped by the screen remain
                    // ineligible.
                    const fallbackResult = await this._tapIfVisible(
                        selectors,
                        height,
                        width,
                        true,
                        true
                    );
                    if (fallbackResult === 'tapped') {
                        this._logPass('TAP_NEXT_AD_DEBUG_BUTTON_EX', '', {
                            attempt: scrolls + 1,
                            physicalEndFallback: true,
                        });
                        return { opened: true, reason: 'TAPPED' };
                    }
                }
                await this._microScroll(width, height, selectors);
                scrolls++;
                continue;
            }

            centeringStalls = 0;
            previousPendingRect = null;
            const advanced = await this._moduleScroll(width, height, selectors);
            if (advanced === false) {
                stalls++;
                noProgressCount++;
                if (noProgressCount >= maxNoProgress) {
                    this._logFail('TAP_NEXT_AD_DEBUG_BUTTON_EX', '', 'Article end detected — no scroll progress', {
                        category: CATEGORIES.LOCATOR,
                        attempt:  scrolls + 1,
                        details:  { noProgressCount, maxNoProgress },
                    });
                    return { opened: false, reason: 'ARTICLE_END' };
                }
                continue;
            }
            scrolls++;
            stalls = 0;
            noProgressCount = 0;
        }

        this._logFail('TAP_NEXT_AD_DEBUG_BUTTON_EX', '', `Next ad not found after ${maxScrolls} scrolls`, {
            category: CATEGORIES.LOCATOR,
            attempt:  scrolls,
            details:  { maxScrolls, stalls, selector: selectors.adDebugButton },
        });
        return { opened: false, reason: 'SCROLL_LIMIT' };
    }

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

    _ratio(value, fallback, name) {
        if (value === undefined || value === null) return fallback;
        const ratio = Number(value);
        if (!Number.isFinite(ratio) || ratio <= 0 || ratio >= 1) {
            throw new Error(`[AndroidAdReader] ${name} must be between 0 and 1; received ${value}`);
        }
        return ratio;
    }

    _positiveInteger(value, fallback) {
        const parsed = Number(value);
        return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
    }

    async _performArticleScroll(x, startY, endY, durationMs) {
        await driver.action('pointer')
            .move({ x, y: startY })
            .down().pause(100)
            .move({ x, y: endY, duration: durationMs })
            .up().perform();
    }

    async _moduleScroll(width, height, selectors = {}) {
        const primaryXRatio = this._ratio(
            selectors.adSearchScrollXRatio, 0.50, 'adSearchScrollXRatio'
        );
        const fallbackXRatio = this._ratio(
            selectors.adSearchFallbackScrollXRatio, 0.92, 'adSearchFallbackScrollXRatio'
        );
        const startYRatio = this._ratio(
            selectors.adSearchScrollStartYRatio, 0.55, 'adSearchScrollStartYRatio'
        );
        const endYRatio = this._ratio(
            selectors.adSearchScrollEndYRatio, 0.20, 'adSearchScrollEndYRatio'
        );
        if (startYRatio <= endYRatio) {
            throw new Error('[AndroidAdReader] adSearchScrollStartYRatio must exceed adSearchScrollEndYRatio');
        }
        const durationMs = this._positiveInteger(selectors.adSearchScrollDurationMs, 300);
        const settleMs = this._positiveInteger(selectors.adSearchScrollSettleMs, 300);
        const startY = Math.floor(height * startYRatio);
        const endY = Math.floor(height * endYRatio);
        const before = await driver.getPageSource().catch(() => '');

        await this._performArticleScroll(
            Math.floor(width * primaryXRatio), startY, endY, durationMs
        );
        await driver.pause(settleMs);

        if (!before) return true;
        const afterPrimary = await driver.getPageSource().catch(() => '');
        if (!afterPrimary || afterPrimary !== before) return true;

        // Full-width interactive article media can consume the first gesture.
        // Retry on the opposite edge and count the attempt only if the native
        // accessibility viewport actually changes.
        await this._performArticleScroll(
            Math.floor(width * fallbackXRatio), startY, endY, durationMs
        );
        await driver.pause(settleMs);
        const afterFallback = await driver.getPageSource().catch(() => '');
        return !afterFallback || afterFallback !== before;
    }

    /** Positions the pending ad at the configured viewport centre before tapping. */
    async _microScroll(width, height, selectors = {}) {
        const xRatio = this._ratio(
            selectors.adSearchScrollXRatio, 0.50, 'adSearchScrollXRatio'
        );
        const targetRatio = this._ratio(
            selectors.adTapTargetCenterYRatio, 0.50, 'adTapTargetCenterYRatio'
        );
        const durationMs = this._positiveInteger(selectors.adSearchScrollDurationMs, 300);
        const settleMs = this._positiveInteger(selectors.adSearchScrollSettleMs, 300);
        const rect = this._pendingAdRect;
        const targetY = height * targetRatio;
        const currentY = rect ? rect.y + rect.height / 2 : height * 0.60;
        const maxDelta = height * 0.35;
        const delta = Math.max(-maxDelta, Math.min(maxDelta, currentY - targetY));
        const startY = Math.floor(height * 0.50);
        const endY = Math.floor(Math.max(height * 0.10, Math.min(height * 0.90, startY - delta)));
        const x = Math.floor(width * xRatio);

        await driver.action('pointer')
            .move({ x, y: startY })
            .down().pause(80)
            .move({ x, y: endY, duration: durationMs })
            .up().perform();
        await driver.pause(settleMs);
    }

    /**
     * Extracts GAM targeting fields from Android page source XML.
     * The debug overlay renders each field as a TextView with text="key: value".
     * Only snake_case keys are kept — filters out UI labels like "Custom Targeting:".
     * Normalises slot_name → ctx_slot_name so assertions match the iOS field name.
     */
    _parsePageSource(source) {
        const payload = {};

        // Current Vogue builds can expose the complete nested payload as one
        // XML-escaped JSON attribute instead of separate "key: value" rows.
        // Parse that representation first, matching IOSAdReader's flattening.
        const decodeXml = value => String(value)
            .replace(/&quot;/g, '"')
            .replace(/&#10;|&#xA;/gi, '\n')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&amp;/g, '&');
        for (const match of source.matchAll(/(?:text|content-desc)="([^"]*)"/g)) {
            const value = decodeXml(match[1]).trim();
            const start = value.indexOf('{');
            const end = value.lastIndexOf('}');
            if (start < 0 || end <= start) continue;
            try {
                const parsed = JSON.parse(value.slice(start, end + 1));
                const flattened = this._flattenPayload(parsed);
                if (Object.keys(flattened).length > 0) return flattened;
            } catch (_) {}
        }

        for (const match of source.match(/text="([^"]+)"/g) || []) {
            const text = match.slice(6, -1);
            const colonIdx = text.indexOf(': ');
            if (colonIdx < 1 || colonIdx > 40) continue;
            const key = text.slice(0, colonIdx).trim();
            const val = text.slice(colonIdx + 2).trim();
            if (key === 'Ad Unit ID') payload.adUnitId = val;
            else if (/^[a-z][a-z0-9_]*$/.test(key)) payload[key] = val;
        }
        if (/text="Requested Ad Sizes:"/i.test(source)) {
            const sizes = [...source.matchAll(/text="(\d+)\s*x\s*(\d+)"/gi)]
                .map(match => `${match[1]}x${match[2]}`);
            if (sizes.length > 0) payload.requestedAdSizes = [...new Set(sizes)];
        }
        if (payload.slot_name && !payload.ctx_slot_name) {
            payload.ctx_slot_name = payload.slot_name;
            payload._ctxSlotNameAliased = true;
        }
        if (!payload.ctx_slot_type && payload.slot_name) {
            const slotMatch = payload.slot_name.match(/^(.+)_-?\d+$/);
            if (slotMatch) {
                payload.ctx_slot_type = slotMatch[1];
                payload._ctxSlotTypeDerived = true;
            }
        }
        return payload;
    }

    _flattenPayload(parsed) {
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
        if (parsed.request) {
            const req = parsed.request || {};
            const res = parsed.response || {};
            const flat = {};
            if (req.adUnitId != null) flat.adUnitId = req.adUnitId;
            if (req.nonPersonalizedAds != null) flat.nonPersonalizedAds = req.nonPersonalizedAds;
            if (req.publisherProvidedId != null) flat.publisherProvidedId = req.publisherProvidedId;
            if (Array.isArray(req.requestedAdSizes)) flat.requestedAdSizes = req.requestedAdSizes;
            if (req.extras?.correlator != null) flat.correlator = req.extras.correlator;
            Object.assign(flat, req.customTargeting || {});
            Object.assign(flat, req.customTargetingLists || {});
            if (res.loadedAdSize != null) flat.loadedAdSize = res.loadedAdSize;
            if (res.mediationAdapterClassName != null) flat.mediationAdapterClassName = res.mediationAdapterClassName;
            if (res.responseId != null) flat.responseId = res.responseId;
            if (res.responseExtras?.creative_id != null) flat.creative_id = res.responseExtras.creative_id;
            if (res.responseExtras?.line_item_id != null) flat.line_item_id = res.responseExtras.line_item_id;
            return flat;
        }

        const flat = {};
        for (const [key, value] of Object.entries(parsed)) {
            if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
                Object.assign(flat, value);
            } else {
                flat[key] = value;
            }
        }
        return flat;
    }
}

module.exports = AndroidAdReader;
