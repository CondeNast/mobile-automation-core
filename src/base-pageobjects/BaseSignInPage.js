'use strict';

const Page = require('../core/Page');

/**
 * Base sign-in page object.
 * Implements the email → password sign-in flow used by all CN apps.
 * Platform branching (CCT close on Android, Apple Sign-In dismissal on iOS)
 * is handled here — no app-specific subclass code needed for the common flow.
 *
 * Required config keys (auth.selectors):
 *   emailField        — email text input
 *   continueWithEmail — "Continue with email" / "Continue" button after email entry
 *   passwordField     — password text input
 *   submitSignIn      — sign-in submit button (iOS key name)
 *   submitButton      — sign-in submit button (Android key name)
 */
class BaseSignInPage extends Page {
    constructor(config) {
        super();
        this.config = config;
    }

    get _auth() { return (this.config.auth && this.config.auth.selectors) || {}; }

    get emailField()             { return $(this._auth.emailField); }
    get continueWithEmailButton(){ return $(this._auth.continueWithEmail); }
    get passwordField()          { return $(this._auth.passwordField); }
    get submitButton() {
        return $(driver.isAndroid ? this._auth.submitButton : this._auth.submitSignIn);
    }

    async submitEmail(email) {
        const emailEl = await this.emailField;
        await emailEl.waitForDisplayed({ timeout: 20000 });
        await emailEl.click();
        await emailEl.setValue(email);

        // On iOS the auth page is a web view and the software keyboard can cover
        // CONTINUE WITH EMAIL. Use the keyboard's semantic action instead of a
        // coordinate tap that may type another key. Fall back to the page button
        // when no keyboard action is exposed.
        if (!driver.isAndroid) {
            const advanced = await this._pressIOSKeyboardAction(
                ['Next', 'Go', 'Continue', 'Done'],
                this._auth.passwordField
            );
            if (advanced) return;
        }

        const continueEl = await this.continueWithEmailButton;
        await continueEl.waitForDisplayed({ timeout: 10000 });
        await continueEl.click();
        await driver.pause(3000);
    }

    /**
     * Full login flow: email → password → submit.
     * Called `login` for clarity; also aliased as `loginIOS` for backward compat.
     */
    async login(email, password) {
        await this.submitEmail(email);

        const pwEl = await this.passwordField;
        await pwEl.waitForDisplayed({ timeout: 15000 });
        await pwEl.click();
        await pwEl.setValue(password);

        if (driver.isAndroid) {
            // Scroll up to reveal the submit button above the keyboard
            const { width: w, height: h } = await driver.getWindowSize();
            await driver.action('pointer')
                .move({ x: Math.floor(w / 2), y: Math.floor(h * 0.17) })
                .down().up().perform();
            await driver.pause(2500);
            const submitEl = await this.submitButton;
            await submitEl.waitForExist({ timeout: 30000 });
            await submitEl.click();
            await this.waitForCctToClose(60000);
        } else {
            await this._submitIOSPasswordAndVerify();
            await this.dismissAppleSignInIfPresent();
        }
    }

    /**
     * Clicks the actual auth-page SIGN IN accessibility element and verifies
     * that the password field leaves the screen. This avoids coordinate taps
     * being intercepted by the iOS software keyboard.
     */
    async _submitIOSPasswordAndVerify() {
        for (let attempt = 1; attempt <= 3; attempt++) {
            await this._dismissIOSPasswordKeyboard();
            const submitEl = await this.submitButton;
            await submitEl.waitForExist({ timeout: 15000 });
            await submitEl.waitForDisplayed({ timeout: 10000 });
            console.log(`  [Auth] Focusing actual SIGN IN button (attempt ${attempt}/3)`);
            try { await submitEl.click(); } catch (_) {}

            const deadline = Date.now() + 8000;
            while (Date.now() < deadline) {
                const password = await this.passwordField;
                if (!await password.isDisplayed().catch(() => false)) {
                    console.log('  [Auth] Password screen closed ✓');
                    return;
                }
                await driver.pause(500);
            }

            await this._dismissIOSPasswordKeyboard();
            await driver.pause(500);
        }

        throw new Error('[Auth] SIGN IN did not close the password screen after 3 verified attempts');
    }

    /**
     * Dismisses the iOS Previous/Next/Done input-assistant bar. XCUITest marks
     * its Done button visible=false although the tick is rendered, so its own
     * accessibility frame is used for a precise tap.
     */
    async _dismissIOSPasswordKeyboard() {
        try {
            const keyboard = await $('-ios class chain:**/XCUIElementTypeKeyboard');
            if (!await keyboard.isDisplayed().catch(() => false)) return true;
        } catch (_) {
            return true;
        }

        const selectors = [
            '-ios predicate string:type == "XCUIElementTypeButton" AND name == "Done"',
            '-ios predicate string:type == "XCUIElementTypeButton" AND label == "Done"',
            '~Done',
        ];
        for (const selector of selectors) {
            try {
                const done = await $(selector);
                if (!await done.isExisting().catch(() => false)) continue;
                const rect = await driver.getElementRect(done.elementId).catch(() => null);
                if (!rect) continue;
                console.log(`  [Auth] Dismissing Previous/Next/Done keyboard bar via Done at y=${rect.y}`);
                await driver.action('pointer')
                    .move({
                        x: Math.floor(rect.x + rect.width / 2),
                        y: Math.floor(rect.y + rect.height / 2),
                    })
                    .down().pause(50)
                    .up().perform();
                break;
            } catch (_) {}
        }

        const deadline = Date.now() + 5000;
        while (Date.now() < deadline) {
            try {
                const keyboard = await $('-ios class chain:**/XCUIElementTypeKeyboard');
                if (!await keyboard.isDisplayed().catch(() => false)) return true;
            } catch (_) {
                return true;
            }
            await driver.pause(250);
        }
        return false;
    }

    /**
     * Clicks an actual iOS keyboard action key by accessibility identity.
     * When nextSelector is supplied, success means the next form field appeared.
     * For final submit, success means the submit button left the visible screen.
     */
    async _pressIOSKeyboardAction(labels, nextSelector = null, currentAction = null) {
        try {
            const keyboard = await $('-ios class chain:**/XCUIElementTypeKeyboard');
            if (!await keyboard.isDisplayed().catch(() => false)) return false;
        } catch (_) {
            return false;
        }

        for (const label of labels) {
            const escaped = String(label).replace(/"/g, '\\"');
            const selectors = [
                `-ios predicate string:type == "XCUIElementTypeButton" AND label == "${escaped}"`,
                `~${label}`,
            ];

            for (const selector of selectors) {
                try {
                    const key = await $(selector);
                    if (!await key.isDisplayed().catch(() => false)) continue;

                    console.log(`  [Auth] Pressing iOS keyboard action: ${label}`);
                    await key.click();

                    if (nextSelector) {
                        const next = await $(nextSelector);
                        try {
                            await next.waitForDisplayed({ timeout: 8000 });
                            return true;
                        } catch (_) {
                            return false; // key only dismissed keyboard; use page action
                        }
                    }

                    await driver.pause(4000);
                    if (!currentAction) return true;
                    const stillVisible = await currentAction.isDisplayed().catch(() => false);
                    return !stillVisible;
                } catch (_) {}
            }
        }
        return false;
    }

    // Keep backward-compatible alias used by older callers
    async loginIOS(email, password) {
        return this.login(email, password);
    }

    /**
     * Taps the optional post-login "CONTINUE WITH SAME ACCOUNT" action.
     * Returns false without throwing when the account-reuse page is absent.
     */
    async continueWithSameAccountIfPresent(maxWaitMs = 0) {
        const selectors = driver.isAndroid
            ? [
                'android=new UiSelector().text("CONTINUE WITH SAME ACCOUNT")',
                'android=new UiSelector().textContains("SAME ACCOUNT")',
              ]
            : [
                '~CONTINUE WITH SAME ACCOUNT',
                '-ios predicate string:type == "XCUIElementTypeButton" AND label CONTAINS "SAME ACCOUNT"',
              ];
        const deadline = Date.now() + Math.max(0, maxWaitMs);

        do {
            for (const selector of selectors) {
                try {
                    const button = await $(selector);
                    if (!await button.isDisplayed().catch(() => false)) continue;
                    console.log('  [Auth] Continuing with the existing Vogue account');
                    await button.click();
                    await driver.pause(5000);
                    return true;
                } catch (_) {}
            }
            if (Date.now() >= deadline) break;
            await driver.pause(750);
        } while (Date.now() < deadline);

        return false;
    }

    /**
     * Dismisses the "Sign in with Apple ID?" system dialog that iOS shows after
     * a password-based login. The dialog can appear immediately or up to several
     * seconds after the app redirects back from the auth webview, and may surface
     * again during the consent or onboarding steps.
     *
     * Polls until the dialog is confirmed gone or maxWaitMs elapses. Each poll
     * cycle tries every dismiss strategy in order, then verifies the alert is
     * really gone before returning.
     *
     * @param {number} [maxWaitMs=20000] - total time budget in ms
     */
    async dismissAppleSignInIfPresent(maxWaitMs = 20000) {
        if (driver.isAndroid) return;

        // Quick check — if no alert is present right now, wait a short grace period
        // then re-check before starting the full polling loop. This avoids spending
        // 3+ seconds per call when the popup never appears.
        let alertDetected = false;
        try { await driver.getAlertText(); alertDetected = true; } catch (_) {}
        if (!alertDetected) {
            await driver.pause(3000);
            try { await driver.getAlertText(); alertDetected = true; } catch (_) {}
            if (!alertDetected) return; // no popup — exit immediately
        }

        const deadline = Date.now() + maxWaitMs;

        while (Date.now() < deadline) {
            // Read the alert text first so we can route to the correct action.
            // iOS can show two distinct alerts in the sign-in flow:
            //   1. Tracking-permission — "Allow '<App>' to track your activity…"
            //      → must be ACCEPTED (Allow) so the app's own consent flow continues.
            //   2. Apple Account / Sign in with Apple sheet
            //      → must be DISMISSED (Cancel / Not Now).
            // Blindly calling dismissAlert() on case 1 cancels tracking consent and
            // leaves the SIGN IN button on screen, blocking the email-field wait.
            let alertText = '';
            try { alertText = String(await driver.getAlertText()); } catch (_) {}

            const isTrackingAlert = /track\s*(your\s*)?activity|app\s*tracking\s*transparency/i.test(alertText);

            if (isTrackingAlert) {
                // Accept the system tracking-permission prompt so the app's flow continues.
                console.log('[SignInPage] Accepting iOS tracking-permission alert.');
                try {
                    await driver.acceptAlert();
                    await driver.pause(1500);
                    try { await driver.getAlertText(); } catch (_) { return; }
                } catch (_) {}
                try {
                    await driver.executeScript('mobile: alert', { action: 'accept' });
                    await driver.pause(1500);
                    try { await driver.getAlertText(); } catch (_) { return; }
                } catch (_) {}
                // Fallback: tap the Allow button directly
                for (const sel of ['~Allow', '-ios class chain:**/XCUIElementTypeButton[`label == "Allow"`]']) {
                    try {
                        const el = await $(sel);
                        if (await el.isDisplayed().catch(() => false)) {
                            await el.click();
                            await driver.pause(1500);
                            try { await driver.getAlertText(); } catch (_) { return; }
                            break;
                        }
                    } catch (_) {}
                }
            } else {
                // Strategy 1: native WebDriver alert dismiss (Apple Account / unknown)
                try {
                    await driver.dismissAlert();
                    await driver.pause(1500);
                    // Confirm it's gone — if getAlertText throws, no alert present
                    try { await driver.getAlertText(); } catch (_) { return; }
                } catch (_) {}

                // Strategy 2: XCUITest mobile alert command
                try {
                    await driver.executeScript('mobile: alert', { action: 'dismiss' });
                    await driver.pause(1500);
                    try { await driver.getAlertText(); } catch (_) { return; }
                } catch (_) {}

                // Strategy 3: tap a button by label — covers non-standard system sheets
                const buttonLabels = [
                    '-ios class chain:**/XCUIElementTypeButton[`label == "Cancel"`]',
                    '-ios class chain:**/XCUIElementTypeButton[`label == "Not Now"`]',
                    '-ios class chain:**/XCUIElementTypeButton[`label == "Don\'t Use"`]',
                    '~Cancel',
                    '~Not Now',
                ];
                for (const sel of buttonLabels) {
                    try {
                        const el = await $(sel);
                        if (await el.isDisplayed().catch(() => false)) {
                            await el.click();
                            await driver.pause(1500);
                            try { await driver.getAlertText(); } catch (_) { return; }
                            break;
                        }
                    } catch (_) {}
                }
            }

            await driver.pause(1000);
        }

        console.warn('[SignInPage] dismissAppleSignInIfPresent: dialog may still be present after timeout');
    }

    async waitForCctToClose(timeout = 60000) {
        const deadline = Date.now() + timeout;
        while (Date.now() < deadline) {
            try {
                const pkg = await driver.getCurrentPackage();
                if (pkg && !pkg.includes('chrome')) return;
            } catch (_) {}
            await driver.pause(2000);
        }
        console.warn(`[SignInPage] waitForCctToClose: CCT still active after ${timeout}ms — proceeding`);
    }

    async isEmailScreenDisplayed() {
        const selector = this._auth.emailField;
        if (!selector) return false;
        return this.isElementVisible(selector);
    }

    async isLoggedIn() {
        const homeTab = this.config.navigation && this.config.navigation.homeTab;
        if (!homeTab) return false;
        return this.isElementVisible(homeTab);
    }
}

module.exports = BaseSignInPage;
