'use strict';

/**
 * Android-specific ad reading logic. Mirrors the IOSAdReader interface.
 * Confirmed on Pixel 9 / Android 15 / LambdaTest real device.
 *
 * Payload reading uses driver.getPageSource() — the debug overlay renders each
 * GAM field as a separate TextView with text="key: value", which is reliably
 * extractable from the page XML without any clipboard interaction.
 */
class AndroidAdReader {

    async tapVisibleAdDebugButton(selectors) {
        const { height } = await driver.getWindowSize();
        return this._tapIfVisible(selectors, height);
    }

    /**
     * Scrolls the feed until the first ad debug button is visible and taps it.
     * Returns true if tapped, false if maxScrolls exhausted.
     */
    async tapAdDebugButton(selectors, maxScrolls = 30) {
        const { width, height } = await driver.getWindowSize();
        for (let i = 0; i < maxScrolls; i++) {
            if (await this._tapIfVisible(selectors, height)) return true;
            await this._moduleScroll(width, height);
        }
        return false;
    }

    /**
     * After the current overlay is closed, advances past the last ad and finds
     * the next ad debug button. Returns true if tapped, false if exhausted.
     */
    async tapNextAdDebugButton(selectors, maxScrolls = 25) {
        const { width, height } = await driver.getWindowSize();
        await this._moduleScroll(width, height);
        await driver.pause(500);
        for (let i = 0; i < maxScrolls; i++) {
            if (await this._tapIfVisible(selectors, height)) return true;
            await this._moduleScroll(width, height);
        }
        return false;
    }

    /**
     * STEP 2 — Reads ("copies") the GAM debug payload from the open "AD DEBUG INFO"
     * overlay.  Taps the "Copy debug info" button when the selector is available so
     * the automation mirrors the manual tester's workflow, then extracts key→value
     * pairs from the page source XML (TextView text="key: value" attributes).
     *
     * Returns a flat key→value map, or {} if the overlay was not detected.
     *
     * Note: getClipboard() is not used — it is unreliable on Android LambdaTest
     * real devices with WDA.  Page source XML is the stable extraction path.
     */
    async readAdDebugPayload(selectors) {
        await driver.pause(2000); // overlay entrance animation
        let copyClicked = false;

        // Tap "Copy debug info" button to replicate the human-tester workflow step.
        // This also serves as a smoke-test that the overlay is fully rendered.
        // Support both labels used by current app builds: "Copy debug info"
        // and "Copy debug information". Prefer configuration, then fall back
        // to content-description/text contains selectors.
        const copySelectors = [
            selectors && selectors.copyDebugButton,
            'android=new UiSelector().descriptionContains("Copy debug")',
            'android=new UiSelector().textContains("Copy debug")',
        ].filter(Boolean);

        for (const copySelector of [...new Set(copySelectors)]) {
            try {
                const copyBtn = await $(copySelector);
                if (await copyBtn.isExisting().catch(() => false)) {
                    await copyBtn.click();
                    await driver.pause(500);
                    copyClicked = true;
                    break;
                }
            } catch (_) {}
        }

        try {
            const source = await driver.getPageSource();
            const payload = this._parsePageSource(source);
            if (Object.keys(payload).length > 0) return { ...payload, _copyClicked: copyClicked };
        } catch (_) {}
        return { _copyClicked: copyClicked };
    }

    /**
     * Closes the ad debug overlay. Tries primary selector then fallback.
     * Returns true if closed, false if overlay was not found.
     */
    async closeAdDebugOverlay(selectors) {
        const candidates = [selectors.closeOverlayButton, selectors.closeOverlayButtonFallback].filter(Boolean);
        for (const sel of candidates) {
            try {
                const el = await $(sel);
                if (await el.isExisting().catch(() => false)) {
                    await el.click();
                    await driver.pause(1000);
                    return true;
                }
            } catch (_) {}
        }
        return false;
    }

    // ── Private helpers ──────────────────────────────────────────────────────────

    async _tapIfVisible(selectors, height) {
        const candidates = [selectors.adDebugButton, selectors.adDebugButtonFallback].filter(Boolean);
        for (const sel of candidates) {
            try {
                const btns = await $$(sel);
                for (const btn of btns) {
                    if (!await btn.isExisting().catch(() => false)) continue;
                    const r = await driver.getElementRect(btn.elementId).catch(() => null);
                    if (r && r.y >= 0 && r.y < height) {
                        await btn.click();
                        await driver.pause(3000);
                        return true;
                    }
                }
            } catch (_) {}
        }
        return false;
    }

    async _moduleScroll(width, height) {
        await driver.action('pointer')
            .move({ x: Math.floor(width / 2), y: Math.floor(height * 0.55) })
            .down().pause(100)
            .move({ x: Math.floor(width / 2), y: Math.floor(height * 0.20) }, 400)
            .up().perform();
        await driver.pause(800);
    }

    /**
     * Extracts GAM targeting fields from Android page source XML.
     * The debug overlay renders each field as a TextView with text="key: value".
     * Only snake_case keys are kept — filters out UI labels like "Custom Targeting:".
     * Normalises slot_name → ctx_slot_name so assertions match the iOS field name.
     */
    _parsePageSource(source) {
        const payload = {};
        for (const match of source.match(/text="([^"]+)"/g) || []) {
            const text = match.slice(6, -1);
            const colonIdx = text.indexOf(': ');
            if (colonIdx < 1 || colonIdx > 40) continue;
            const key = text.slice(0, colonIdx).trim();
            const val = text.slice(colonIdx + 2).trim();
            if (/^[a-z][a-z0-9_]*$/.test(key)) payload[key] = val;
        }
        if (payload.slot_name && !payload.ctx_slot_name) {
            payload.ctx_slot_name = payload.slot_name;
        }
        return payload;
    }
}

module.exports = AndroidAdReader;
