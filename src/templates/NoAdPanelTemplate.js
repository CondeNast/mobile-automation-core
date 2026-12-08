'use strict';

const BaseTemplate = require('../core/BaseTemplate');

/**
 * Validates screens where no ad slots should ever render
 * (Onboarding, Login, Profile, Settings, Debug Tool, Quiz, Mood Board, etc.).
 *
 * validateAppFunctionality(): confirm the expected screen UI element is visible.
 *   Requires selectors.screenPresenceSelector in the platform config.
 *   Skips with a warning when not configured rather than failing — so ad checks
 *   still run and catch regressions even before selectors are filled in.
 *
 * validateAdFunctionality(): negative assertion — the ADVERTISEMENT label must
 *   not appear anywhere in the accessibility tree.
 *   Reads the label selector from config.navigation.advertisementLabel (platform-
 *   specific) with a hard-coded fallback so existing apps without the config key
 *   continue to work unchanged.
 */
class NoAdPanelTemplate extends BaseTemplate {

    async validateAppFunctionality() {
        const { selectors, displayName, componentKey, appName, platform } = this.config;
        const screenSel = selectors && selectors.screenPresenceSelector;

        if (!screenSel) {
            console.warn(
                `[${displayName}] screenPresenceSelector not configured — skipping app functionality check.\n` +
                `  Add it to apps/${appName}/config/app.${platform}.json under templates.${componentKey}.screenPresenceSelector`
            );
            return;
        }

        const visible = await $(screenSel).isExisting().catch(() => false);
        expect(visible)
            .withContext(
                `[${displayName}] Expected screen to be visible (selector: ${screenSel}). ` +
                `This may indicate a navigation error or that the screen was not reached.`
            )
            .toBe(true);
    }

    async validateAdFunctionality() {
        // Selector comes from config (navigation.advertisementLabel) with platform fallbacks.
        const configSel = this.config.navigation && this.config.navigation.advertisementLabel;
        const sel = configSel || (
            driver.isAndroid
                ? 'android=new UiSelector().textContains("ADVERTISEMENT")'
                : '-ios predicate string:name == "ADVERTISEMENT"'
        );

        const els = await $$(sel).catch(() => []);
        if (els.length > 0) {
            throw new Error(
                `[${this.config.displayName}] Ad slot found on a no-ad screen — ` +
                `GAM targeting misconfiguration. Found ${els.length} ADVERTISEMENT label(s).`
            );
        }
    }
}

module.exports = NoAdPanelTemplate;
