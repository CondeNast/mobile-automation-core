'use strict';

const Page = require('../core/Page');
const BaseSignInPage = require('./BaseSignInPage');

/**
 * Base preferences / onboarding page object.
 * Handles the post-login topic-selection screen that all CN apps show.
 * Selectors come from config.preferences so each brand only needs JSON config
 * changes, not JS changes, when the onboarding UI updates.
 *
 * Required config keys (preferences):
 *   skipButton             — "Skip" / "Close SKIP" button
 *   skipButtonFallback     — (optional) secondary selector tried if skipButton not found
 *   topicButtonTemplate    — selector template; {{topic}} is replaced with the topic name
 *   confirmButton          — "N SELECTED" / "MAKE SELECTIONS" confirm button
 *   confirmButtonFallback  — (optional) secondary selector
 */
class BasePreferencesPage extends Page {
    constructor(config) {
        super();
        this.config = config;
    }

    get _prefs() { return this.config.preferences || {}; }

    topicButton(topic) {
        const template = this._prefs.topicButtonTemplate;
        if (!template) return null;
        return $(template.replace('{{topic}}', topic));
    }

    async _dismissBlockingAppleAlert() {
        if (driver.isAndroid) return;
        let text;
        try { text = await driver.getAlertText(); } catch (_) { return; }
        if (!/apple\s*(id|account)|itunes|app store/i.test(text)) return;
        // Use the existing Cancel/dismiss flow; never treat obscured app
        // controls as proof that onboarding has finished.
        await new BaseSignInPage(this.config).dismissAppleSignInIfPresent(8000);
        let remaining;
        try { remaining = await driver.getAlertText(); } catch (_) { return; }
        if (/apple\s*(id|account)|itunes|app store/i.test(remaining)) {
            throw new Error('[Onboarding] Apple ID alert is still blocking the notification Skip button');
        }
    }

    async _notificationPromptVisible() {
        await this._dismissBlockingAppleAlert();
        for (const selector of [this._prefs.notificationPromptTitle, this._prefs.notificationPromptAction].filter(Boolean)) {
            if (await this.isElementVisible(selector)) return true;
        }
        return false;
    }

    async dismissNotificationPromptIfPresent(timeoutMs = 0) {
        if (!this._prefs.notificationSkipButton) return false;
        if (!driver.isAndroid && typeof driver.getContext === 'function') {
            const context = await driver.getContext();
            if (context !== 'NATIVE_APP') {
                await driver.switchContext('NATIVE_APP');
                console.log('  [Onboarding] Restored native app context.');
            }
        }
        const polls = Math.max(1, Math.ceil(timeoutMs / 500) + 1);
        for (let poll = 0; poll < polls; poll++) {
            if (await this._notificationPromptVisible()) {
                // Reacquire after each attempt: the first tap can land during
                // the entrance animation and leave the prompt on screen.
                for (let attempt = 0; attempt < 3; attempt++) {
                    if (!await this._notificationPromptVisible()) return true;
                    const skip = await $(this._prefs.notificationSkipButton);
                    if (await skip.isDisplayed().catch(() => false)
                        && await skip.isEnabled().catch(() => false)) {
                        try {
                            console.log(`  [Onboarding] Tapping notification Skip (attempt ${attempt + 1}/3).`);
                            if (attempt === 0 || driver.isAndroid) {
                                await skip.click();
                            } else {
                                // XCUITest can report a successful click on the
                                // StaticText without activating its touch target.
                                // Tap only the freshly located Skip frame.
                                const rect = await driver.getElementRect(skip.elementId);
                                const { width, height } = await driver.getWindowSize();
                                if (!rect || rect.width <= 0 || rect.height <= 0 || rect.x < 0 || rect.y < 0
                                    || rect.x + rect.width > width || rect.y + rect.height > height) {
                                    throw new Error('Skip has no usable on-screen frame');
                                }
                                await driver.action('pointer')
                                    .move({ x: Math.floor(rect.x + rect.width / 2), y: Math.floor(rect.y + rect.height / 2) })
                                    .down().up().perform();
                            }
                        } catch (error) {
                            console.warn(`  [Onboarding] Skip tap did not complete (${error.name}); rechecking alert and screen.`);
                        }
                    }
                    for (let check = 0; check < 4; check++) {
                        await driver.pause(500);
                        if (!await this._notificationPromptVisible()) {
                            console.log('  [Onboarding] Notification prompt dismissed with Skip.');
                            return true;
                        }
                    }
                }
                throw new Error('[Onboarding] Notification prompt remained visible after 3 Skip attempts');
            }
            if (poll + 1 < polls) await driver.pause(500);
        }
        return false;
    }

    async skip() {
        const candidates = [
            this._prefs.skipButton,
            this._prefs.skipButtonFallback,
        ].filter(Boolean);

        // Poll for up to 12 seconds across all candidate selectors. Trying each
        // selector every 500ms means we don't wait the full timeout on a wrong
        // selector before trying the fallback — whichever appears first wins.
        const deadline = Date.now() + 12000;
        while (Date.now() < deadline) {
            if (await this.dismissNotificationPromptIfPresent()) return;
            for (const sel of candidates) {
                try {
                    const btn = await $(sel);
                    if (await btn.isDisplayed().catch(() => false)
                        && await btn.isEnabled().catch(() => false)) {
                        await btn.click();
                        await driver.pause(2000);
                        if (!await this.isElementVisible(sel)) return;
                    }
                } catch (_) {}
            }
            await driver.pause(500);
        }
        // Skip button may simply not appear (already dismissed) — not an error
    }

    async selectTopics(topics) {
        const { width, height } = await driver.getWindowSize();

        for (const topic of topics) {
            await this.dismissNotificationPromptIfPresent();
            let found = false;

            // Try to find the topic in the current viewport, scroll if not found
            for (let scroll = 0; scroll < 5 && !found; scroll++) {
                await this.dismissNotificationPromptIfPresent();
                try {
                    const btn = this.topicButton(topic);
                    // isDisplayed() — not isExisting() — because iOS XCUITest returns
                    // element.exists=true for off-screen DOM nodes.  isExisting() on an
                    // off-screen topic button sets found=true and skips the scroll, so the
                    // click fires at an invisible coordinate that never registers.
                    if (btn && await btn.isDisplayed().catch(() => false)) {
                        await btn.click();
                        await driver.pause(800);
                        found = true;
                    }
                } catch (_) {}

                if (!found) {
                    await driver.action('pointer')
                        .move({ x: Math.floor(width / 2), y: Math.floor(height * 0.75) })
                        .down().pause(200)
                        .move({ x: Math.floor(width / 2), y: Math.floor(height * 0.35) }, 600)
                        .up().perform();
                    await driver.pause(1500);
                }
            }

            if (!found) {
                console.warn(`[PreferencesPage] Could not select topic: ${topic}`);
            }
        }
    }

    async confirm() {
        const candidates = [
            this._prefs.confirmButton,
            this._prefs.confirmButtonFallback,
        ].filter(Boolean);

        for (const sel of candidates) {
            try {
                const btn = await $(sel);
                if (await btn.isDisplayed().catch(() => false)) {
                    await btn.click();
                    await driver.pause(6000);
                    return;
                }
            } catch (_) {}
        }
        console.warn('[PreferencesPage] Confirm button not found — onboarding may not have completed');
    }

    async waitForPersonalizedFeedPopupToClose(timeoutMs = 30000) {
        const popupTexts = [
            'creating your personalised feed', 'creating your personalized feed',
            'personalised feed', 'personalized feed',
        ];
        const deadline = Date.now() + timeoutMs;
        let popupSeen = false;

        while (Date.now() < deadline) {
            const snapshot = await driver.getPageSource().catch(() => '');
            const visible = popupTexts.some(text => snapshot.toLowerCase().includes(text));
            if (!visible) {
                console.log(popupSeen
                    ? '  [Feed popup] Personalized-feed popup closed.'
                    : '  [Feed popup] Personalized-feed popup not displayed.');
                await driver.pause(1500);
                return true;
            }
            popupSeen = true;
            await driver.pause(2000);
        }

        throw new Error(`[Feed popup] Personalized-feed popup remained visible after ${timeoutMs}ms`);
    }
}

module.exports = BasePreferencesPage;
