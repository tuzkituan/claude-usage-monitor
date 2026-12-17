// Pure helpers shared by the extension and the Node tests: no GNOME imports here.

export const DEFAULT_WARN = 75;
export const DEFAULT_CRIT = 90;

const FALLBACK_WINDOWS = [
    ['five_hour', 'session', '5-hour'],
    ['seven_day', 'weekly', 'Weekly'],
    ['seven_day_opus', 'weekly_opus', 'Weekly · Opus'],
    ['seven_day_sonnet', 'weekly_sonnet', 'Weekly · Sonnet'],
];

function num(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
}

function clampPct(value) {
    return Math.max(0, Math.min(100, value));
}

function labelForLimit(limit) {
    const model = limit.scope?.model?.display_name;
    const surface = limit.scope?.surface?.display_name ?? limit.scope?.surface;
    switch (limit.kind) {
    case 'session':
        return '5-hour';
    case 'weekly_all':
        return 'Weekly';
    case 'weekly_scoped':
        return `Weekly · ${model || (typeof surface === 'string' ? surface : null) || limit.scope_key || 'scoped'}`;
    default:
        return String(limit.kind || 'Limit').replace(/_/g, ' ').replace(/^\w/, c => c.toUpperCase());
    }
}

export function severityFor(usedPct, warn = DEFAULT_WARN, crit = DEFAULT_CRIT) {
    if (usedPct >= crit)
        return 'crit';
    if (usedPct >= warn)
        return 'warn';
    return 'ok';
}

export function worstSeverity(limits) {
    const levels = limits.map(l => l.severity);
    if (levels.includes('crit'))
        return 'crit';
    if (levels.includes('warn'))
        return 'warn';
    return 'ok';
}

// Turns the /api/oauth/usage response into a flat list of limits, in used percent.
export function parseUsage(payload) {
    if (!payload || typeof payload !== 'object')
        return {ok: false, error: 'Unexpected response from the usage API'};

    const warn = num(payload.meter?.warning) ?? DEFAULT_WARN;
    const crit = num(payload.meter?.critical) ?? DEFAULT_CRIT;
    const limits = [];

    if (Array.isArray(payload.limits)) {
        for (const raw of payload.limits) {
            if (!raw || typeof raw !== 'object')
                continue;
            const used = num(raw.percent_precise) ?? num(raw.percent);
            if (used === null)
                continue;
            const usedPct = clampPct(used);
            limits.push({
                id: raw.scope_key ? `${raw.kind}:${raw.scope_key}` : String(raw.kind),
                kind: String(raw.kind),
                label: labelForLimit(raw),
                usedPct,
                resetsAt: typeof raw.resets_at === 'string' ? raw.resets_at : null,
                severity: severityFor(usedPct, warn, crit),
            });
        }
    }

    if (limits.length === 0) {
        for (const [key, kind, label] of FALLBACK_WINDOWS) {
            const win = payload[key];
            const used = win && (num(win.utilization_precise) ?? num(win.utilization));
            if (used === null || used === undefined)
                continue;
            const usedPct = clampPct(used);
            limits.push({
                id: kind,
                kind,
                label,
                usedPct,
                resetsAt: typeof win.resets_at === 'string' ? win.resets_at : null,
                severity: severityFor(usedPct, warn, crit),
            });
        }
    }

    if (limits.length === 0)
        return {ok: false, error: 'No usage limits in the response'};

    return {ok: true, limits, warn, crit};
}

// Panel text: "session% · weekly%" used.
export function panelText(limits) {
    const session = limits.find(l => l.kind === 'session');
    const weekly = limits.find(l => l.kind === 'weekly_all' || l.kind === 'weekly');
    const pct = l => `${Math.round(l.usedPct)}%`;
    if (session && weekly)
        return `${pct(session)} · ${pct(weekly)}`;
    if (session || weekly)
        return pct(session || weekly);
    return pct(limits[0]);
}

export function formatCountdown(resetIso, nowMs = Date.now()) {
    const target = resetIso ? Date.parse(resetIso) : NaN;
    if (!Number.isFinite(target))
        return '--';
    const deltaSec = Math.floor((target - nowMs) / 1000);
    if (deltaSec <= 0)
        return 'now';
    const totalMins = Math.floor(deltaSec / 60);
    const totalHours = Math.floor(totalMins / 60);
    const days = Math.floor(totalHours / 24);
    if (days > 0)
        return `${days}d${totalHours % 24}h`;
    if (totalHours > 0)
        return `${totalHours}h${String(totalMins % 60).padStart(2, '0')}m`;
    return `${Math.max(1, totalMins)}m`;
}

// Reads the claudeAiOauth block of ~/.claude/.credentials.json.
export function readCredentials(text, nowMs = Date.now()) {
    let data;
    try {
        data = JSON.parse(text);
    } catch (_e) {
        return {ok: false, error: 'Cannot parse ~/.claude/.credentials.json'};
    }
    const oauth = data?.claudeAiOauth;
    if (!oauth?.accessToken) {
        return {
            ok: false,
            error: 'Not signed in to Claude Code',
            hint: 'Run `claude` and sign in with your Claude account (API keys have no plan limits)',
        };
    }
    const expiresAt = num(oauth.expiresAt);
    if (expiresAt !== null && expiresAt <= nowMs) {
        return {
            ok: false,
            expired: true,
            error: 'Claude Code token expired',
            hint: 'Run any `claude` command to refresh it',
        };
    }
    return {ok: true, token: oauth.accessToken, plan: planLabel(oauth)};
}

export function planLabel(oauth) {
    const sub = typeof oauth?.subscriptionType === 'string' ? oauth.subscriptionType : '';
    const tier = /max_(\d+x)/.exec(String(oauth?.rateLimitTier || ''));
    const parts = [];
    if (sub)
        parts.push(sub.charAt(0).toUpperCase() + sub.slice(1));
    if (tier && sub !== 'max')
        parts.push(`Max ${tier[1]}`);
    else if (tier)
        parts[0] = `Max ${tier[1]}`;
    return parts.join(' · ');
}

// Desktop alerts: one when a limit crosses the warning or critical line, one
// when a limit we warned about resets. `state` maps limit id to the level notified.
export function evaluateAlerts(limits, state, nowMs = Date.now()) {
    const alerts = [];
    const rank = {ok: 0, warn: 1, crit: 2};
    for (const limit of limits) {
        const notified = state[limit.id] || 0;
        const level = rank[limit.severity];
        const pct = Math.round(limit.usedPct);
        if (level > notified) {
            state[limit.id] = level;
            alerts.push({
                id: limit.id,
                type: limit.severity,
                message: `${limit.label} limit ${pct}% used, resets in ${formatCountdown(limit.resetsAt, nowMs)}`,
            });
        } else if (level === 0 && notified > 0) {
            delete state[limit.id];
            alerts.push({id: limit.id, type: 'reset', message: `${limit.label} limit reset (${pct}% used)`});
        }
    }
    return alerts;
}
