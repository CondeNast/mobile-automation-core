'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Orchestrates the five fixed setup steps every component test requires.
 * Page objects are loaded dynamically from apps/<appName>/pageobjects/ so
 * the same TestSetup class works for any app — Vogue, Wired, GQ, etc.
 *
 * Page objects must export a CLASS (not an instance) so TestSetup can
 * instantiate them with the merged config. Page objects accept config in
 * their constructor and read all selectors from it — no hardcoded strings.
 *
 * Usage in a spec:
 *   const setup = new TestSetup(config);   // config from TemplateRegistry
 *   await setup.run(email, password);      // all five steps
 *   await template.navigate();             // component-specific navigation
 *
 * Individual steps are also callable for partial setup:
 *   await setup.freshStart();
 *   await setup.signIn(email, password);
 */
class TestSetup {

    /**
     * @param {object} config - Merged component config from TemplateRegistry.
     *   Required fields: bundleId, appName.
     */
    constructor(config, opts = {}) {
        this.config = config;

        const appRoot = path.resolve(opts.appRoot || config.appRoot || process.cwd());
        const pageObjectsDir = opts.pageObjectsDir
            ? path.resolve(appRoot, opts.pageObjectsDir)
            : path.join(appRoot, 'apps', config.appName, 'pageobjects');

        const pageObjectFiles = [
            'ftue.page.js',
            'signin.page.js',
            'preferences.page.js',
            'home.page.js',
            'profile.page.js',
            'settings.page.js',
            'debug-tool.page.js',
        ];
        const missingFiles = pageObjectFiles.filter(file =>
            !fs.existsSync(path.join(pageObjectsDir, file))
        );
        if (missingFiles.length > 0) {
            throw new Error(
                `Missing page objects for "${config.appName}" under ${pageObjectsDir}: ` +
                missingFiles.join(', ')
            );
        }

        // Page objects export a class — instantiate each with the merged config
        // so base page objects can read selectors from config instead of hardcoding them.
        const FtuePage      = require(`${pageObjectsDir}/ftue.page.js`);
        const SignInPage    = require(`${pageObjectsDir}/signin.page.js`);
        const PrefsPage     = require(`${pageObjectsDir}/preferences.page.js`);
        const HomePage      = require(`${pageObjectsDir}/home.page.js`);
        const ProfilePage   = require(`${pageObjectsDir}/profile.page.js`);
        const SettingsPage  = require(`${pageObjectsDir}/settings.page.js`);
        const DebugToolPage = require(`${pageObjectsDir}/debug-tool.page.js`);

        this.ftuePage      = new FtuePage(config);
        this.signInPage    = new SignInPage(config);
        this.prefsPage     = new PrefsPage(config);
        this.homePage      = new HomePage(config);
        this.profilePage   = new ProfilePage(config);
        this.settingsPage  = new SettingsPage(config);
        this.debugToolPage = new DebugToolPage(config);
    }

    // ── Step 1 ────────────────────────────────────────────────────────────────

    /**
     * Terminates the app, clears state (iOS only), then activates it fresh from FTUE.
     * Android clears data via noReset:false in the LambdaTest capabilities.
     */
    async freshStart() {
        try { await driver.terminateApp(this.config.bundleId); } catch (_) {}

        if (driver.isAndroid) {
            try {
                await driver.executeScript('mobile: shell', {
                    command: 'pm', args: ['clear', this.config.bundleId],
                });
            } catch (_) {
                // LambdaTest may deny mobile:shell; noReset:false remains the
                // platform-level fallback for a clean Android session.
            }
        } else {
            try {
                await driver.executeScript('mobile: clearApp', { bundleId: this.config.bundleId });
            } catch (_) {}
        }

        await driver.pause(1500);
        await driver.activateApp(this.config.bundleId);
        await driver.pause(5000);

        // The optional first-launch privacy screen blocks FTUE controls on both
        // platforms. The check is a no-op when the screen is absent.
        await this.ftuePage.dismissPrivacyConsentIfPresent();
    }

    // ── Step 2 ────────────────────────────────────────────────────────────────

    /**
     * Signs in from FTUE. Platform differences are handled internally by the
     * sign-in page object.
     */
    async signIn(email, password) {
        // Re-check in case the privacy screen mounted after freshStart().
        await this.ftuePage.dismissPrivacyConsentIfPresent();

        // LambdaTest devices do not always reopen at the same FTUE step after
        // clearApp: the app may already be on Home, the email form, or the
        // optional same-account screen. Resume from the rendered state instead
        // of requiring the initial SIGN IN button unconditionally.
        if (await this.signInPage.isLoggedIn()) {
            console.log('  [Auth] Home is already available; skipping FTUE sign-in entry.');
            return;
        }

        if (await this.signInPage.continueWithSameAccountIfPresent(2000)) {
            if (await this.signInPage.isLoggedIn()) return;
        }

        let emailScreen = await this.signInPage.isEmailScreenDisplayed();
        if (!emailScreen) {
            try {
                await this.ftuePage.navigateToSignIn(driver.isAndroid
                    ? undefined
                    : () => this.signInPage.dismissAppleSignInIfPresent(8000));
            } catch (entryError) {
                // SIGN IN can be replaced asynchronously by either Home or the
                // account-reuse screen. Re-check both before treating this as a
                // genuine FTUE failure.
                if (await this.signInPage.continueWithSameAccountIfPresent(3000)) {
                    if (await this.signInPage.isLoggedIn()) return;
                }
                if (await this.signInPage.isLoggedIn()) return;
                emailScreen = await this.signInPage.isEmailScreenDisplayed();
                if (!emailScreen) throw entryError;
            }
        }

        await this.signInPage.login(email, password);
        // The Apple Sign-In dialog can resurface a second time after the app
        // redirects back from the auth webview — dismiss it again to be safe.
        if (!driver.isAndroid) {
            await this.signInPage.dismissAppleSignInIfPresent();
        }
        await this.signInPage.continueWithSameAccountIfPresent(12000);
    }

    // ── Step 3 ────────────────────────────────────────────────────────────────

    /**
     * Dismisses the Fides / CCPA / GDPR privacy consent modal that appears on
     * first launch after sign-in. Uses selectors from config.consent.selectors
     * when available, then falls back to common patterns shared across CN apps.
     */
    async dismissConsent() {
        // Apple Sign-In dialog can appear during or just before the consent step
        if (!driver.isAndroid) {
            await this.signInPage.dismissAppleSignInIfPresent(8000);
        }
        await this.signInPage.continueWithSameAccountIfPresent();

        // LambdaTest Android sessions can render the first-launch "I Accept"
        // privacy screen only after authentication returns to the native app.
        // Reuse the config-driven FTUE dismissal before probing the generic
        // Accept All / Confirm consent variants below.
        if (driver.isAndroid && await this.ftuePage.dismissPrivacyConsentIfPresent()) {
            return;
        }

        const configSelectors = (this.config.consent && this.config.consent.selectors) || {};
        const defaultSelectors = [
            '~Accept All',
            '~I Accept All',
            '~Confirm',
            '~Continue',
            '-ios predicate string:label CONTAINS "Accept All"',
            '-ios predicate string:label CONTAINS "Confirm"',
            'android=new UiSelector().text("OK")',
            'android=new UiSelector().className("android.widget.Button").text("OK")',
            'android=new UiSelector().textContains("Accept All")',
        ];
        const selectors = Object.values(configSelectors).length > 0
            ? Object.values(configSelectors)
            : defaultSelectors;

        for (const sel of selectors) {
            try {
                const el = await $(sel);
                if (await el.isDisplayed().catch(() => false)) {
                    await el.click();
                    await driver.pause(2000);
                    return;
                }
            } catch (_) {}
        }
    }

    // ── Step 4 ────────────────────────────────────────────────────────────────

    /**
     * Completes post-login onboarding: skip notifications, select topics, confirm.
     * Topics are resolved in priority order:
     *   1. Explicit argument (overrides everything — for per-test customisation)
     *   2. config.preferences.defaultTopics (app-level config — set this per app)
     *
     * @param {string[]} [topics] - optional override
     */
    async completeOnboarding(topics) {
        const effectiveTopics = topics
            || (this.config.preferences && this.config.preferences.defaultTopics)
            || [];

        await this.prefsPage.skip();
        await this.prefsPage.selectTopics(effectiveTopics);
        await this.prefsPage.confirm();
    }

    async waitForPersonalizedFeed() {
        await this.prefsPage.waitForPersonalizedFeedPopupToClose(30000);
    }

    // ── Step 5 ────────────────────────────────────────────────────────────────

    /**
     * Enables the ad debug overlay.
     * Navigation chain: Home → Profile → Settings → Debug Tool → toggle ON → Home.
     * All platform differences are handled by the individual page objects.
     */
    async enableAdDebug() {
        await this.signInPage.continueWithSameAccountIfPresent();
        await this.homePage.tapProfile();
        await this.profilePage.tapSettings();
        await this.settingsPage.tapDebugTool();
        await this.debugToolPage.enableAdDebugButtons();
        await this.debugToolPage.navigateBackToHome();
    }

    // ── Convenience ───────────────────────────────────────────────────────────

    /**
     * Runs all five setup steps in sequence.
     * Call template.navigate() immediately after this returns.
     *
     * @param {string} email
     * @param {string} password
     * @param {string[]} [topics] - optional topic override for onboarding
     */
    async run(email, password, topics) {
        if (!email || !password) {
            throw new Error(
                'TEST_EMAIL and TEST_PASSWORD must be provided to the test worker. ' +
                'For HyperExecute, pass them as secured variables and map them in hyperexecute.yml.'
            );
        }
        await this.freshStart();
        await this.signIn(email, password);
        await this.dismissConsent();
        await this.completeOnboarding(topics);
        await this.waitForPersonalizedFeed();
        await this.enableAdDebug();
    }
}

module.exports = TestSetup;
