'use strict';

/**
 * iOS-specific gesture logic for template-level navigation.
 * Templates call these methods for screen-level scroll operations.
 * The IOSAdReader has its own internal _moduleScroll for the slot-hunting loop.
 *
 * Extracted from: test/pageobjects/home.page.js (scrollToFeedTop, moduleScroll variants)
 */
class IOSGestures {

    /**
     * Clicks the visually centred hero tab (READ) without relying on XCUITest
     * descendant order. The Vogue iOS accessibility tree assigns the same
     * dynamic article-title label to LIVE, READ, and WATCH, so geometry is the
     * only stable automation-side discriminator until the app adds tab IDs.
     */
    async selectReadTab(selectors, timeout, ui = global.driver) {
        if (!selectors || !selectors.heroContainer || !selectors.heroAllButtons) {
            throw new Error('[IOSGestures] heroContainer and heroAllButtons selectors are required');
        }

        const hero = await ui.$(selectors.heroContainer);
        await hero.waitForDisplayed({ timeout });
        const heroRect = await ui.getElementRect(hero.elementId);
        const buttons = await ui.$$(selectors.heroAllButtons);
        const candidates = [];
        const observed = [];

        for (const button of buttons) {
            const rect = await ui.getElementRect(button.elementId).catch(() => null);
            if (!rect) continue;
            observed.push(`${rect.x},${rect.y},${rect.width}x${rect.height}`);

            const centerY = rect.y + rect.height / 2;
            const insideHero = rect.x >= heroRect.x &&
                rect.x + rect.width <= heroRect.x + heroRect.width;
            const inTopBand = centerY >= heroRect.y &&
                centerY <= heroRect.y + heroRect.height * 0.15;
            const tabSized = rect.width >= heroRect.width * 0.20 &&
                rect.width <= heroRect.width * 0.40 &&
                rect.height > 0 && rect.height <= heroRect.height * 0.15;

            if (insideHero && inTopBand && tabSized) {
                const centerX = rect.x + rect.width / 2;
                const heroCenterX = heroRect.x + heroRect.width / 2;
                candidates.push({
                    button,
                    rect,
                    centerDistance: Math.abs(centerX - heroCenterX),
                });
            }
        }

        // Current Vogue hero order is LIVE / READ / WATCH. XCUITest gives all
        // three the same article-title label, so choose the tab whose centre is
        // closest to the hero centre rather than relying on node order.
        candidates.sort((a, b) => a.centerDistance - b.centerDistance);
        if (!candidates[0]) {
            throw new Error(
                `[IOSGestures] Centred READ tab not found; hero=${JSON.stringify(heroRect)}, ` +
                `buttonBounds=[${observed.join('; ')}]`
            );
        }

        await candidates[0].button.click();
        return candidates[0].rect;
    }

    /**
     * Leaves a video detail screen through its visible top-left Back control.
     * WATCH can collapse the XCUITest tree while video is playing. The working
     * flow first taps the visible top-left control by viewport position; a later
     * retry may request the native iOS edge-back gesture.
     */
    async navigateBackFromDetail(backSelector, uiOrOptions = global.driver, options = {}) {
        const secondArgIsUi = uiOrOptions && typeof uiOrOptions.$ === 'function';
        const ui = secondArgIsUi ? uiOrOptions : global.driver;
        const navigationOptions = secondArgIsUi ? options : (uiOrOptions || {});
        if (backSelector) {
            try {
                const back = await ui.$(backSelector);
                if (await back.isExisting().catch(() => false)) {
                    await back.click();
                    await ui.pause(300); // allow the iOS navigation transition to start
                    return 'selector';
                }
            } catch (_) {}
        }

        const { width, height } = await ui.getWindowSize();
        if (navigationOptions.fallback !== 'edge-swipe') {
            await ui.action('pointer')
                .move({
                    x: Math.floor(width * 0.045),
                    y: Math.floor(height * 0.103),
                })
                .down().pause(80).up().perform();
            await ui.pause(300); // allow the iOS navigation transition to start
            return 'top-left-tap';
        }

        const y = Math.floor(height / 2);
        await ui.action('pointer')
            .move({ x: 5, y })
            .down().pause(50)
            .move({ x: Math.floor(width * 0.75), y }, 400)
            .up().perform();
        await ui.pause(300); // allow the iOS navigation transition to start
        return 'edge-swipe';
    }

    /** Restores Vogue after a destination opens an external iOS surface. */
    async ensureAppForeground(bundleId, settleMs, ui = global.driver) {
        if (!bundleId) throw new Error('[IOSGestures] bundleId is required');
        const state = await ui.queryAppState(bundleId);
        if (state === 4) return false;
        await ui.activateApp(bundleId);
        await ui.pause(settleMs);
        return true;
    }

    /** Cold-restores Home when an authentication gate has no dismiss/back control. */
    async recoverHomeFromBlockedDestination(
        homeTabSelector,
        bundleId,
        settleMs,
        ui = global.driver
    ) {
        if (!homeTabSelector || !bundleId) {
            throw new Error('[IOSGestures] Home selector and bundleId are required');
        }
        await ui.terminateApp(bundleId).catch(() => false);
        await ui.activateApp(bundleId);
        await ui.pause(settleMs);
        const homeTab = await ui.$(homeTabSelector).catch(() => null);
        if (!homeTab || !await homeTab.isDisplayed().catch(() => false)) return false;
        await homeTab.click();
        await ui.pause(settleMs);
        return true;
    }

    /**
     * Resets the feed to the very top by tapping the HOME tab.
     * Uses the tab-tap gesture only — rapid physical swipes cause RN VirtualizedList
     * to recycle top cells, which unloads slots -1/0/1/2 and forces them to reload,
     * making slot 3 (still in memory) appear first and breaking slot ordering.
     *
     * @param {string} homeTabSelector - accessibility selector for the HOME tab
     */
    async scrollToTop(homeTabSelector) {
        try {
            const tab = await $(homeTabSelector);
            if (await tab.isExisting().catch(() => false)) {
                await tab.click();
                await driver.pause(2000);
            }
        } catch (_) {}
    }

    /**
     * Scrolls the visible content down by one content-module height (~300px).
     * Gesture: 55% → 20% Y in 400ms. One module-height step positions the next
     * content block into view without skipping any ad slots in the VirtualizedList.
     */
    async moduleScroll() {
        const { width, height } = await driver.getWindowSize();
        await driver.action('pointer')
            .move({ x: Math.floor(width / 2), y: Math.floor(height * 0.55) })
            .down().pause(100)
            .move({ x: Math.floor(width / 2), y: Math.floor(height * 0.20) }, 400)
            .up().perform();
        await driver.pause(800);
    }

    /** Scrolls within Home > Your Sections using the proven Runway geometry. */
    async runwayFeedScroll(options = {}, compact = false, ui = global.driver) {
        const startYRatio = Number(compact
            ? options.cardRevealStartYRatio
            : options.sectionScrollStartYRatio);
        const endYRatio = Number(compact
            ? options.cardRevealEndYRatio
            : options.sectionScrollEndYRatio);
        const durationMs = Number(options.scrollDurationMs);
        const settleMs = Number(options.scrollSettleMs);
        if (![startYRatio, endYRatio].every(value =>
            Number.isFinite(value) && value > 0 && value < 1
        ) || startYRatio <= endYRatio ||
            !Number.isInteger(durationMs) || durationMs <= 0 ||
            !Number.isInteger(settleMs) || settleMs <= 0) {
            throw new Error('[IOSGestures] Runway feed-scroll config is invalid');
        }

        const { width, height } = await ui.getWindowSize();
        const x = Math.floor(width / 2);
        await ui.action('pointer')
            .move({ x, y: Math.floor(height * startYRatio) })
            .down().pause(100)
            .move({ x, y: Math.floor(height * endYRatio), duration: durationMs })
            .up().perform();
        await ui.pause(settleMs);
    }

    async sectionFeedScroll(options = {}, compact = false, ui = global.driver) {
        return this.runwayFeedScroll(options, compact, ui);
    }

    /** Moves the Home feed toward its beginning when a selected-tab tap retains position. */
    async sectionFeedResetScroll(options = {}, ui = global.driver) {
        const startYRatio = Number(options.resetScrollStartYRatio);
        const endYRatio = Number(options.resetScrollEndYRatio);
        const durationMs = Number(options.scrollDurationMs);
        const settleMs = Number(options.scrollSettleMs);
        if (![startYRatio, endYRatio].every(value =>
            Number.isFinite(value) && value > 0 && value < 1
        ) || startYRatio >= endYRatio ||
            !Number.isInteger(durationMs) || durationMs <= 0 ||
            !Number.isInteger(settleMs) || settleMs <= 0) {
            throw new Error('[IOSGestures] Section feed-reset config is invalid');
        }

        const { width, height } = await ui.getWindowSize();
        const x = Math.floor(width / 2);
        await ui.action('pointer')
            .move({ x, y: Math.floor(height * startYRatio) })
            .down().pause(100)
            .move({ x, y: Math.floor(height * endYRatio), duration: durationMs })
            .up().perform();
        await ui.pause(settleMs);
    }

    /** Taps the centre of the editorial image area that is actually visible. */
    async tapRunwayEditorialCard(card, options = {}, ui = global.driver) {
        const topRatio = Number(options.cardViewportTopRatio);
        const bottomRatio = Number(options.cardViewportBottomRatio);
        if (![topRatio, bottomRatio].every(value =>
            Number.isFinite(value) && value >= 0 && value <= 1
        ) || topRatio >= bottomRatio) {
            throw new Error('[IOSGestures] Runway card viewport config is invalid');
        }

        const rect = await ui.getElementRect(card.elementId);
        const { height } = await ui.getWindowSize();
        const visibleTop = Math.max(rect.y, Math.floor(height * topRatio));
        const visibleBottom = Math.min(
            rect.y + rect.height,
            Math.floor(height * bottomRatio)
        );
        if (visibleBottom <= visibleTop) {
            throw new Error('[IOSGestures] Runway card has no tappable visible area');
        }
        await ui.action('pointer')
            .move({
                x: Math.floor(rect.x + rect.width / 2),
                y: Math.floor((visibleTop + visibleBottom) / 2),
            })
            .down().pause(80).up().perform();
    }

    async tapSectionEditorialCard(card, options = {}, ui = global.driver) {
        return this.tapRunwayEditorialCard(card, options, ui);
    }

    /** Micro-scrolls the outer Home feed without flinging past the anchored card section. */
    async revealHomeCard(options = {}, ui = global.driver) {
        const xRatio = Number(options.cardScrollXRatio);
        const startYRatio = Number(options.cardScrollStartYRatio);
        const endYRatio = Number(options.cardScrollEndYRatio);
        const durationMs = Number(options.cardScrollDurationMs);
        const settleMs = Number(options.cardScrollSettleMs);
        if (![xRatio, startYRatio, endYRatio].every(value =>
            Number.isFinite(value) && value > 0 && value < 1
        ) || startYRatio <= endYRatio ||
            !Number.isInteger(durationMs) || durationMs <= 0 ||
            !Number.isInteger(settleMs) || settleMs <= 0) {
            throw new Error('[IOSGestures] Selected for You card-scroll config is invalid');
        }

        const { width, height } = await ui.getWindowSize();
        const x = Math.floor(width * xRatio);
        await ui.action('pointer')
            .move({ x, y: Math.floor(height * startYRatio) })
            .down().pause(100) // lets iOS attach the micro-drag to the outer Home ScrollView
            .move({ x, y: Math.floor(height * endYRatio) }, durationMs)
            .up().perform();
        await ui.pause(settleMs);
    }

    /** Returns a stable editorial identity for a Selected for You image. */
    async selectedForYouCardIdentity(card) {
        for (const attribute of ['name', 'label', 'value']) {
            const value = await card.getAttribute(attribute).catch(() => '');
            if (value) return `${attribute}:${value}`;
        }
        return `element:${card.elementId}`;
    }

    /** Moves the horizontal Selected for You carousel by one bounded page. */
    async moveSelectedForYouCarousel(options = {}, direction, ui = global.driver) {
        return this._moveSelectedForYouCarousel(options, direction, ui, 'IOSGestures');
    }

    /** Slowly centres a partially visible carousel card without a page-fling. */
    async adjustSelectedForYouCarouselCard(options = {}, ui = global.driver) {
        const durationMs = Number(options.cardCarouselAdjustDurationMs);
        const settleMs = Number(options.cardCarouselAdjustSettleMs);
        const stepRatio = Number(options.cardCarouselAdjustStepRatio);
        const startXRatio = Number(options.cardCarouselStartXRatio);
        const endXRatio = Number(options.cardCarouselEndXRatio);
        const cardRect = options.cardRect;
        const targetRect = options.targetRect;
        if (![startXRatio, endXRatio, stepRatio].every(value =>
            Number.isFinite(value) && value > 0 && value < 1
        ) || startXRatio <= endXRatio || stepRatio > 0.25 ||
            !Number.isInteger(durationMs) || durationMs <= 0 ||
            !Number.isInteger(settleMs) || settleMs <= 0 ||
            !cardRect || !Number.isFinite(cardRect.y) || !Number.isFinite(cardRect.height) ||
            !targetRect || !Number.isFinite(targetRect.x) ||
            !Number.isFinite(targetRect.width) || targetRect.width <= 0) {
            throw new Error('[IOSGestures] Selected for You card-adjust config is invalid');
        }

        const { width, height } = await ui.getWindowSize();
        const visibleLeft = Math.max(0, targetRect.x);
        const visibleRight = Math.min(width, targetRect.x + targetRect.width);
        const fullyVisible = targetRect.x >= 0 &&
            targetRect.x + targetRect.width <= width;
        if (fullyVisible || visibleRight <= visibleLeft) return false;

        const desiredX = Math.round((width - targetRect.width) / 2);
        const requestedDelta = desiredX - targetRect.x;
        const movingLeft = requestedDelta < 0;
        const maximumStep = Math.max(1, Math.floor(width * stepRatio));
        const boundedDelta = Math.sign(requestedDelta) * Math.min(
            Math.abs(requestedDelta),
            maximumStep
        );
        const startX = Math.floor(width * (movingLeft ? startXRatio : endXRatio));
        const unclampedEndX = startX + boundedDelta;
        const endX = Math.max(1, Math.min(width - 1, Math.round(unclampedEndX)));
        if (endX === startX) return false;

        const y = Math.floor(Math.max(
            1,
            Math.min(height - 1, cardRect.y + cardRect.height / 2)
        ));
        await ui.action('pointer')
            .move({ x: startX, y })
            .down().pause(100) // the slow drag avoids iOS carousel momentum skipping the card
            .move({ x: endX, y, duration: durationMs })
            .up().perform();
        await ui.pause(settleMs);
        return true;
    }

    async _moveSelectedForYouCarousel(options, direction, ui, adapterName) {
        const startXRatio = Number(options.cardCarouselStartXRatio);
        const endXRatio = Number(options.cardCarouselEndXRatio);
        const durationMs = Number(options.cardCarouselSwipeDurationMs);
        const settleMs = Number(options.cardCarouselSettleMs);
        const rect = options.cardRect;
        if (![startXRatio, endXRatio].every(value =>
            Number.isFinite(value) && value > 0 && value < 1
        ) || startXRatio <= endXRatio ||
            !Number.isInteger(durationMs) || durationMs <= 0 ||
            !Number.isInteger(settleMs) || settleMs <= 0 ||
            !rect || !Number.isFinite(rect.y) || !Number.isFinite(rect.height) ||
            !['forward', 'backward'].includes(direction)) {
            throw new Error(`[${adapterName}] Selected for You carousel config is invalid`);
        }

        const { width, height } = await ui.getWindowSize();
        const y = Math.floor(Math.max(1, Math.min(height - 1, rect.y + rect.height / 2)));
        const forward = direction === 'forward';
        const startX = Math.floor(width * (forward ? startXRatio : endXRatio));
        const endX = Math.floor(width * (forward ? endXRatio : startXRatio));
        await ui.action('pointer')
            .move({ x: startX, y })
            .down().pause(100) // lets the horizontal ScrollView claim the drag
            .move({ x: endX, y }, durationMs)
            .up().perform();
        await ui.pause(settleMs);
    }

    /**
     * Advances the full-screen WATCH pager with the short gesture proven by the
     * successful eleven-slot run (55% to 20% of the viewport).
     */
    async watchFeedAdvance(options = {}, ui = global.driver) {
        const durationMs = Number(options.feedAdvanceDurationMs);
        if (!Number.isInteger(durationMs) || durationMs <= 0) {
            throw new Error(
                `[IOSGestures] feedAdvanceDurationMs must be a positive integer; ` +
                `received ${options.feedAdvanceDurationMs}`
            );
        }

        const { width, height } = await ui.getWindowSize();
        await ui.action('pointer')
            .move({ x: Math.floor(width / 2), y: Math.floor(height * 0.55) })
            .down().pause(100)
            .move({
                x: Math.floor(width / 2),
                y: Math.floor(height * 0.20),
                duration: durationMs,
            })
            .up().perform();
    }

    /**
     * Scrolls the visible content upward by one content-module height (~300px).
     * Reverse of moduleScroll — used when navigating back toward the top of the feed.
     */
    async moduleScrollUp() {
        const { width, height } = await driver.getWindowSize();
        await driver.action('pointer')
            .move({ x: Math.floor(width / 2), y: Math.floor(height * 0.35) })
            .down().pause(100)
            .move({ x: Math.floor(width / 2), y: Math.floor(height * 0.75) }, 400)
            .up().perform();
        await driver.pause(800);
    }

    /**
     * Scrolls down by a large drag (75% → 35% Y).
     * Used for off-screen items in RN VirtualizedList that have zero dimensions
     * in the accessibility tree until physically scrolled into view
     * (e.g. SHOPPING on the preferences screen).
     */
    async scrollToRevealOffscreen() {
        const { width, height } = await driver.getWindowSize();
        await driver.action('pointer')
            .move({ x: Math.floor(width / 2), y: Math.floor(height * 0.75) })
            .down().pause(200)
            .move({ x: Math.floor(width / 2), y: Math.floor(height * 0.35) }, 600)
            .up().perform();
        await driver.pause(1500);
    }

    /**
     * Returns true when the Vogue app is in the foreground.
     * Uses XCUITest's queryAppState — state 4 means running foreground.
     * Returns false when the app has been backgrounded (e.g. an external link
     * opened Safari or a CCT sheet over Vogue).
     *
     * Never throws — returns true on any driver error so callers degrade
     * gracefully rather than crashing the spec.
     *
     * @param {string} bundleId  e.g. "com.condenast.voguerunway.rokmetro"
     */
    async isAppForegrounded(bundleId) {
        try {
            const state = await driver.queryAppState(bundleId);
            return state === 4;
        } catch (_) {
            return true; // cannot confirm — assume still foregrounded
        }
    }
}

module.exports = IOSGestures;
