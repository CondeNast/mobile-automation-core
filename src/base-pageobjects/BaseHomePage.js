'use strict';

const Page = require('../core/Page');

/**
 * Base home page object.
 * Only implements the methods called by TestSetup: tapProfile().
 * All ad-reading and scrolling is handled by the platform adapters
 * (IOSAdReader, AndroidAdReader, IOSGestures, AndroidGestures) — no
 * duplication here.
 *
 * Required config keys (navigation):
 *   homeTab       — HOME tab selector (used for isDisplayed check)
 *   profileButton — avatar / profile-picture button in the nav bar
 */
class BaseHomePage extends Page {
    constructor(config) {
        super();
        this.config = config;
    }

    get _nav() { return this.config.navigation || {}; }

    get profileButton() { return $(this._nav.profileButton); }
    get homeTabButton()  { return $(this._nav.homeTab); }

    async isDisplayed() {
        return this.isElementVisible(this._nav.homeTab);
    }

    async tapProfile() {
        if (!this._nav.profileButtonFallback || driver.isAndroid) {
            const btn = await this.profileButton;
            await btn.waitForDisplayed({ timeout: 15000 });
            await btn.click();
        } else {
            let target;
            await driver.waitUntil(async () => {
                const primary = await this.profileButton;
                if (await primary.isDisplayed()) { target = { element: primary }; return true; }
                // The native header can expose Profile while the surrounding
                // Flutter platform_view reports visible=false. Verify its exact
                // identity and header bounds instead of guessing a tap location.
                for (const element of await $$(this._nav.profileButtonFallback)) {
                    if (!await element.isEnabled()) continue;
                    if (await element.getAttribute('type') !== 'XCUIElementTypeButton' ||
                        await element.getAttribute('name') !== 'Profile') continue;
                    const rect = await driver.getElementRect(element.elementId);
                    const { width, height } = await driver.getWindowSize();
                    if (![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) ||
                        rect.width < 16 || rect.width > 80 || rect.height < 16 || rect.height > 80 ||
                        rect.x < width * 0.6 || rect.x + rect.width > width ||
                        rect.y < 0 || rect.y + rect.height > height * 0.2) continue;
                    target = { element, rect };
                    return true;
                }
                return false;
            }, { timeout: 15000, interval: 500,
                timeoutMsg: 'Home profile button was not available using profile_btn or the verified native Profile control' });
            if (target.rect) {
                console.log('  [Home] Opening verified native Profile header button.');
                await driver.execute('mobile: tap', { elementId: target.element.elementId,
                    x: Math.round(target.rect.width / 2), y: Math.round(target.rect.height / 2) });
            } else await target.element.click();
        }
        await driver.pause(3000);
    }
}

module.exports = BaseHomePage;
