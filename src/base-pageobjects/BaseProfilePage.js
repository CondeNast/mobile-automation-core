'use strict';

const Page = require('../core/Page');

/**
 * Base profile page object.
 * Navigates from the profile screen into Settings.
 *
 * Required config keys (navigation):
 *   settingsButton — Settings entry point on the profile screen
 */
class BaseProfilePage extends Page {
    constructor(config) {
        super();
        this.config = config;
    }

    get _nav() { return this.config.navigation || {}; }

    get settingsButton() { return $(this._nav.settingsButton); }

    async tapSettings() {
        const btn = await this.settingsButton;
        await btn.waitForDisplayed({ timeout: 10000 });
        await btn.click();
        await driver.pause(3000);
    }
}

module.exports = BaseProfilePage;
