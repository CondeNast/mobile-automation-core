'use strict';

const fs = require('node:fs');
const path = require('node:path');

function format(value) {
    if (value === undefined) return '<missing>';
    // Array comparisons are stored as canonical JSON strings by validators.
    if (typeof value === 'string' && /^[\[{]/.test(value)) {
        try { return JSON.stringify(JSON.parse(value)); } catch (_) {}
    }
    return JSON.stringify(value);
}

function writeLines(lines, { outputDir, log = console.log } = {}) {
    for (const line of lines) log(line);
    if (outputDir) {
        fs.mkdirSync(outputDir, { recursive: true });
        fs.appendFileSync(path.join(outputDir, 'json-validation.log'), lines.join('\n') + '\n', 'utf8');
    }
}

function logJsonValidation({ ctx, expectedFile, payload = {}, outputDir, log }) {
    const lines = [`[JSON validation] ${ctx.adId} | ${ctx.displayName || ctx.adId} | expected file=${expectedFile || '<unresolved>'}`];
    const counts = { passed: 0, failed: 0, skipped: 0 };
    for (const assertion of ctx.assertions) {
        const status = { PASSED: 'PASS', FAILED: 'FAIL', SKIPPED: 'SKIP' }[assertion.status];
        counts[assertion.status.toLowerCase()]++;
        const field = assertion.name.replace(/_(?:available|integer|array)$/, '');
        const observed = field !== assertion.name && Object.hasOwn(payload, field)
            ? ` | observed value=${format(payload[field])}` : '';
        lines.push(`[${status}] ${ctx.adId} | ${assertion.name} | expected=${format(assertion.expected)} | actual=${format(assertion.actual)}${observed}`);
    }
    lines.push(`[JSON summary] ${ctx.adId} | ${ctx.passed() ? 'PASS' : 'FAIL'} | passed=${counts.passed} failed=${counts.failed} skipped=${counts.skipped} total=${ctx.assertions.length}`);
    writeLines(lines, { outputDir, log });
}

function logMissingJsonSlots({ page, slots, outputDir, log }) {
    writeLines(slots.map(slot => `[FAIL] ${page}:${slot} | slot_presence | expected="debugger JSON validated" | actual="not validated"`), { outputDir, log });
}

function logJsonPhase({ page, status, message, outputDir, log }) {
    const lines = status === 'ERROR' && typeof message === 'string' && message.includes('\n')
        ? [`[JSON phase ERROR] ${page}`, ...message.split('\n')]
        : [`[JSON phase ${status}] ${page} | ${format(message)}`];
    if (status === 'START' && outputDir) lines.push(`[JSON log] ${path.join(outputDir, 'json-validation.log')}`);
    writeLines(lines, { outputDir, log });
}

function logJsonPlan({ page, imageCount, midContentCount, expectedFiles = {}, outputDir, log }) {
    const lines = [`[JSON plan] ${page} | images=${Number.isInteger(imageCount) ? imageCount : '<unknown>'} | mid-content ads=${midContentCount} | footer ads=1`];
    if (!midContentCount) {
        lines.push(`[NOT REQUIRED] ${page}:mid_content | ${imageCount} images; mid-content requires more than 28 images`);
    }
    for (let index = 0; index < midContentCount; index++) {
        lines.push(`[WAITING] ${page}:mid_content_${index} | expected file=${expectedFiles.mid_content || '<unresolved>'}`);
    }
    lines.push(`[WAITING] ${page}:footer | expected file=${expectedFiles.footer || '<unresolved>'}`);
    writeLines(lines, { outputDir, log });
}

module.exports = { logJsonValidation, logMissingJsonSlots, logJsonPhase, logJsonPlan };
