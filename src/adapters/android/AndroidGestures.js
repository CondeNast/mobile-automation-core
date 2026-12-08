'use strict';

/**
 * Android-specific gesture logic. Mirrors the IOSGestures interface exactly.
 * Confirmed from discover-android.spec.js (Pixel 9 / Android 15 / LambdaTest).
 */
class AndroidGestures {

    // UiAutomator2 can expose Ad Debug as a zero-size/separate-layer node.
    // A fully visible ad may still be tapped through its live selector.
    get allowsAdTapWithoutDebugBounds() { return true; }

    /** Selects READ through Android's semantic content-description selector. */
    async selectReadTab(selectors, timeout, ui = global.driver) {
        if (!selectors || !selectors.readTab) {
            throw new Error('[AndroidGestures] readTab selector is required');
        }
        const readTab = await ui.$(selectors.readTab);
        await readTab.waitForDisplayed({ timeout });
        await readTab.click();
    }

    /** Leaves a detail screen through its Back control, then the system stack. */
    async navigateBackFromDetail(backSelector, uiOrOptions = global.driver) {
        const ui = uiOrOptions && typeof uiOrOptions.$ === 'function'
            ? uiOrOptions
            : global.driver;
        if (backSelector) {
            try {
                const back = await ui.$(backSelector);
                if (await back.isExisting().catch(() => false)) {
                    await back.click();
                    await ui.pause(300); // allow the Android navigation transition to start
                    return 'selector';
                }
            } catch (_) {}
        }

        await ui.back();
        await ui.pause(300); // allow the Android navigation transition to start
        return 'system';
    }

    /**
     * LambdaTest's Android back stack can return to the launcher after the
     * auth CCT or Debug Tool flow. Keep recovery in this adapter so templates
     * do not need platform checks and iOS navigation remains unchanged.
     */
    async ensureAppForeground(appId, settleMs = 3000) {
        if (!appId) throw new Error('[AndroidGestures] appId is required');

        const currentPackage = await driver.getCurrentPackage().catch(() => '');
        if (currentPackage === appId) return false;

        console.log(
            `  [Android] App is not foregrounded (${currentPackage || 'unknown'}); ` +
            `reactivating ${appId}.`
        );
        await driver.activateApp(appId).catch(async () => {
            await driver.executeScript('mobile: activateApp', { appId });
        });
        await driver.pause(settleMs);

        const restoredPackage = await driver.getCurrentPackage().catch(() => '');
        if (restoredPackage && restoredPackage !== appId) {
            throw new Error(
                `[AndroidGestures] Expected ${appId} after activation; ` +
                `current package is ${restoredPackage}`
            );
        }
        return true;
    }

    /** Restores the app if necessary, then explicitly selects the Home tab. */
    async navigateToHome(homeTabSelector, appId) {
        await this.ensureAppForeground(appId);
        if (!homeTabSelector) {
            throw new Error('[AndroidGestures] Home tab selector is required');
        }

        const homeTab = await $(homeTabSelector);
        await homeTab.waitForDisplayed({ timeout: 20000 });
        await homeTab.click();
        await driver.pause(2000);
        await this.ensureAppForeground(appId);
    }

    /**
     * Resets the feed to the top. Taps the home tab first (Android scrolls to top
     * on home-tab re-tap, same as iOS). Falls back to UiScrollable.scrollToBeginning
     * if the tab is not found.
     *
     * @param {string} homeTabSelector - selector for the home tab (resourceId("home_tab"))
     */
    async scrollToTop(homeTabSelector) {
        if (homeTabSelector) {
            try {
                const tab = await $(homeTabSelector);
                if (await tab.isExisting().catch(() => false)) {
                    await tab.click();
                    await driver.pause(2000);
                    return;
                }
            } catch (_) {}
        }
        // Fallback: UiScrollable scroll to beginning of first scrollable container
        try {
            await $('android=new UiScrollable(new UiSelector().scrollable(true).instance(0)).scrollToBeginning(5)');
            await driver.pause(1000);
        } catch (_) {}
    }

    /**
     * Scrolls the feed down by one content-module height (~300px via 55%→20% gesture).
     * Same timing as IOSGestures; placement counts are owned by phase3Config.
     */
    async moduleScroll() {
        const { width, height } = await driver.getWindowSize();
        await driver.action('pointer')
            .move({ x: Math.floor(width / 2), y: Math.floor(height * 0.55) })
            .down().pause(100)
            .move({ x: Math.floor(width / 2), y: Math.floor(height * 0.20) }, 300)
            .up().perform();
        await driver.pause(300);
    }

    /** Scrolls within Home > Your Sections using the same bounded Runway geometry. */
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
            throw new Error('[AndroidGestures] Runway feed-scroll config is invalid');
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
            throw new Error('[AndroidGestures] Section feed-reset config is invalid');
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

    /** Android's semantic editorial image node is directly clickable. */
    async tapRunwayEditorialCard(card) {
        await card.click();
    }

    async tapSectionEditorialCard(card) {
        return this.tapRunwayEditorialCard(card);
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
            throw new Error('[AndroidGestures] Selected for You card-scroll config is invalid');
        }

        const { width, height } = await ui.getWindowSize();
        const x = Math.floor(width * xRatio);
        await ui.action('pointer')
            .move({ x, y: Math.floor(height * startYRatio) })
            .down().pause(100) // avoids handing the drag to the interactive Home hero
            .move({ x, y: Math.floor(height * endYRatio) }, durationMs)
            .up().perform();
        await ui.pause(settleMs);
    }

    /** Returns the resource-id/content-description identity of a carousel card. */
    async selectedForYouCardIdentity(card) {
        for (const attribute of ['resource-id', 'content-desc']) {
            const value = await card.getAttribute(attribute).catch(() => '');
            if (value) return `${attribute}:${value}`;
        }
        return `element:${card.elementId}`;
    }

    /** Moves the horizontal Selected for You carousel by one bounded page. */
    async moveSelectedForYouCarousel(options = {}, direction, ui = global.driver) {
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
            throw new Error('[AndroidGestures] Selected for You carousel config is invalid');
        }

        const { width, height } = await ui.getWindowSize();
        const y = Math.floor(Math.max(1, Math.min(height - 1, rect.y + rect.height / 2)));
        const forward = direction === 'forward';
        const startX = Math.floor(width * (forward ? startXRatio : endXRatio));
        const endX = Math.floor(width * (forward ? endXRatio : startXRatio));
        await ui.action('pointer')
            .move({ x: startX, y })
            .down().pause(100) // lets HorizontalScrollView claim the drag
            .move({ x: endX, y }, durationMs)
            .up().perform();
        await ui.pause(settleMs);
    }

    /** Android already exposes the upper-middle card through its page swipe. */
    async adjustSelectedForYouCarouselCard() {
        return false;
    }

    /**
     * Advances the full-screen WATCH gallery by one position. The longer,
     * centered gesture matches the verified Android discovery workflow and
     * avoids handing the swipe to an overlay control at the viewport edge.
     */
    async watchFeedAdvance(options = {}) {
        const durationMs = Number(options.feedAdvanceDurationMs);
        if (!Number.isInteger(durationMs) || durationMs <= 0) {
            throw new Error(
                `[AndroidGestures] feedAdvanceDurationMs must be a positive integer; ` +
                `received ${options.feedAdvanceDurationMs}`
            );
        }
        const { width, height } = await driver.getWindowSize();
        await driver.action('pointer')
            .move({ x: Math.floor(width / 2), y: Math.floor(height * 0.60) })
            .down().pause(100)
            .move({
                x: Math.floor(width / 2),
                y: Math.floor(height * 0.25),
                duration: durationMs,
            })
            .up().perform();
    }

    /**
     * Scrolls the feed upward by one content-module height.
     * Reverse of moduleScroll.
     */
    async moduleScrollUp() {
        const { width, height } = await driver.getWindowSize();
        await driver.action('pointer')
            .move({ x: Math.floor(width / 2), y: Math.floor(height * 0.35) })
            .down().pause(100)
            .move({ x: Math.floor(width / 2), y: Math.floor(height * 0.75) }, 300)
            .up().perform();
        await driver.pause(300);
    }

    /**
     * Returns true when the Vogue app is in the foreground.
     * Uses UiAutomator2's getCurrentPackage — if it returns a different package
     * the app has been backgrounded (e.g. an external link opened Chrome or a CCT).
     *
     * Never throws — returns true on any driver error so callers degrade
     * gracefully rather than crashing the spec.
     *
     * @param {string} bundleId  e.g. "com.condenast.voguerunway.rokmetro"
     */
    async isAppForegrounded(bundleId) {
        try {
            const pkg = await driver.getCurrentPackage();
            return pkg === bundleId;
        } catch (_) {
            return true; // cannot confirm — assume still foregrounded
        }
    }
}

module.exports = AndroidGestures;
