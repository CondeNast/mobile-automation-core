'use strict';

const { resolveIOSSystemAlertIfPresent } = require('./IOSSystemAlert');

const failedWebViewContexts = new WeakMap();

function textSelectors(text, web = false) {
    const quoted = JSON.stringify(text);
    if (web) {
        return text === 'Your Privacy Choices'
            ? [`//*[normalize-space(.)=${quoted} and not(self::button or ancestor::button or .//button or @role="button")]`]
            : [`//*[self::button or self::input or @role="button"][normalize-space(.)=${quoted} or @value=${quoted} or @aria-label=${quoted}]`];
    }
    return driver.isAndroid
        ? [`~${text}`, `android=new UiSelector().text(${quoted})`, `android=new UiSelector().description(${quoted})`]
        : [`~${text}`, `-ios predicate string:label == ${quoted} OR name == ${quoted}`];
}

async function findVisible(text, web = false, configuredSelectors = []) {
    const selectors = web
        ? textSelectors(text, true)
        : [...configuredSelectors.filter(Boolean), ...textSelectors(text, false)];
    for (const selector of [...new Set(selectors)]) {
        let elements;
        try { elements = await $$(selector); } catch (_) { continue; }
        for (const element of elements) {
            if (await element.isDisplayed().catch(() => false)) return element;
        }
    }
    return null;
}

async function resolveBlockingIOSAlert(options = {}) {
    const result = await resolveIOSSystemAlertIfPresent({
        ...(options.systemAlertOptions || {}),
        dismissNonTracking: true,
    });
    if (result.found && !result.resolvedCurrent) {
        throw new Error(`iOS system alert is still blocking privacy consent: ${result.remainingText}`);
    }
    return result.resolvedCurrent;
}

async function savePrivacyChoicesIfPresent(waitForPage = false, web = false, options = {}) {
    let heading = await findVisible('Your Privacy Choices', web);
    if (!heading && waitForPage) {
        try {
            await driver.waitUntil(async () => Boolean(heading = await findVisible('Your Privacy Choices', web)), {
                timeout: 3000, interval: 250,
            });
        } catch (_) { return false; } // This optional follow-up page may not appear.
    }
    if (!heading) return false;
    let save = await findVisible('Save', web);
    if (!save && !waitForPage) return false;
    if (!save) {
        await driver.waitUntil(async () => {
            save = await findVisible('Save', web);
            if (save) return true;
            heading = await findVisible('Your Privacy Choices', web);
            return !heading;
        }, {
            timeout: 10000, interval: 250,
            timeoutMsg: 'Privacy Choices appeared but neither Save nor dismissal was observed',
        });
    }
    // Some builds dismiss the complete consent surface after I Accept instead
    // of rendering the optional Save page.
    if (!save) return false;
    const maxAttempts = Math.max(1, Number(options.saveMaxAttempts) || 3);
    const retryIntervalMs = Math.max(1, Number(options.saveRetryIntervalMs) || 1000);
    let lastClickError = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        // Always reacquire Save. The tracking prompt can rebuild the consent
        // screen, making the element used before Allow stale.
        save = await findVisible('Save', web);
        if (!save) {
            heading = await findVisible('Your Privacy Choices', web);
            if (!heading) {
                console.log('  [Privacy] Privacy Choices dismissed.');
                return true;
            }
        } else {
            try {
                console.log(`  [Privacy] Clicking Save (attempt ${attempt}/${maxAttempts}).`);
                await save.click();
                lastClickError = null;
            } catch (error) {
                lastClickError = error;
            }
        }

        // Give iOS enough time to surface ATT. If it appears, resolve it before
        // inspecting the consent page again.
        await driver.pause(retryIntervalMs);
        await resolveBlockingIOSAlert(options);

        heading = await findVisible('Your Privacy Choices', web);
        save = await findVisible('Save', web);
        if (!heading && !save) {
            console.log('  [Privacy] Save completed; Privacy Choices dismissed.');
            return true;
        }
    }

    const detail = lastClickError ? ` Last click error: ${lastClickError.message}` : '';
    throw new Error(
        `Privacy Choices remained visible after ${maxAttempts} verified Save attempts.${detail}`
    );
}

async function isNativePrivacySurfaceVisible(titleSelectors = []) {
    return Boolean(
        await findVisible('Your Privacy Choices', false, titleSelectors)
        || await findVisible('I Accept', false)
    );
}

async function waitForNativePrivacyDismissal(options = {}) {
    const titleSelectors = Array.isArray(options.titleSelectors) ? options.titleSelectors : [];
    if (titleSelectors.length === 0) return;
    const timeout = Number(options.dismissTimeoutMs) || 10000;
    const interval = Number(options.dismissPollIntervalMs) || 250;
    const requiredStablePolls = Math.max(1, Number(options.dismissStablePolls) || 2);
    let stablePolls = 0;

    await driver.waitUntil(async () => {
        await resolveBlockingIOSAlert(options);
        if (await isNativePrivacySurfaceVisible(titleSelectors)) {
            stablePolls = 0;
            return false;
        }
        stablePolls++;
        return stablePolls >= requiredStablePolls;
    }, {
        timeout,
        interval,
        timeoutMsg: 'Privacy consent action completed but the overlay still blocks the app',
    });
}

async function closeLegacyNativePrivacyIfPresent(options = {}) {
    const titleSelectors = Array.isArray(options.titleSelectors) ? options.titleSelectors : [];
    const closeSelectors = Array.isArray(options.closeSelectors) ? options.closeSelectors : [];
    if (closeSelectors.length === 0) return false;
    if (!await isNativePrivacySurfaceVisible(titleSelectors)) return false;

    const close = await findVisible('Close', false, closeSelectors);
    if (!close) {
        throw new Error(
            'Privacy overlay is visible but no actionable I Accept, Save, or Close control was found'
        );
    }
    await close.click();
    await waitForNativePrivacyDismissal(options);
    console.log('  [Privacy] Legacy Close clicked; privacy overlay verified dismissed.');
    return true;
}

/** Handle I Accept followed by the optional Privacy Choices → Save page. */
async function handlePrivacyInContext(web = false, acceptSelectors = [], options = {}) {
    const accept = await findVisible('I Accept', web, acceptSelectors);
    if (!accept) return savePrivacyChoicesIfPresent(false, web, options);
    await accept.click();
    await driver.waitUntil(async () => {
        await resolveBlockingIOSAlert(options);
        return !await findVisible('I Accept', web);
    }, {
        timeout: 10000, interval: 250, timeoutMsg: 'Privacy page remained visible after clicking I Accept',
    });
    console.log('  [Privacy] I Accept clicked; privacy page dismissed.');
    await savePrivacyChoicesIfPresent(true, web, options);
    return true;
}

/**
 * @param {object} [options]
 * @param {string[]} [options.acceptSelectors] configured native selectors
 * @param {boolean} [options.allowWebView=true] whether consent may be read through a WebView
 * @param {number} [options.nativePollTimeoutMs=0] bounded wait for a delayed native consent screen
 * @param {number} [options.nativePollIntervalMs=250] native polling interval
 * @param {string[]} [options.titleSelectors] configured native privacy-title selectors
 * @param {string[]} [options.closeSelectors] configured native legacy-close selectors
 * @param {number} [options.dismissTimeoutMs=10000] verified-dismissal timeout
 * @param {number} [options.dismissPollIntervalMs=250] verified-dismissal polling interval
 * @param {number} [options.dismissStablePolls=2] consecutive absent polls required
 * @param {number} [options.saveMaxAttempts=3] bounded Privacy Choices Save attempts
 * @param {number} [options.saveRetryIntervalMs=1000] delay before reacquiring Save
 */
async function acceptPrivacyIfPresent(options = {}) {
    const acceptSelectors = Array.isArray(options.acceptSelectors) ? options.acceptSelectors : [];
    const allowWebView = options.allowWebView !== false;
    const nativePollTimeoutMs = Number(options.nativePollTimeoutMs) || 0;
    const nativePollIntervalMs = Number(options.nativePollIntervalMs) || 250;
    let original = 'NATIVE_APP';
    if (typeof driver.getContext === 'function') original = await driver.getContext();
    const originalIsWebView = String(original).includes('WEBVIEW');
    let handled = await handlePrivacyInContext(originalIsWebView,
        originalIsWebView ? [] : acceptSelectors, options);
    if (!handled && !originalIsWebView && nativePollTimeoutMs > 0) {
        try {
            await driver.waitUntil(async () => Boolean(
                handled = await handlePrivacyInContext(false, acceptSelectors, options)
            ), {
                timeout: nativePollTimeoutMs,
                interval: nativePollIntervalMs,
                timeoutMsg: 'Native privacy consent did not appear within the configured polling window',
            });
        } catch (_) {
            // The privacy page is optional. Continue without failing when it does not appear.
        }
    }
    if (handled) {
        await waitForNativePrivacyDismissal(options);
        return true;
    }
    if (!allowWebView || typeof driver.getContexts !== 'function'
        || typeof driver.switchContext !== 'function') {
        return closeLegacyNativePrivacyIfPresent(options);
    }
    let contexts;
    try { contexts = await driver.getContexts(); }
    catch (_) { return closeLegacyNativePrivacyIfPresent(options); }
    let failedContexts = failedWebViewContexts.get(driver);
    if (!failedContexts) {
        failedContexts = new Set();
        failedWebViewContexts.set(driver, failedContexts);
    }
    const webviews = contexts.map(context => typeof context === 'string' ? context : context.id)
        .filter(id => id && id.includes('WEBVIEW') && id !== original && !failedContexts.has(id));
    for (const context of webviews) {
        try {
            await driver.switchContext(context);
        } catch (error) {
            failedContexts.add(context);
            console.warn(`  [Privacy] Skipping unavailable WebView ${context} for the remainder of this session: ${error.message}`);
            continue;
        }
        try {
            let contextHandled = await handlePrivacyInContext(true, [], options);
            // Embedded consent can live inside an iframe within the WebView.
            if (!contextHandled && typeof driver.switchToFrame === 'function') {
                const frames = await $$('iframe');
                for (const frame of frames.slice(0, 5)) {
                    try { await driver.switchToFrame(frame); } catch (_) { continue; }
                    try { contextHandled = await handlePrivacyInContext(true, [], options); }
                    finally {
                        try { await driver.switchToFrame(null); }
                        catch (error) { if (!contextHandled) throw error; }
                    }
                    if (contextHandled) break;
                }
            }
            if (contextHandled) handled = true;
            else continue;
        } finally {
            await driver.switchContext(original);
        }
        if (handled) break;
    }
    if (handled) {
        await waitForNativePrivacyDismissal(options);
        return true;
    }
    return closeLegacyNativePrivacyIfPresent(options);
}

module.exports = { acceptPrivacyIfPresent };
