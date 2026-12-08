'use strict';

const { parseStringPromise } = require('xml2js');

async function readGalleryLayout(source) {
    const tree = await parseStringPromise(source);
    const slides = [];
    const childrenOf = node => Object.entries(node).filter(([key]) => key !== '$')
        .flatMap(([, value]) => Array.isArray(value) ? value : [value])
        .filter(value => value && typeof value === 'object');
    const rectOf = attrs => Object.fromEntries(['x', 'y', 'width', 'height'].map(key => [key, Number(attrs[key])]));
    const walk = node => {
        const children = childrenOf(node);
        // Flutter exposes gallery_slide as a semantic leaf. Its image, debugger
        // and bookmark controls are siblings in this item container.
        for (const marker of children.filter(child => child.$?.name === 'gallery_slide')) {
            const attrs = marker.$;
            const match = (attrs.label || '').match(/\b(?:LOOK|DETAILS?)\s+(\d+)\s*\/\s*(\d+)/i);
            if (!match || attrs.visible !== 'true') continue;
            const rect = rectOf(attrs);
            const index = Number(match[1]);
            const total = Number(match[2]);
            if (index < 1 || index > total || !Object.values(rect).every(Number.isFinite) || rect.width <= 0 || rect.height <= 0) continue;
            const debug = children.find(child => child.$?.name === 'Ad debug')?.$;
            const prefix = attrs.label.slice(0, match.index);
            const suffix = attrs.label.slice(match.index + match[0].length);
            slides.push({ index, total, label: attrs.label, isAd: /ADVERTISEMENT/i.test(attrs.label), rect,
                isInlineAd: /ADVERTISEMENT/i.test(prefix),
                isFooter: index === total && /ADVERTISEMENT/i.test(suffix),
                hasModelImage: children.some(child => child.$?.name === 'tappable_image') &&
                    children.some(child => /^bookmark_btn_/.test(child.$?.name || '')),
                debuggerVisible: debug?.visible === 'true', debuggerRect: debug ? rectOf(debug) : null });
        }
        children.forEach(walk);
    };
    walk(tree);
    slides.sort((a, b) => a.index - b.index);
    return slides;
}

module.exports = { readGalleryLayout };
