'use strict';

/**
 * Validates the structural transition between dynamically discovered detail ads.
 * Slot numbers may contain gaps, but must start at the configured first index and
 * increase strictly until the terminal footer is observed.
 */
function classifyDynamicDetailSlot({
    slotName,
    footerSlotName = 'footer_1',
    firstMidContentIndex = 1,
    previousMidContentIndex = null,
    observedSlots = [],
}) {
    const normalized = String(slotName || '').trim();
    if (!normalized) {
        return { valid: false, terminal: false, error: 'Ad Debug payload did not expose a slot name' };
    }

    if (normalized === footerSlotName) {
        if (observedSlots.includes(normalized)) {
            return { valid: false, terminal: true, error: `${footerSlotName} was reported more than once` };
        }
        return { valid: true, terminal: true, kind: 'footer', slotName: normalized };
    }

    const match = normalized.match(/^mid_content_(\d+)$/);
    if (!match) {
        return {
            valid: false,
            terminal: false,
            error: `Unexpected detail slot "${normalized}"`,
        };
    }

    const index = Number(match[1]);
    if (observedSlots.includes(normalized)) {
        return { valid: false, terminal: false, error: `Duplicate detail slot "${normalized}"` };
    }
    if (previousMidContentIndex === null && index !== firstMidContentIndex) {
        return {
            valid: false,
            terminal: false,
            error: `First detail slot must be mid_content_${firstMidContentIndex}, got "${normalized}"`,
        };
    }
    if (previousMidContentIndex !== null && index <= previousMidContentIndex) {
        return {
            valid: false,
            terminal: false,
            error: `Detail slot index must increase after mid_content_${previousMidContentIndex}, got "${normalized}"`,
        };
    }

    return { valid: true, terminal: false, kind: 'mid_content', slotName: normalized, index };
}

function resolveDynamicDetailContext(payload = {}, allowedContexts = {}) {
    const ctxTemplate = String(payload.ctx_template || '').trim();
    const configured = allowedContexts[ctxTemplate];
    const channel = payload.ctx_page_channel || null;
    const contentType = String(payload.content_type || '').trim();
    if (!ctxTemplate || !configured) {
        return {
            valid: false,
            ctxTemplate,
            channel,
            contentType: contentType || null,
            error: `Unsupported detail ctx_template "${ctxTemplate || '(missing)'}"`,
        };
    }
    if (configured.contentType && contentType !== configured.contentType) {
        return {
            valid: false,
            ctxTemplate,
            channel,
            contentType,
            error: `${ctxTemplate}: expected content_type ${configured.contentType}, got "${contentType || '(missing)'}"`,
        };
    }
    return {
        valid: true,
        ctxTemplate,
        channel,
        contentType: configured.contentType || contentType || null,
    };
}

function observedDynamicDetailSlot(payload = {}, { ctxSlotIndexOffset = 0 } = {}) {
    if (payload.slot_name) return payload.slot_name;

    const ctxSlotName = String(payload.ctx_slot_name || '').trim();
    if (!ctxSlotName || ctxSlotIndexOffset === 0) return ctxSlotName;
    if (!Number.isInteger(ctxSlotIndexOffset)) {
        throw new Error('ctxSlotIndexOffset must be an integer');
    }

    const match = ctxSlotName.match(/^(mid_content|footer)_(-?\d+)$/);
    if (!match) return ctxSlotName;
    return `${match[1]}_${Number(match[2]) + ctxSlotIndexOffset}`;
}

/** Every forward numeric jump represents missing dynamic ad coverage. */
function dynamicDetailGapSlots({
    previousMidContentIndex,
    currentMidContentIndex,
}) {
    if (!Number.isInteger(previousMidContentIndex) ||
        !Number.isInteger(currentMidContentIndex) ||
        currentMidContentIndex <= previousMidContentIndex + 1) {
        return [];
    }

    return Array.from(
        { length: currentMidContentIndex - previousMidContentIndex - 1 },
        (_, offset) => `mid_content_${previousMidContentIndex + offset + 1}`
    );
}

function isElementWithinTapViewport(
    rect,
    viewport,
    topRatio,
    bottomRatio,
    minimumVisibleHeightRatio = 0
) {
    if (!rect || !viewport || rect.width <= 0 || rect.height <= 0) return false;
    const safeTop = viewport.height * topRatio;
    const safeBottom = viewport.height * bottomRatio;
    const minimumVisibleHeight = viewport.height * minimumVisibleHeightRatio;
    return rect.height >= minimumVisibleHeight &&
        rect.y >= safeTop && rect.y + rect.height <= safeBottom &&
        rect.x >= 0 && rect.x + rect.width <= viewport.width;
}

module.exports = {
    classifyDynamicDetailSlot,
    resolveDynamicDetailContext,
    observedDynamicDetailSlot,
    dynamicDetailGapSlots,
    isElementWithinTapViewport,
};
