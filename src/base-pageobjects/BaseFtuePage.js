'use strict';

const Page = require('../core/Page');
const { acceptPrivacyIfPresent } = require('../helpers/PrivacyConsent');

/**
 * Base FTUE (first-time user experience) page object.
 * Reads all selectors from the merged app config so the same logic works for
 * any CN app — extend this class in apps/<brand>/pageobjects/ftue.page.js and
 * override only what differs from the base behaviour.
 *
 * Required config keys:
 *   ftue.signInButton          — "SIGN IN" entry point on the welcome screen
 *   ftue.fidesAcceptButton     — (Android) Fides privacy consent accept button
 *   auth.selectors.emailField  — email input that confirms sign-in page loaded
 */
class BaseFtuePage extends Page {
    constructor(config) {
        super();
        this.config = config;
    }

    get _ftue() { return this.config.ftue || {}; }
    get _auth()  { return (this.config.auth && this.config.auth.selectors) || {}; }

    get _privacyOptions() {
        return {
            acceptSelectors: [
                this._ftue.privacyConsentButton,
                this._ftue.privacyConsentButtonFallback,
                this._ftue.privacyChoicesAcceptButton,
                this._ftue.privacyChoicesAcceptButtonFallback,
            ].filter(Boolean),
            titleSelectors: [
                this._ftue.privacyChoicesTitle,
                this._ftue.privacyChoicesTitleFallback,
            ].filter(Boolean),
            closeSelectors: [
                this._ftue.privacyChoicesCloseButton,
                this._ftue.privacyChoicesCloseButtonFallback,
            ].filter(Boolean),
            allowWebView: this._ftue.privacyConsentAllowWebView !== false,
            nativePollTimeoutMs: this._ftue.privacyConsentPollTimeoutMs,
            nativePollIntervalMs: this._ftue.privacyConsentPollIntervalMs,
            dismissTimeoutMs: this._ftue.privacyDismissTimeoutMs,
            dismissPollIntervalMs: this._ftue.privacyDismissPollIntervalMs,
            dismissStablePolls: this._ftue.privacyDismissStablePolls,
            saveMaxAttempts: this._ftue.privacySaveMaxAttempts,
            saveRetryIntervalMs: this._ftue.privacySaveRetryIntervalMs,
            systemAlertOptions: (this.config.auth && this.config.auth.systemAlerts) || {},
        };
    }

    async dismissPrivacyConsentIfPresent() {
        return acceptPrivacyIfPresent(this._privacyOptions);
    }

    async _waitForAuthElement(selector, timeout) {
        await driver.waitUntil(async () => {
            // Consent may appear after our initial check while the app finishes loading.
            await acceptPrivacyIfPresent({ ...this._privacyOptions, nativePollTimeoutMs: 0 });
            return $(selector).isDisplayed().catch(() => false);
        }, { timeout, interval: 500, timeoutMsg: `Sign-in element ${selector} was not displayed after checking privacy consent` });
    }

    async navigateToSignIn(dismissAppleSignInIfPresent) {
        await this.dismissPrivacyConsentIfPresent();
        // Android: dismiss Fides banner before and after tapping Sign In
        if (driver.isAndroid && this._ftue.fidesAcceptButton) {
            await this._dismissFidesIfPresent(this._ftue.fidesAcceptButton);
        }

        await this._waitForAuthElement(this._ftue.signInButton, 30000);
        await this.tapElement(this._ftue.signInButton);
        await driver.pause(2000);

        // With automatic alert acceptance disabled, iOS can show system alerts
        // before the auth email page is mounted. Two cases are handled inside
        // dismissAppleSignInIfPresent():
        //   • Tracking-permission alert → accepted (Allow), SIGN IN button stays visible
        //   • Apple Account sheet       → dismissed (Cancel), email screen appears
        // After accepting the tracking alert the SIGN IN button is still on screen,
        // so we re-tap it once if the email field has not appeared yet.
        if (!driver.isAndroid && typeof dismissAppleSignInIfPresent === 'function') {
            await dismissAppleSignInIfPresent();
            // Re-tap SIGN IN if the tracking alert was accepted and the button is still present
            if (this._ftue.signInButton) {
                const stillOnFtue = await this.isElementVisible(this._ftue.signInButton);
                if (stillOnFtue) {
                    console.log('[BaseFtuePage] SIGN IN button still visible after alert — re-tapping.');
                    await this.tapElement(this._ftue.signInButton);
                    await driver.pause(2000);
                    if (typeof dismissAppleSignInIfPresent === 'function') {
                        await dismissAppleSignInIfPresent();
                    }
                }
            }
        }

        await this.dismissPrivacyConsentIfPresent();

        if (driver.isAndroid && this._ftue.fidesAcceptButton) {
            await this._dismissFidesIfPresent(this._ftue.fidesAcceptButton);
        }

        // Wait for the email field to confirm navigation succeeded
        const emailField = this._auth.emailField;
        if (emailField) await this._waitForAuthElement(emailField, 20000);
    }

    async isDisplayed() {
        if (driver.isAndroid) {
            await driver.pause(4000);
            if (this._ftue.fidesAcceptButton) {
                await this._dismissFidesIfPresent(this._ftue.fidesAcceptButton);
            }
        }
        return this.isElementVisible(this._ftue.signInButton);
    }

    async _dismissFidesIfPresent(selector) {
        try {
            const btn = await $(selector);
            if (await btn.isDisplayed().catch(() => false)) {
                await btn.click();
                await driver.pause(2000);
            }
        } catch (_) {}
    }
}

module.exports = BaseFtuePage;
