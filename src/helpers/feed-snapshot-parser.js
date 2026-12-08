'use strict';

const { parseStringPromise } = require('xml2js');

function boundsFrom(attrs = {}) {
    if (attrs.bounds) {
        const match = String(attrs.bounds).match(/\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/);
        if (match) {
            const [, left, top, right, bottom] = match.map(Number);
            return {
                x: left, y: top, width: right - left, height: bottom - top,
                cx: Math.floor((left + right) / 2), cy: Math.floor((top + bottom) / 2),
            };
        }
    }

    const x = Number(attrs.x);
    const y = Number(attrs.y);
    const width = Number(attrs.width);
    const height = Number(attrs.height);
    if (![x, y, width, height].every(Number.isFinite)) return null;
    return {
        x, y, width, height,
        cx: x + Math.floor(width / 2), cy: y + Math.floor(height / 2),
    };
}

function walk(node, visitor) {
    if (!node || typeof node !== 'object') return;
    if (node.$) visitor(node.$);
    for (const value of Object.values(node)) {
        if (Array.isArray(value)) value.forEach(child => walk(child, visitor));
        else if (value && typeof value === 'object') walk(value, visitor);
    }
}

function descendants(node) {
    const result = [];
    walk(node, attrs => result.push(attrs));
    return result;
}

function nodeText(attrs = {}) {
    return String(
        attrs.label || attrs.text || attrs['content-desc'] || attrs.name || attrs.value || ''
    ).trim();
}

// Default Vogue home-feed section labels — used when no sectionLabels are passed.
const DEFAULT_SECTION_LABELS = ['RUNWAY', 'FASHION', 'SHOPPING', 'PARTIES', 'BEAUTY'];

// Default chrome labels (nav bar + feed-management UI) — used when no chromeLabels are passed.
const DEFAULT_CHROME_LABELS = [
    'HOME', 'SEARCH', 'PROFILE', 'MENU', 'BACK', 'EDIT',
    'YOUR SECTIONS', 'SELECTED FOR YOU', 'MORE FROM THIS SECTION',
    'MANAGE YOUR FEED', 'REMOVE SECTION FROM YOUR FEED',
];

/**
 * Creates a platform-neutral ordered view of one live Appium accessibility
 * snapshot. Appium serializes this tree internally, but the framework keeps it
 * in memory and never writes diagnostic dump files.
 * Coordinates are used only for ordering inside this snapshot. Module identity
 * is semantic and advertisement identity is intentionally not used for deduping;
 * copied GAM slot names remain the only authoritative ad identity.
 *
 * @param {string}   pageSource    Raw Appium page source XML.
 * @param {number}   screenHeight  Device screen height in points.
 * @param {object}   [opts]
 * @param {string[]} [opts.sectionLabels] App-specific section heading labels to filter out
 *                   (e.g. ['RUNWAY','FASHION']). Defaults to Vogue home-feed labels.
 * @param {string[]} [opts.chromeLabels]  App-specific nav/chrome labels to filter out.
 *                   Defaults to Vogue home-feed chrome labels.
 */
async function parseAccessibilitySnapshot(pageSource, screenHeight, {
    sectionLabels = DEFAULT_SECTION_LABELS,
    chromeLabels  = DEFAULT_CHROME_LABELS,
} = {}) {
    if (!pageSource) return [];

    let parsed;
    try {
        parsed = await parseStringPromise(pageSource, { explicitArray: false });
    } catch (_) {
        return [];
    }

    const cells = [];
    const visit = node => {
        if (!node || typeof node !== 'object') return;
        const attrs = node.$ || {};
        const type = attrs.type || attrs.class || '';
        const isCell = type === 'XCUIElementTypeCell' || type === 'android.view.ViewGroup';

        if (isCell) {
            const rect = boundsFrom(attrs);
            if (rect && rect.y < screenHeight && rect.y + rect.height > 0) {
                const children = descendants(node);
                const mountedAd = children.find(child => /ADVERTISEMENT/i.test(nodeText(child)));
                const advert = children.find(child =>
                    /ADVERTISEMENT/i.test(nodeText(child)) && child.visible !== 'false'
                );
                const debug = children.find(child =>
                    /Ad debug/i.test(nodeText(child)) && child.visible !== 'false'
                );

                // XCUITest retains recycled cells as visible=false. They must not
                // re-enter the feed sequence after leaving the viewport.
                if (mountedAd && !advert) return;

                if (advert) {
                    const advertRect = boundsFrom(advert) || rect;
                    if (advertRect.y < 0 || advertRect.y >= screenHeight) return;
                    cells.push({
                        type: 'ADVERTISEMENT',
                        identity: `visible-ad:${attrs.index || ''}:${Math.round(rect.height)}`,
                        rect,
                        advertRect,
                        debugRect: debug ? boundsFrom(debug) : null,
                    });
                    return;
                }

                const image = children.find(child => {
                    const childType = child.type || child.class || '';
                    return childType === 'XCUIElementTypeImage' || childType === 'android.widget.ImageView';
                });
                const hasImage = Boolean(image);
                const ignoredLabels = [...sectionLabels, 'ADVERTISEMENT'].map(s => s.toUpperCase());
                const ignored = new RegExp(`^(${ignoredLabels.map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})$`, 'i');
                const title = children
                    .map(nodeText)
                    .filter(text => text.length >= 15 && !ignored.test(text) && !/scroll bar/i.test(text))
                    .sort((a, b) => b.length - a.length)[0];

                if (hasImage && title) {
                    cells.push({
                        type: 'MODULE',
                        identity: `module-title:${title.replace(/\s+/g, ' ').slice(0, 300)}`,
                        title: title.slice(0, 90),
                        rect,
                    });
                } else {
                    // A partially clipped cell can legitimately expose only one
                    // child. Report incomplete modules only when the complete
                    // cell is inside the viewport, otherwise wait for the next
                    // overlapping snapshot.
                    const fullyVisible = rect.y >= 0 && rect.y + rect.height <= screenHeight;
                    const clickable = attrs.clickable === 'true' || children.some(child => child.clickable === 'true');
                    if (fullyVisible && clickable && (hasImage || title)) {
                        const semantic = title || nodeText(image) || children
                            .map(child => child['resource-id'] || child.name || child.label || child.text || '')
                            .filter(Boolean)
                            .join('|');
                        if (semantic) {
                            cells.push({
                                type: 'INCOMPLETE_MODULE',
                                identity: `incomplete-module:${String(semantic).replace(/\s+/g, ' ').slice(0, 300)}`,
                                title: title ? title.slice(0, 90) : '',
                                missing: [!hasImage ? 'image' : '', !title ? 'title' : ''].filter(Boolean),
                                rect,
                            });
                        }
                    }
                }
                return;
            }
        }

        for (const value of Object.values(node)) {
            if (Array.isArray(value)) value.forEach(visit);
            else if (value && typeof value === 'object') visit(value);
        }
    };
    visit(parsed);

    // Some Android React Native builds expose ADVERTISEMENT and Ad Debug in
    // separate accessibility layers without an android.view.ViewGroup parent.
    // Discovery already handles this flat shape; retain equivalent candidates
    // so framework phases inspect the ad before scrolling past it.
    const flatNodes = [];
    walk(parsed, attrs => flatNodes.push(attrs));
    const isAndroidSnapshot = flatNodes.some(attrs =>
        String(attrs.class || attrs.type || '').startsWith('android.')
    );
    if (isAndroidSnapshot) {
        const debugNodes = flatNodes.filter(attrs =>
            attrs.displayed !== 'false' &&
            /^Ad debug(?!\s+info)/i.test(nodeText(attrs)) && boundsFrom(attrs)
        );

        // Match discover-home-ads.js: on Android the visible Ad Debug control is
        // itself the authoritative ad observation. React Native frequently omits
        // a usable ADVERTISEMENT node or exposes it as a full-section wrapper.
        for (const debug of debugNodes) {
            const debugRect = boundsFrom(debug);
            if (debugRect.y < 0 || debugRect.y >= screenHeight) continue;
            const containingAd = cells.find(item => {
                if (item.type !== 'ADVERTISEMENT' || !item.rect) return false;
                const debugCenterY = debugRect.y + debugRect.height / 2;
                return debugCenterY >= item.rect.y &&
                    debugCenterY <= item.rect.y + item.rect.height;
            });
            if (containingAd) {
                // A React Native ADVERTISEMENT wrapper can start more than a
                // screen above its nested button. Keep one logical ad and attach
                // the precise tappable bounds instead of creating a phantom ad.
                containingAd.debugRect = debugRect;
                continue;
            }
            if (cells.some(item =>
                item.type === 'ADVERTISEMENT' &&
                Math.abs(item.advertRect.y - debugRect.y) <= 40
            )) continue;
            cells.push({
                type: 'ADVERTISEMENT',
                identity: `android-flat-debug-ad:${debugRect.y}`,
                rect: debugRect,
                advertRect: debugRect,
                debugRect,
            });
        }

        for (const advert of flatNodes.filter(attrs =>
            attrs.displayed !== 'false' && /ADVERTISEMENT/i.test(nodeText(attrs)) && boundsFrom(attrs)
        )) {
            const advertRect = boundsFrom(advert);
            if (advertRect.y < 0 || advertRect.y >= screenHeight) continue;
            // A nearby debug control already represents this Android ad with
            // precise tappable bounds; ignore the less reliable wrapper/label.
            if (debugNodes.some(debug =>
                Math.abs(boundsFrom(debug).y - advertRect.y) < 250
            )) continue;
            if (cells.some(item =>
                item.type === 'ADVERTISEMENT' &&
                Math.abs(item.advertRect.y - advertRect.y) <= 40
            )) continue;

            const nearestDebug = debugNodes
                .map(attrs => ({ attrs, rect: boundsFrom(attrs) }))
                .sort((a, b) =>
                    Math.abs(a.rect.y - advertRect.y) - Math.abs(b.rect.y - advertRect.y)
                )[0];
            cells.push({
                type: 'ADVERTISEMENT',
                identity: `android-flat-ad:${advertRect.y}`,
                rect: advertRect,
                advertRect,
                debugRect: nearestDebug && Math.abs(nearestDebug.rect.y - advertRect.y) < 250
                    ? nearestDebug.rect : null,
            });
        }

        // React Native Android commonly flattens an article card into one
        // clickable ImageView whose content-desc contains the article title.
        // There is no ViewGroup child pair to inspect, but this is the same
        // semantic image+title module that iOS exposes as a Cell.
        const androidChromeLabels = [...chromeLabels, 'ADVERTISEMENT'].map(s => s.toUpperCase());
        const androidChrome = new RegExp(`^(?:${androidChromeLabels.map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})$`, 'i');
        for (const attrs of flatNodes) {
            const type = String(attrs.class || attrs.type || '');
            const title = nodeText(attrs).replace(/\s+/g, ' ').trim();
            const rect = boundsFrom(attrs);
            if (
                type !== 'android.widget.ImageView' || attrs.clickable !== 'true' ||
                attrs.displayed === 'false' || !rect || rect.height < 80 ||
                rect.y >= screenHeight || rect.y + rect.height <= 0 ||
                title.length < 15 || androidChrome.test(title) ||
                /(?:Ad debug|ADVERTISEMENT|profile_btn|settings_button|_tab\b)/i.test(title)
            ) continue;

            const identity = `module-title:${title.slice(0, 300)}`;
            if (cells.some(item => item.identity === identity)) continue;
            cells.push({
                type: 'MODULE',
                identity,
                title: title.slice(0, 90),
                rect,
            });
        }

        // After mid_content_4 React Native switches article cards from ImageView
        // to android.widget.Button with resource-id="content_card_N". These are
        // the same semantic article cards but exposed under a different element type.
        for (const attrs of flatNodes) {
            const type = String(attrs.class || attrs.type || '');
            const resourceId = String(attrs['resource-id'] || '');
            if (type !== 'android.widget.Button' || !/content_card_\d+/.test(resourceId)) continue;
            if (attrs.displayed === 'false') continue;
            const rect = boundsFrom(attrs);
            if (!rect || rect.height < 80 || rect.y >= screenHeight || rect.y + rect.height <= 0) continue;

            // content_card_N is a render position, not article identity. The same
            // position can be recycled for different stories as the virtualized
            // feed advances. Use the accessibility title so overlapping snapshots
            // dedupe the same story without hiding a later card that reused the ID.
            const title = nodeText(attrs).replace(/\s+/g, ' ').trim();
            if (title.length < 15 || androidChrome.test(title) ||
                /(?:Ad debug|ADVERTISEMENT)/i.test(title)) continue;

            const identity = `module-title:${title.slice(0, 300)}`;
            if (cells.some(item => item.identity === identity)) continue;
            cells.push({
                type: 'MODULE',
                identity,
                title: title.slice(0, 90),
                rect,
            });
        }
    }

    // Android accessibility trees contain nested ViewGroups for one card.
    // Collapse semantic duplicates while retaining the smallest useful cell.
    const unique = new Map();
    for (const item of cells.sort((a, b) => a.rect.y - b.rect.y || a.rect.height - b.rect.height)) {
        const key = item.type === 'MODULE' || item.type === 'INCOMPLETE_MODULE'
            ? item.identity
            : `ad:${Math.round(item.advertRect.y / 10)}`;
        if (!unique.has(key)) unique.set(key, item);
    }

    return [...unique.values()].sort((a, b) => {
        const dy = a.rect.y - b.rect.y;
        if (dy !== 0) return dy;
        return a.type === b.type ? 0 : (a.type === 'MODULE' ? -1 : 1);
    });
}

async function extractRenderedSectionNames(pageSource, { chromeLabels = DEFAULT_CHROME_LABELS } = {}) {
    if (!pageSource) return [];
    let parsed;
    try {
        parsed = await parseStringPromise(pageSource, { explicitArray: false });
    } catch (_) {
        return [];
    }

    const chrome = new Set([
        'EDIT', 'BACK', 'DONE', 'SAVE', 'CANCEL', 'OK', 'ADVERTISEMENT',
        ...chromeLabels.map(s => s.toUpperCase()),
    ]);
    const canonical = [];
    const fallback = [];
    walk(parsed, attrs => {
        const text = nodeText(attrs).replace(/\s+/g, ' ').trim();
        const match = text.match(/^IN\s+(.+?)\s*$/i);
        if (match) {
            const name = match[1].trim().toUpperCase();
            if (name && !canonical.includes(name)) canonical.push(name);
            return;
        }
        const upper = text.toUpperCase();
        if (
            text === upper && upper.length >= 3 && upper.length <= 30 &&
            /^[A-Z][A-Z &]+$/.test(upper) && !chrome.has(upper) &&
            !fallback.includes(upper)
        ) fallback.push(upper);
    });
    return canonical.length > 0 ? canonical : fallback;
}

/**
 * Returns configured `IN <SECTION>` headings that are actually visible in this
 * viewport. Unlike extractRenderedSectionNames(), recycled visible=false nodes
 * are ignored so they cannot keep Phase 2 alive after its content has ended.
 */
async function extractVisibleSectionNames(pageSource, screenHeight, configuredSections = []) {
    if (!pageSource) return [];
    let parsed;
    try {
        parsed = await parseStringPromise(pageSource, { explicitArray: false });
    } catch (_) {
        return [];
    }

    const configured = new Set(
        configuredSections.map(name => String(name).replace(/^IN\s+/i, '').trim().toUpperCase())
    );
    const visible = [];
    walk(parsed, attrs => {
        if (attrs.visible === 'false' || attrs.displayed === 'false') return;
        const text = nodeText(attrs).replace(/\s+/g, ' ').trim();
        const match = text.match(/^IN\s+(.+?)\s*$/i);
        if (!match) return;
        const name = match[1].trim().toUpperCase();
        if (configured.size > 0 && !configured.has(name)) return;
        const rect = boundsFrom(attrs);
        if (!rect || rect.y >= screenHeight || rect.y + rect.height <= 0) return;
        if (!visible.includes(name)) visible.push(name);
    });
    return visible;
}

/**
 * Returns viewport bounds for visible accessibility nodes whose semantic text
 * matches the supplied value.  This lets callers correlate markers, headings,
 * and ads from the exact same immutable page-source snapshot.
 */
async function extractVisibleTextRects(pageSource, expectedText, screenHeight, exact = true) {
    if (!pageSource || !expectedText) return [];
    let parsed;
    try {
        parsed = await parseStringPromise(pageSource, { explicitArray: false });
    } catch (_) {
        return [];
    }

    const expected = String(expectedText).replace(/\s+/g, ' ').trim().toUpperCase();
    const rects = [];
    walk(parsed, attrs => {
        if (attrs.visible === 'false' || attrs.displayed === 'false') return;
        const actual = nodeText(attrs).replace(/\s+/g, ' ').trim().toUpperCase();
        const matches = exact ? actual === expected : actual.includes(expected);
        if (!matches) return;
        const rect = boundsFrom(attrs);
        if (rect && rect.y < screenHeight && rect.y + rect.height > 0) rects.push(rect);
    });
    return rects.sort((a, b) => a.y - b.y || a.x - b.x);
}

module.exports = {
    boundsFrom,
    parseAccessibilitySnapshot,
    extractRenderedSectionNames,
    extractVisibleSectionNames,
    extractVisibleTextRects,
};
