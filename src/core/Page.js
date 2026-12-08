/**
 * Base Page class — shared across all apps.
 * All app-specific page objects extend this.
 * Provides shared wait helpers, scroll utilities, and element interaction patterns.
 */
class Page {
    async waitForElement(selector, timeout = undefined) {
        const el = await $(selector);
        await el.waitForDisplayed({ timeout });
        return el;
    }

    async tapElement(selector, timeout = undefined) {
        const el = await this.waitForElement(selector, timeout);
        await el.click();
    }

    async typeIntoField(selector, text) {
        const el = await this.waitForElement(selector);
        await el.clearValue();
        await el.setValue(text);
        try {
            await driver.hideKeyboard();
        } catch (_) {}
    }

    async scrollDown() {
        const { width, height } = await driver.getWindowSize();
        await driver.action('pointer')
            .move({ x: width / 2, y: height * 0.8 })
            .down()
            .move({ x: width / 2, y: height * 0.2 })
            .up()
            .perform();
    }

    async isElementVisible(selector) {
        try {
            const el = await $(selector);
            return await el.isDisplayed();
        } catch (_) {
            return false;
        }
    }

    async pause(ms) {
        await driver.pause(ms);
    }
}

module.exports = Page;
