'use strict';

const Page = require('../core/Page');

/**
 * Base settings page object.
 * Navigates from Settings into the Debug Tool.
 *
 * Required config keys (navigation):
 *   debugToolButton — entry point to the ad debug tool inside Settings
 *   backButton      — (iOS) back navigation button; Android uses driver.back()
 */
class BaseSettingsPage extends Page {
    constructor(config) {
        super();
        this.config = config;
    }

    get _nav() { return this.config.navigation || {}; }

    get debugToolButton() { return $(this._nav.debugToolButton); }

    async tapDebugTool() {
        const btn = await this.debugToolButton;
        await btn.waitForDisplayed({ timeout: 10000 });
        await btn.click();
        await driver.pause(3000);
    }

    async tapBack() {
        if (driver.isAndroid) {
            await driver.back();
        } else if (this._nav.backButton) {
            try { await (await $(this._nav.backButton)).click(); } catch (_) {}
        }
        await driver.pause(1500);
    }
}

module.exports = BaseSettingsPage;
