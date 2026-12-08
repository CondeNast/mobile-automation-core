'use strict';

// Collection flow gate: a successful click is not proof that the modal closed.
class AdDebuggerOverlay {
    async isOpen(selectors) {
        const markers = [...new Set([
            selectors.adDebugInfoHeader, selectors.adDebugJsonText, selectors.adDebugJsonTextFallback,
        ].filter(Boolean))];
        if (!markers.length) throw new Error('Ad debugger visibility markers are not configured');
        for (const selector of markers) {
            for (const element of await $$(selector)) {
                if (await element.isDisplayed()) return true;
            }
        }
        return false;
    }

    async assertClosed(selectors) {
        if (await this.isOpen(selectors)) {
            throw new Error('Ad debugger is still open; refusing to scroll the JSON overlay');
        }
    }

    async close(selectors) {
        const candidates = [...new Set([
            selectors.closeOverlayButton, selectors.closeOverlayButtonFallback,
        ].filter(Boolean))];
        for (let attempt = 0; attempt < 3; attempt++) {
            if (!await this.isOpen(selectors)) return true;
            const visible = [];
            for (const selector of candidates) {
                for (const element of await $$(selector)) {
                    if (!await element.isDisplayed()) continue;
                    const rect = await driver.getElementRect(element.elementId);
                    if (rect.width > 0 && rect.height > 0 && rect.y >= 0) visible.push({ element, rect });
                }
            }
            // The modal's X is at the top. A lower Close can belong to a feed tooltip.
            visible.sort((a, b) => a.rect.y - b.rect.y || b.rect.x - a.rect.x);
            if (!visible.length) return false;
            try {
                await visible[0].element.click();
                await driver.waitUntil(async () => !await this.isOpen(selectors), {
                    timeout: 5000, interval: 250,
                    timeoutMsg: 'Ad debugger header/JSON remained visible after clicking Close',
                });
                return true;
            } catch (_) {
                // Reacquire after animation or an ineffective click. No scrolling is allowed.
            }
        }
        return !await this.isOpen(selectors);
    }
}

module.exports = AdDebuggerOverlay;
