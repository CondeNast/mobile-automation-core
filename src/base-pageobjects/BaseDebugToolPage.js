'use strict';

const Page = require('../core/Page');
const { isSessionUnavailable, isTransportTimeout, isConnectionRefused } = require('../helpers/SessionHealth');
const isDeviceFailure = error => isSessionUnavailable(error) || isTransportTimeout(error) || isConnectionRefused(error);

/**
 * Base debug tool page object.
 * Enables the "Show Ad Debug Buttons" toggle and configures ao_test.
 *
 * Required config keys (navigation):
 *   showAdDebugSwitch — direct toggle selector (must not scroll as a selector side effect)
 *   adDebugAoTestInput — ao_test text-field selector
 *   adDebugAoTestValue — value entered into ao_test (defaults to rads_crown_app)
 *   debugToolTopMarker — selector visible at the top of the Debug screen
 *   homeTab           — HOME tab selector used to detect when back-navigation completes
 *   backButton        — (iOS) back button selector; Android uses driver.back()
 */
class BaseDebugToolPage extends Page {
    constructor(config) {
        super();
        this.config = config;
    }

    get _nav() { return this.config.navigation || {}; }

    async enableAdDebugButtons() {
        const showAdDebugSel = this._nav.showAdDebugSwitch;
        const aoTestSelector = this._nav.adDebugAoTestInput || (driver.isAndroid
            ? 'android=new UiSelector().className("android.widget.EditText")'
            : '-ios class chain:**/XCUIElementTypeTextField');
        const aoTestValue = this._nav.adDebugAoTestValue || 'rads_crown_app';
        const { width, height } = await driver.getWindowSize();

        // Check the current viewport before moving. The old iOS flow always
        // scrolled three times even when the switch was already displayed.
        let toggleEl = await this._findVisibleElement(showAdDebugSel);
        if (!toggleEl) {
            // Retries can reopen Debug at a retained lower scroll position.
            // Start the bounded downward search at the top to avoid missing it.
            console.log('  [DebugTool] Restoring Debug screen to the top before locating Ad Debug.');
            await this._scrollToTop(width, height);
            toggleEl = await this._findVisibleElement(showAdDebugSel);
        }
        let visibleToggle = toggleEl || await this._scrollUntilElementVisible(
            showAdDebugSel, width, height, 5
        );
        if (!visibleToggle) {
            throw new Error('[DebugToolPage] Show Ad Debug Buttons was not visible after bounded scrolling');
        }

        let enabled = await this._isSwitchOn(visibleToggle);
        for (let attempt = 0; !enabled && attempt < 3; attempt++) {
            // Flutter may expose a Switch whose setValue succeeds without
            // changing its state. Reacquire the node and click only while OFF.
            visibleToggle = await this._reacquireAdDebugSwitch(showAdDebugSel, width, height);
            if (!visibleToggle) throw new Error('Show Ad Debug Buttons could not be reacquired before enabling');
            if (await this._isSwitchOn(visibleToggle)) { enabled = true; break; }
            await visibleToggle.click();
            await driver.pause(1000);
            visibleToggle = await this._reacquireAdDebugSwitch(showAdDebugSel, width, height);
            if (!visibleToggle) throw new Error('Show Ad Debug Buttons could not be reacquired to confirm its state');
            enabled = await this._isSwitchOn(visibleToggle);
        }
        if (!enabled) throw new Error('Show Ad Debug Buttons remained OFF after 3 attempts');
        console.log('  [DebugTool] Show Ad Debug Buttons is ON.');

        // ao_test is immediately below the toggle in the Debug screen. Again,
        // check first and scroll only if the field has not entered the viewport.
        const existingInput = await this._findVisibleElement(aoTestSelector);
        const aoTestInput = existingInput || await this._scrollUntilElementVisible(
            aoTestSelector, width, height, 3
        );
        if (!aoTestInput) {
            throw new Error('[DebugToolPage] ao_test text box was not visible after enabling Ad Debug');
        }

        const currentValue = String(await aoTestInput.getValue().catch(() => ''));
        if (currentValue !== aoTestValue) {
            await aoTestInput.clearValue().catch(() => {});
            await aoTestInput.setValue(aoTestValue);
            await driver.pause(500);
        }
        const confirmedValue = String(await aoTestInput.getValue().catch(() => ''));
        if (confirmedValue !== aoTestValue) {
            throw new Error(
                `[DebugToolPage] ao_test value was "${confirmedValue}"; expected "${aoTestValue}"`
            );
        }
        console.log(`  [DebugTool] ao_test set to "${aoTestValue}".`);

        await driver.hideKeyboard().catch(() => {});
        await this._scrollToTop(width, height);
    }

    async _reacquireAdDebugSwitch(selector, width, height) {
        // Flutter can rebuild or move the switch after a scroll/toggle. Wait
        // briefly for a fresh node; never reuse the old node or click blindly.
        for (let attempt = 0; attempt < 3; attempt++) {
            const element = await this._findVisibleElement(selector);
            if (element) return element;
            await driver.pause(300);
        }
        console.log('  [DebugTool] Ad Debug switch moved offscreen; restoring its viewport.');
        await this._scrollDebugPage(width, height, false);
        const nearby = await this._findVisibleElement(selector);
        if (nearby) return nearby;
        await this._scrollToTop(width, height);
        return await this._findVisibleElement(selector) ||
            await this._scrollUntilElementVisible(selector, width, height, 5);
    }

    async _findVisibleElement(selector) {
        if (!selector) return null;
        try {
            const elements = await $$(selector);
            for (const element of elements) {
                if (await element.isDisplayed().catch(error => { if (isDeviceFailure(error)) throw error; return false; })) return element;
            }
        } catch (error) { if (isDeviceFailure(error)) throw error; }
        return null;
    }

    async _scrollUntilElementVisible(selector, width, height, maxScrolls) {
        for (let scroll = 0; scroll < maxScrolls; scroll++) {
            await this._scrollDebugPage(width, height, true);
            const element = await this._findVisibleElement(selector);
            if (element) return element;
        }
        return null;
    }

    async _isSwitchOn(element) {
        const value = String(await element.getValue().catch(error => { if (isDeviceFailure(error)) throw error; return ''; }));
        if (value === '1' || value === 'true') return true;
        if (!driver.isAndroid) return false;
        const checked = String(await element.getAttribute('checked').catch(error => { if (isDeviceFailure(error)) throw error; return ''; }));
        return checked === 'true' || checked === '1';
    }

    async _scrollDebugPage(width, height, forward) {
        const x = Math.floor(width / 2);
        const startY = Math.floor(height * (forward ? 0.75 : 0.35));
        const endY = Math.floor(height * (forward ? 0.35 : 0.75));
        await driver.action('pointer')
            .move({ x, y: startY })
            .down().pause(100)
            .move({ x, y: endY }, 500)
            .up().perform();
        await driver.pause(800);
    }

    async _scrollToTop(width, height) {
        const topMarker = this._nav.debugToolTopMarker || (driver.isAndroid
            ? 'android=new UiSelector().textContains("App ID:")'
            : '-ios predicate string:value BEGINSWITH "App ID:"');

        for (let scroll = 0; scroll < 6; scroll++) {
            if (await this._findVisibleElement(topMarker)) return;
            await this._scrollDebugPage(width, height, false);
        }
        if (!await this._findVisibleElement(topMarker)) {
            throw new Error('[DebugToolPage] Could not return Debug screen to the top');
        }
    }

    async navigateBackToHome(maxTaps = 4) {
        const homeTabSel  = this._nav.homeTab;
        const backBtnSel  = this._nav.backButton || '~Back';

        for (let i = 0; i < maxTaps; i++) {
            if (driver.isAndroid) {
                try { await driver.back(); } catch (_) {}
                await driver.pause(2000);
                if (homeTabSel) {
                    try {
                        const home = await $(homeTabSel);
                        if (await home.isExisting().catch(() => false)) break;
                    } catch (_) {}
                }
            } else {
                try {
                    const btn = await $(backBtnSel);
                    if (!await btn.isExisting().catch(() => false)) break;
                    await btn.click();
                    await driver.pause(1500);
                } catch (_) { break; }
            }
        }
    }
}

module.exports = BaseDebugToolPage;
