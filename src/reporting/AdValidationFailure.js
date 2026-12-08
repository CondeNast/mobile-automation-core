'use strict';

function adLabel(slot) {
    if (slot === 'footer' || slot === 'footer_0') return 'Footer ad (footer_0)';
    const match = typeof slot === 'string' && slot.match(/^mid_content_(\d+)$/);
    return match ? `Mid-content ad ${Number(match[1]) + 1} (${slot})` : String(slot);
}

function formatAdValidationFailure({ page, model, imageCount, required = [], results = [],
    unexpected = [], stage, logFile, distinctMidContentSlots = false }, error) {
    const title = page === 'collection' ? 'Collection' : page === 'details' ? 'Details' : page;
    const lines = [`${title} page — ad validation FAILED`];
    if (model) lines.push(`Model: ${model}`);
    if (Number.isInteger(imageCount)) {
        const count = required.filter(slot => slot.startsWith('mid_content_')).length;
        lines.push(`Images: ${imageCount} | Expected: ${count} mid-content ad(s) and 1 footer ad`);
        if (!count) lines.push('[NOT REQUIRED] Mid-content — image count is 28 or fewer');
    }
    for (const result of results) {
        lines.push(`[${result.passed ? 'PASS' : 'FAIL'}] ${adLabel(result.slot)}${result.actualSlot && !['footer_0', result.slot].includes(result.actualSlot) ? ` [actual slot: ${result.actualSlot}]` : ''}${result.failedChecks ? ` — ${result.failedChecks} JSON check(s) failed` : ''}`);
    }
    for (const slot of new Set(unexpected)) lines.push(`[FAIL] Unexpected ${adLabel(slot)}`);
    for (const slot of required.filter(slot => !results.some(result => result.slot === slot))) {
        lines.push(`[NOT VALIDATED] ${distinctMidContentSlots && slot.startsWith('mid_content_') ? `Mid-content ad ${Number(slot.split('_').at(-1)) + 1} (distinct slot not captured)` : adLabel(slot)}`);
    }
    if (stage) lines.push(`Stopped at: ${stage}`);
    const reason = typeof error?.message === 'string' ? error.message : 'Unknown error';
    lines.push(`Reason: ${[...new Set(reason.split('\n'))].join('\n')}`);
    if (logFile) lines.push(`Field-by-field results: ${logFile}`);
    return lines.join('\n');
}

module.exports = { adLabel, formatAdValidationFailure };
