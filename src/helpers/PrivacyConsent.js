'use strict';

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

async function findVisible(text, web = false) {
    for (const selector of textSelectors(text, web)) {
        let elements;
        try { elements = await $$(selector); } catch (_) { continue; }
        for (const element of elements) {
            if (await element.isDisplayed().catch(() => false)) return element;
        }
    }
    return null;
}

async function savePrivacyChoicesIfPresent(waitForPage = false, web = false) {
    let heading = await findVisible('Your Privacy Choices', web);
    if (!heading && waitForPage) {
        try {
            await driver.waitUntil(async () => Boolean(heading = await findVisible('Your Privacy Choices', web)), {
                timeout: 3000, interval: 250,
            });
        } catch (_) { return false; } // This optional follow-up page may not appear.
    }
    if (!heading) return false;
    let save;
    await driver.waitUntil(async () => Boolean(save = await findVisible('Save', web)), {
        timeout: 10000, interval: 250, timeoutMsg: 'Privacy Choices appeared but Save was not visible',
    });
    await save.click();
    await driver.waitUntil(async () =>
        !await findVisible('Your Privacy Choices', web) && !await findVisible('Save', web), {
        timeout: 10000, interval: 250, timeoutMsg: 'Privacy Choices remained visible after clicking Save',
    });
    console.log('  [Privacy] Save clicked; Privacy Choices dismissed.');
    return true;
}

/** Handle I Accept followed by the optional Privacy Choices → Save page. */
async function handlePrivacyInContext(web = false) {
    const accept = await findVisible('I Accept', web);
    if (!accept) return savePrivacyChoicesIfPresent(false, web);
    await accept.click();
    await driver.waitUntil(async () => !await findVisible('I Accept', web), {
        timeout: 10000, interval: 250, timeoutMsg: 'Privacy page remained visible after clicking I Accept',
    });
    console.log('  [Privacy] I Accept clicked; privacy page dismissed.');
    await savePrivacyChoicesIfPresent(true, web);
    return true;
}

async function acceptPrivacyIfPresent() {
    let original = 'NATIVE_APP';
    if (typeof driver.getContext === 'function') original = await driver.getContext();
    let handled = await handlePrivacyInContext(String(original).includes('WEBVIEW'));
    if (typeof driver.getContexts !== 'function' || typeof driver.switchContext !== 'function') return handled;
    let contexts;
    try { contexts = await driver.getContexts(); } catch (_) { return handled; }
    const webviews = contexts.map(context => typeof context === 'string' ? context : context.id)
        .filter(id => id && id.includes('WEBVIEW') && id !== original);
    for (const context of webviews) {
        try { await driver.switchContext(context); } catch (_) { continue; }
        try {
            let contextHandled = await handlePrivacyInContext(true);
            // Embedded consent can live inside an iframe within the WebView.
            if (!contextHandled && typeof driver.switchToFrame === 'function') {
                const frames = await $$('iframe');
                for (const frame of frames.slice(0, 5)) {
                    try { await driver.switchToFrame(frame); } catch (_) { continue; }
                    try { contextHandled = await handlePrivacyInContext(true); }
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
    return handled;
}

module.exports = { acceptPrivacyIfPresent };
