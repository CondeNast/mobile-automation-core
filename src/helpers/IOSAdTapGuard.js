'use strict';

const { parseStringPromise } = require('xml2js');

const rectangle = attributes => Object.fromEntries(['x', 'y', 'width', 'height']
    .map(key => [key, Number(attributes[key])]));

async function assertAdTapSource(source, rect, windowSize, { allowGallery = false, galleryIndex } = {}) {
    const tree = await parseStringPromise(source);
    const buttons = [];
    const models = [];
    const contentFrames = [];
    const scrollFrames = [];
    const ownedGalleryButtons = [];
    let inGallery = false;
    const walk = node => {
        if (!node || typeof node !== 'object') return;
        const attributes = node.$ || {};
        if (attributes.name === 'refresh_indicator') contentFrames.push(rectangle(attributes));
        if (attributes.type === 'XCUIElementTypeScrollView' && attributes.accessible !== 'false') scrollFrames.push(rectangle(attributes));
        if (attributes.visible === 'true') {
            if (attributes.name === 'gallery_slide') inGallery = true;
            if (['show_item_card', 'tappable_image'].includes(attributes.name) &&
                !/\bADVERTISEMENT\b/.test(attributes.label || '')) models.push(rectangle(attributes));
        }
        const children = Object.entries(node).filter(([key]) => key !== '$')
            .flatMap(([, value]) => Array.isArray(value) ? value : [value]);
        // Flutter can wrap the label or button in an extra semantic container.
        // Search only a small local subtree, not the whole page, for ad context.
        const localNodes = [];
        const collectLocal = (value, depth) => {
            if (!value || typeof value !== 'object') return;
            localNodes.push(value);
            if (depth === 0) return;
            for (const [key, child] of Object.entries(value)) {
                if (key !== '$') (Array.isArray(child) ? child : [child]).forEach(item => collectLocal(item, depth - 1));
            }
        };
        children.forEach(child => collectLocal(child, 1));
        const marker = children.find(child => child?.$?.name === 'gallery_slide')?.$;
        const index = marker?.label?.match(/\b(?:LOOK|DETAILS?)\s+(\d+)\s*\//i);
        if (marker?.visible === 'true' && /ADVERTISEMENT/i.test(marker.label || '') && index && Number(index[1]) === galleryIndex) {
            for (const child of localNodes) {
                if (child?.$?.name === 'Ad debug' && child.$.type === 'XCUIElementTypeButton' && child.$.visible === 'true') {
                    ownedGalleryButtons.push(rectangle(child.$));
                }
            }
        }
        if (localNodes.some(child => child?.$?.visible === 'true' && [child.$.name, child.$.label].some(value =>
            typeof value === 'string' && /\bADVERTISEMENT\b/.test(value)))) {
            for (const child of localNodes) {
                if (child?.$?.name === 'Ad debug' && child.$.type === 'XCUIElementTypeButton' && child.$.visible === 'true') {
                    buttons.push(rectangle(child.$));
                }
            }
        }
        children.forEach(walk);
    };
    walk(tree);
    if (inGallery && !allowGallery) throw new Error('Already in a full-screen model gallery; refusing debugger tap');
    if (allowGallery && !inGallery) throw new Error('Expected full-screen gallery ad context; refusing debugger tap');
    if (allowGallery && galleryIndex !== undefined && !ownedGalleryButtons.some(button =>
        ['x', 'y', 'width', 'height'].every(key => Math.abs(button[key] - rect[key]) <= 1))) {
        const error = new Error(`Debugger does not belong to gallery item ${galleryIndex}`);
        error.code = 'GALLERY_TARGET_MISMATCH';
        throw error;
    }
    if (!buttons.some(button => ['x', 'y', 'width', 'height'].every(key => Math.abs(button[key] - rect[key]) <= 1))) {
        throw new Error('Debugger bounds do not match a visible ADVERTISEMENT control in fresh screen XML');
    }
    const point = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    if (models.some(model => model.width > 0 && model.height > 0 &&
        point.x >= model.x && point.x < model.x + model.width && point.y >= model.y && point.y < model.y + model.height)) {
        throw new Error('Debugger tap overlaps a model image in fresh screen XML; refusing tap');
    }
    // Some Flutter snapshots report scroll descendants in a scaled local frame,
    // while refresh_indicator retains the real on-screen content viewport.
    // Resolve the transform from those two frames, never from a fixed device ratio.
    const valid = frame => Object.values(frame).every(Number.isFinite) && frame.width > 0 && frame.height > 0;
    const frames = contentFrames.filter(frame => valid(frame) && windowSize &&
        Math.abs(frame.width - windowSize.width) <= 1 && frame.y >= -1 && frame.y + frame.height <= windowSize.height + 1);
    const scrolls = scrollFrames.filter(valid);
    // XCTest rounds Flutter frame edges independently: the captured Chloé
    // viewport ends at 853 on an 852-point screen. Allow that one-point edge
    // error, but never fall back to raw local coordinates for unresolved frames.
    if (windowSize && contentFrames.length && scrolls.length && frames.length !== 1) {
        throw new Error('Ambiguous Flutter content viewport; refusing debugger tap');
    }
    if (frames.length === 1 && scrolls.length) {
        const viewport = frames[0];
        const matching = scrolls.filter(local => {
            const sx = viewport.width / local.width;
            const sy = viewport.height / local.height;
            return sx >= 1 && sx <= 4 && Math.abs(sx - sy) <= 0.05 &&
                rect.x >= local.x && rect.y >= local.y &&
                rect.x + rect.width <= local.x + local.width + 1 &&
                rect.y + rect.height <= local.y + local.height + 1;
        });
        const unique = [...new Map(matching.map(local => [JSON.stringify(local), local])).values()];
        if (unique.length !== 1) throw new Error('Ambiguous Flutter scroll-coordinate transform; refusing debugger tap');
        const local = unique[0];
        const sx = viewport.width / local.width;
        const sy = viewport.height / local.height;
        if (Math.abs(sx - 1) > 0.05 || Math.abs(sy - 1) > 0.05 ||
            Math.abs(viewport.x - local.x) > 1 || Math.abs(viewport.y - local.y) > 1) {
            if (sx < 1 || sx > 4 || Math.abs(sx - sy) > 0.05) {
                throw new Error('Ambiguous Flutter scroll-coordinate transform; refusing debugger tap');
            }
            const screenRect = { x: viewport.x + (rect.x - local.x) * sx,
                y: viewport.y + (rect.y - local.y) * sy,
                width: rect.width * sx, height: rect.height * sy };
            return { rect: screenRect, transformed: true };
        }
    }
    return { rect, transformed: false };
}

module.exports = { assertAdTapSource };
