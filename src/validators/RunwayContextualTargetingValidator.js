'use strict';

/**
 * Validates GAM contextual targeting fields for a single ad slot.
 *
 * Handles all three expectation categories:
 *   A) Screen-level constants from config  (ctx_template, channel, slot type, platform, content type)
 *   B) Values derived from slot name/index (ctx_slot_name, ctx_slot_instance, pos_instance, slot_name, pos)
 *   C) Format-only checks                  (ctx_slot_rn integer, ctx_page_slug non-empty)
 *
 * Also records the three mandatory AssertionContext checks:
 *   slot_presence, slot_name_contains, slot_type
 * so that ctx.passed() works correctly when this validator is the only contextual validator.
 *
 * @param {object} opts
 * @param {object} opts.payload   - flat key→value map from IOSAdReader / AndroidAdReader
 * @param {object} opts.config    - merged TemplateRegistry config
 * @param {import('../reporting/AssertionContext')} opts.ctx
 * @param {string} opts.slotName  - the expected slot name for this ad (e.g. "mid_content_0")
 */
function validate({ payload, config, ctx, slotName }) {
    const sel        = config.selectors || {};
    const slotType   = config.adSlotType;

    // ── Mandatory: slot presence ────────────────────────────────────────────────
    const observedSlotName = payload.ctx_slot_name || payload.slot_name;
    if (!observedSlotName && !payload.ctx_slot_type) {
        ctx.skip('slot_presence', 'present', 'CONTEXTUAL');
    } else {
        ctx.assert('slot_presence', 'present', 'present', 'CONTEXTUAL');
    }

    // ── Mandatory: slot name contains adSlotType ────────────────────────────────
    if (!observedSlotName) {
        ctx.skip('slot_name_contains', slotType, 'CONTEXTUAL');
    } else {
        ctx.assert(
            'slot_name_contains',
            slotType,
            observedSlotName.includes(slotType) ? slotType : observedSlotName,
            'CONTEXTUAL'
        );
    }

    // ── Mandatory: ctx_slot_type ────────────────────────────────────────────────
    if (!payload.ctx_slot_type) {
        ctx.skip('slot_type', slotType, 'CONTEXTUAL');
    } else {
        ctx.assert('slot_type', slotType, payload.ctx_slot_type, 'CONTEXTUAL');
    }

    // ── Category A: screen-level constants ─────────────────────────────────────

    // ctx_template
    if (config.ctx_template) {
        payload.ctx_template
            ? ctx.assert('ctx_template', config.ctx_template, payload.ctx_template, 'CONTEXTUAL')
            : ctx.skip('ctx_template', config.ctx_template, 'CONTEXTUAL');
    }

    // ctx_page_channel  (config.channel → payload.ctx_page_channel)
    if (config.channel) {
        payload.ctx_page_channel
            ? ctx.assert('ctx_page_channel', config.channel, payload.ctx_page_channel, 'CONTEXTUAL')
            : ctx.skip('ctx_page_channel', config.channel, 'CONTEXTUAL');
    }

    // content_type  (config.selectors.content_type or config.content_type)
    const expectedContentType = sel.content_type || config.content_type;
    if (expectedContentType) {
        payload.content_type
            ? ctx.assert('content_type', expectedContentType, payload.content_type, 'CONTEXTUAL')
            : ctx.skip('content_type', expectedContentType, 'CONTEXTUAL');
    }

    // cnt_platform  (config.selectors.cnt_platform)
    if (sel.cnt_platform) {
        payload.cnt_platform
            ? ctx.assert('cnt_platform', sel.cnt_platform, payload.cnt_platform, 'CONTEXTUAL')
            : ctx.skip('cnt_platform', sel.cnt_platform, 'CONTEXTUAL');
    }

    // env_device_type  (config.selectors.env_device_type)
    if (sel.env_device_type) {
        payload.env_device_type
            ? ctx.assert('env_device_type', sel.env_device_type, payload.env_device_type, 'CONTEXTUAL')
            : ctx.skip('env_device_type', sel.env_device_type, 'CONTEXTUAL');
    }

    // pos  — derived: adSlotType with underscores replaced by dashes ("mid-content")
    const expectedPos = slotType ? slotType.replace(/_/g, '-') : null;
    if (expectedPos) {
        payload.pos
            ? ctx.assert('pos', expectedPos, payload.pos, 'CONTEXTUAL')
            : ctx.skip('pos', expectedPos, 'CONTEXTUAL');
    }

    // ── Category B: slot-derived values ────────────────────────────────────────
    if (slotName) {
        const instanceMatch = slotName.match(/_(-?\d+)$/);
        if (instanceMatch) {
            const instanceN      = parseInt(instanceMatch[1], 10);   // 0  for mid_content_0
            const expectedInst   = String(instanceN);                // "0"
            const expectedPosInst = String(instanceN + 1);           // "1"
            const expectedSlotName = `${slotType}_${instanceN + 1}`; // "mid_content_1"

            // ctx_slot_name — exact match
            payload.ctx_slot_name
                ? ctx.assert('ctx_slot_name', slotName, payload.ctx_slot_name, 'CONTEXTUAL')
                : ctx.skip('ctx_slot_name', slotName, 'CONTEXTUAL');

            // ctx_slot_instance — N from slot name
            payload.ctx_slot_instance !== undefined
                ? ctx.assert('ctx_slot_instance', expectedInst, String(payload.ctx_slot_instance), 'CONTEXTUAL')
                : ctx.skip('ctx_slot_instance', expectedInst, 'CONTEXTUAL');

            // pos_instance — N + 1
            payload.pos_instance !== undefined
                ? ctx.assert('pos_instance', expectedPosInst, String(payload.pos_instance), 'CONTEXTUAL')
                : ctx.skip('pos_instance', expectedPosInst, 'CONTEXTUAL');

            // slot_name — adSlotType + "_" + (N + 1)
            payload.slot_name
                ? ctx.assert('slot_name', expectedSlotName, payload.slot_name, 'CONTEXTUAL')
                : ctx.skip('slot_name', expectedSlotName, 'CONTEXTUAL');
        }
    }

    // ── Category C: format-only ─────────────────────────────────────────────────

    // ctx_slot_rn — must be a non-negative integer string
    if (payload.ctx_slot_rn !== undefined) {
        ctx.assert('ctx_slot_rn_format', true, /^\d+$/.test(String(payload.ctx_slot_rn)), 'CONTEXTUAL');
    }

    // ctx_page_slug — must be non-empty when present
    if (payload.ctx_page_slug !== undefined) {
        ctx.assert('ctx_page_slug_present', true, String(payload.ctx_page_slug).length > 0, 'CONTEXTUAL');
    }
}

module.exports = { validate };
