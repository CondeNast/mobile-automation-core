'use strict';

const TRACKING_ALERT_PATTERN = /track\s*(your\s*)?activity|app\s*tracking\s*transparency|across\s+(other\s+)?companies['’]?\s+apps\s+and\s+websites/i;

async function readAlertText() {
    if (typeof driver.getAlertText !== 'function') return null;
    try { return String(await driver.getAlertText()); }
    catch (_) { return null; }
}

async function waitForAlertTransition(previousText, options) {
    const timeout = Number(options.verifyTimeoutMs) || 2000;
    const interval = Number(options.verifyPollIntervalMs) || 200;
    let remainingText = previousText;
    if (typeof driver.waitUntil !== 'function') return readAlertText();
    try {
        await driver.waitUntil(async () => {
            remainingText = await readAlertText();
            return remainingText === null || remainingText !== previousText;
        }, { timeout, interval });
    } catch (_) { remainingText = await readAlertText(); }
    return remainingText;
}

async function clickFirstVisible(selectors) {
    for (const selector of selectors) {
        try {
            const element = await $(selector);
            if (!await element.isDisplayed().catch(() => false)) continue;
            await element.click();
            return true;
        } catch (_) {}
    }
    return false;
}

async function attemptAlertAction(previousText, action, options) {
    try { await action(); }
    catch (_) { return { resolvedCurrent: false, remainingText: previousText }; }
    const remainingText = await waitForAlertTransition(previousText, options);
    return {
        resolvedCurrent: remainingText === null || remainingText !== previousText,
        remainingText,
    };
}

/**
 * Resolves one currently visible iOS system alert using semantic routing.
 * Tracking permission is accepted; non-tracking alerts are touched only when
 * dismissNonTracking is explicitly enabled by the calling flow.
 */
async function resolveIOSSystemAlertIfPresent(options = {}) {
    if (driver.isAndroid) return { found: false, resolvedCurrent: false, remainingText: null };
    const alertText = await readAlertText();
    if (alertText === null) return { found: false, resolvedCurrent: false, remainingText: null };

    const tracking = TRACKING_ALERT_PATTERN.test(alertText);
    if (!tracking && !options.dismissNonTracking) {
        return { found: true, kind: 'other', resolvedCurrent: false, remainingText: alertText };
    }

    const strategies = tracking
        ? [
            async () => driver.acceptAlert(),
            async () => driver.executeScript('mobile: alert', { action: 'accept' }),
            async () => {
                if (!await clickFirstVisible(options.trackingAllowSelectors || [])) {
                    throw new Error('Configured Allow control was not visible');
                }
            },
        ]
        : [
            async () => driver.dismissAlert(),
            async () => driver.executeScript('mobile: alert', { action: 'dismiss' }),
            async () => {
                if (!await clickFirstVisible(options.dismissSelectors || [])) {
                    throw new Error('Configured dismiss control was not visible');
                }
            },
        ];

    for (const strategy of strategies) {
        const result = await attemptAlertAction(alertText, strategy, options);
        if (result.resolvedCurrent) {
            console.log(tracking
                ? '  [iOS Alert] Tracking permission accepted.'
                : '  [iOS Alert] Blocking non-tracking alert dismissed.');
            return {
                found: true,
                kind: tracking ? 'tracking' : 'other',
                ...result,
            };
        }
    }

    return {
        found: true,
        kind: tracking ? 'tracking' : 'other',
        resolvedCurrent: false,
        remainingText: alertText,
    };
}

module.exports = { resolveIOSSystemAlertIfPresent, TRACKING_ALERT_PATTERN };
