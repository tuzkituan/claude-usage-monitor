// Run with: node tests/test_usage.mjs
import assert from 'node:assert/strict';
import {
    parseUsage, panelText, formatCountdown, readCredentials, planLabel, evaluateAlerts, worstSeverity,
} from '../extension/usage.js';

const NOW = Date.parse('2026-12-17T05:00:00Z');

const sample = {
    five_hour: {utilization: 28, resets_at: '2026-12-17T06:40:00+00:00'},
    seven_day: {utilization: 1, resets_at: '2026-12-24T05:00:00+00:00'},
    limits: [
        {kind: 'session', percent: 28, percent_precise: 27.7, resets_at: '2026-12-17T06:40:00+00:00', scope: null},
        {kind: 'weekly_all', percent: 1, percent_precise: 0.3, resets_at: '2026-12-24T05:00:00+00:00', scope: null},
        {kind: 'weekly_scoped', percent: 80, resets_at: '2026-12-24T05:00:00+00:00',
            scope: {model: {id: null, display_name: 'Fable'}, surface: null}, scope_key: 'fable'},
    ],
    meter: {show_from: 70, warning: 75, critical: 90},
};

const tests = {
    'parses the limits array'() {
        const r = parseUsage(sample);
        assert.equal(r.ok, true);
        assert.deepEqual(r.limits.map(l => l.label), ['5-hour', 'Weekly', 'Weekly · Fable']);
        assert.equal(r.limits[0].usedPct, 27.7);
        assert.equal(r.limits[2].id, 'weekly_scoped:fable');
        assert.deepEqual(r.limits.map(l => l.severity), ['ok', 'ok', 'warn']);
        assert.equal(worstSeverity(r.limits), 'warn');
    },
    'falls back to five_hour / seven_day'() {
        const r = parseUsage({five_hour: sample.five_hour, seven_day: {utilization: 95, resets_at: null}});
        assert.deepEqual(r.limits.map(l => [l.kind, l.usedPct, l.severity]), [['session', 28, 'ok'], ['weekly', 95, 'crit']]);
    },
    'reports empty or bad payloads'() {
        assert.equal(parseUsage(null).ok, false);
        assert.equal(parseUsage({limits: [], five_hour: null}).ok, false);
    },
    'clamps percentages'() {
        assert.equal(parseUsage({limits: [{kind: 'session', percent: 130}]}).limits[0].usedPct, 100);
    },
    'panel text'() {
        assert.equal(panelText(parseUsage(sample).limits), '28% · 0%');
        assert.equal(panelText([{kind: 'session', usedPct: 50}]), '50%');
    },
    'countdown'() {
        assert.equal(formatCountdown('2026-12-17T06:40:00Z', NOW), '1h40m');
        assert.equal(formatCountdown('2026-12-24T05:00:00Z', NOW), '7d0h');
        assert.equal(formatCountdown('2026-12-17T05:00:30Z', NOW), '1m');
        assert.equal(formatCountdown('2026-12-17T04:00:00Z', NOW), 'now');
        assert.equal(formatCountdown(null, NOW), '--');
    },
    'credentials'() {
        const ok = readCredentials(JSON.stringify({claudeAiOauth: {
            accessToken: 't', expiresAt: NOW + 1000, subscriptionType: 'team', rateLimitTier: 'default_claude_max_5x'}}), NOW);
        assert.deepEqual(ok, {ok: true, token: 't', plan: 'Team · Max 5x'});
        assert.equal(readCredentials(JSON.stringify({claudeAiOauth: {accessToken: 't', expiresAt: NOW - 1}}), NOW).expired, true);
        assert.equal(readCredentials('{}', NOW).ok, false);
        assert.equal(readCredentials('nope', NOW).ok, false);
    },
    'plan label'() {
        assert.equal(planLabel({subscriptionType: 'max', rateLimitTier: 'default_claude_max_20x'}), 'Max 20x');
        assert.equal(planLabel({subscriptionType: 'pro', rateLimitTier: 'default_claude_ai'}), 'Pro');
        assert.equal(planLabel({}), '');
    },
    'alerts fire once per level and on reset'() {
        const state = {};
        const at = (pct, sev) => [{id: 'session', label: '5-hour', usedPct: pct, severity: sev, resetsAt: '2026-12-17T06:00:00Z'}];
        assert.equal(evaluateAlerts(at(50, 'ok'), state, NOW).length, 0);
        const warn = evaluateAlerts(at(80, 'warn'), state, NOW);
        assert.equal(warn[0].message, '5-hour limit 80% used, resets in 1h00m');
        assert.equal(evaluateAlerts(at(82, 'warn'), state, NOW).length, 0);
        assert.equal(evaluateAlerts(at(92, 'crit'), state, NOW)[0].type, 'crit');
        assert.equal(evaluateAlerts(at(85, 'warn'), state, NOW).length, 0);
        assert.equal(evaluateAlerts(at(91, 'crit'), state, NOW).length, 0);
        assert.equal(evaluateAlerts(at(2, 'ok'), state, NOW)[0].type, 'reset');
        assert.deepEqual(state, {});
    },
};

let failed = 0;
for (const [name, fn] of Object.entries(tests)) {
    try {
        fn();
        console.log(`ok   ${name}`);
    } catch (e) {
        failed++;
        console.log(`FAIL ${name}\n${e.message}`);
    }
}
process.exit(failed ? 1 : 0);
