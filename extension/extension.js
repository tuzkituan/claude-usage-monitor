/* Claude Usage Monitor: Claude plan limits (5-hour, weekly, per model) in the
 * GNOME top bar, with a card that opens on click. Reads Claude Code's OAuth
 * token and asks the same endpoint that Claude Code's /usage uses.
 */

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Soup from 'gi://Soup?version=3.0';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

import * as Usage from './usage.js';

const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
const REFRESH_SECONDS = 60;
const BAR_WIDTH = 140;
const SEVERITIES = ['ok', 'warn', 'crit'];

function credentialsPath() {
    return GLib.build_filenamev([GLib.get_home_dir(), '.claude', '.credentials.json']);
}

function configPath() {
    return GLib.build_filenamev([GLib.get_user_config_dir(), 'claude-usage-monitor', 'config.json']);
}

function readTextFile(path) {
    const [, bytes] = Gio.File.new_for_path(path).load_contents(null);
    return new TextDecoder('utf-8').decode(bytes);
}

function loadConfig() {
    try {
        return JSON.parse(readTextFile(configPath())) || {};
    } catch (_e) {
        return {};
    }
}

function saveConfig(config) {
    try {
        const path = configPath();
        GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o755);
        GLib.file_set_contents(path, `${JSON.stringify(config, null, 2)}\n`);
    } catch (_e) {
        // Settings just won't persist.
    }
}

function vbox(params) {
    const box = new St.BoxLayout(params);
    if ('orientation' in box)
        box.orientation = Clutter.Orientation.VERTICAL;
    else
        box.vertical = true;
    return box;
}

function inside(actor, x, y) {
    const [ax, ay] = actor.get_transformed_position();
    const [aw, ah] = actor.get_transformed_size();
    return x >= ax && x <= ax + aw && y >= ay && y <= ay + ah;
}

const ClaudeUsageIndicator = GObject.registerClass(
class ClaudeUsageIndicator extends PanelMenu.Button {
    _init(extensionPath) {
        super._init(0.5, 'Claude Usage Monitor', true);

        this._config = loadConfig();
        this._alertsEnabled = this._config.alerts_enabled !== false;
        this._alertState = {};
        this._snapshot = null;
        this._lastGood = null;
        this._stale = false;
        this._plan = '';
        this._updatedAt = null;
        this._loading = false;
        this._destroyed = false;
        this._session = new Soup.Session({timeout: 15, user_agent: 'claude-usage-monitor'});
        this._cancellable = new Gio.Cancellable();

        const iconPath = GLib.build_filenamev([extensionPath, 'claude-usage-symbolic.svg']);
        this._gicon = Gio.icon_new_for_string(iconPath);

        this._buildPanel();
        this._buildCard();

        this.connect('button-press-event', () => {
            if (this._cardOpen)
                this._closeCard();
            else
                this._openCard();
            return Clutter.EVENT_STOP;
        });

        this._refresh();
        this._pollId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, REFRESH_SECONDS, () => {
            this._refresh();
            return GLib.SOURCE_CONTINUE;
        });
        // Keeps the countdowns moving between fetches.
        this._tickId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 30, () => {
            this._render();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _buildPanel() {
        const box = new St.BoxLayout({style_class: 'cu-panel-box', y_align: Clutter.ActorAlign.CENTER});
        this._panelIcon = new St.Icon({
            gicon: this._gicon,
            style_class: 'cu-panel-icon cu-level-ok',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._panelLabel = new St.Label({
            text: '…',
            style_class: 'cu-panel-label',
            y_align: Clutter.ActorAlign.CENTER,
        });
        box.add_child(this._panelIcon);
        box.add_child(this._panelLabel);
        this.add_child(box);
    }

    _buildCard() {
        this._cardOpen = false;
        const card = vbox({style_class: 'cu-card', reactive: true, visible: false});
        this._card = card;

        const header = new St.BoxLayout({style_class: 'cu-header', x_expand: true});
        header.add_child(new St.Icon({gicon: this._gicon, style_class: 'cu-header-icon', y_align: Clutter.ActorAlign.CENTER}));
        header.add_child(new St.Label({text: 'Claude', style_class: 'cu-title', y_align: Clutter.ActorAlign.CENTER}));
        this._planLabel = new St.Label({style_class: 'cu-plan', y_align: Clutter.ActorAlign.CENTER, visible: false});
        header.add_child(this._planLabel);
        header.add_child(new St.Widget({x_expand: true}));

        this._alertBtn = new St.Button({style_class: 'cu-icon-btn', can_focus: true});
        this._alertBtn.connect('clicked', () => {
            this._alertsEnabled = !this._alertsEnabled;
            this._config.alerts_enabled = this._alertsEnabled;
            saveConfig(this._config);
            this._syncAlertBtn();
        });
        this._syncAlertBtn();
        header.add_child(this._alertBtn);

        this._refreshBtn = new St.Button({style_class: 'cu-icon-btn', can_focus: true});
        this._refreshBtn.child = new St.Icon({icon_name: 'view-refresh-symbolic', icon_size: 14});
        this._refreshBtn.connect('clicked', () => this._refresh());
        header.add_child(this._refreshBtn);
        card.add_child(header);

        this._body = vbox({style_class: 'cu-body', x_expand: true});
        card.add_child(this._body);

        this._footer = new St.Label({style_class: 'cu-footer'});
        card.add_child(this._footer);

        Main.layoutManager.addChrome(card);
    }

    _syncAlertBtn() {
        this._alertBtn.child = new St.Icon({
            icon_name: this._alertsEnabled ? 'preferences-system-notifications-symbolic' : 'notifications-disabled-symbolic',
            icon_size: 14,
        });
        if (this._alertsEnabled)
            this._alertBtn.remove_style_class_name('cu-muted');
        else
            this._alertBtn.add_style_class_name('cu-muted');
    }

    _openCard() {
        if (this._cardOpen)
            return;
        this._cardOpen = true;
        this._render();
        this._card.show();
        this._card.get_parent()?.set_child_above_sibling(this._card, null);
        this._placeCard();
        this.add_style_pseudo_class('active');

        // The card is not modal, so close it on a click or Escape elsewhere.
        this._captureId = global.stage.connect('captured-event', (_stage, event) => {
            const type = event.type();
            if (type === Clutter.EventType.KEY_PRESS && event.get_key_symbol() === Clutter.KEY_Escape) {
                this._closeCard();
                return Clutter.EVENT_STOP;
            }
            if (type !== Clutter.EventType.BUTTON_PRESS && type !== Clutter.EventType.TOUCH_BEGIN)
                return Clutter.EVENT_PROPAGATE;
            const [x, y] = event.get_coords();
            if (!inside(this, x, y) && !inside(this._card, x, y))
                this._closeCard();
            return Clutter.EVENT_PROPAGATE;
        });
    }

    _closeCard() {
        if (this._captureId) {
            global.stage.disconnect(this._captureId);
            this._captureId = 0;
        }
        this.remove_style_pseudo_class('active');
        if (this._cardOpen) {
            this._cardOpen = false;
            this._card.hide();
        }
    }

    // Centres the card under the indicator, kept inside the monitor.
    _placeCard() {
        const [px] = this.get_transformed_position();
        const [pw] = this.get_transformed_size();
        const [, panelY] = Main.layoutManager.panelBox.get_transformed_position();
        const [, panelH] = Main.layoutManager.panelBox.get_transformed_size();
        const monitor = Main.layoutManager.findMonitorForActor(this) ?? Main.layoutManager.primaryMonitor;
        const [, width] = this._card.get_preferred_width(-1);
        const x = Math.min(Math.max(px + pw / 2 - width / 2, monitor.x + 8), monitor.x + monitor.width - width - 8);
        this._card.set_position(Math.round(x), Math.round(panelY + panelH + 8));
    }

    _refresh() {
        if (this._loading || this._destroyed)
            return;

        let creds;
        try {
            creds = Usage.readCredentials(readTextFile(credentialsPath()));
        } catch (_e) {
            creds = {
                ok: false,
                error: 'Claude Code credentials not found',
                hint: 'Install Claude Code and sign in with `claude`',
            };
        }
        if (!creds.ok) {
            this._apply({ok: false, error: creds.error, hint: creds.hint});
            return;
        }
        this._plan = creds.plan;

        const msg = Soup.Message.new('GET', USAGE_URL);
        msg.request_headers.append('Authorization', `Bearer ${creds.token}`);
        msg.request_headers.append('anthropic-beta', 'oauth-2025-04-20');
        msg.request_headers.append('Accept', 'application/json');

        this._loading = true;
        this._refreshBtn.reactive = false;
        this._session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, this._cancellable, (session, res) => {
            if (this._destroyed)
                return;
            this._loading = false;
            this._refreshBtn.reactive = true;
            try {
                const bytes = session.send_and_read_finish(res);
                const status = msg.get_status();
                if (status === 401 || status === 403) {
                    this._apply({ok: false, error: 'Token rejected', hint: 'Run any `claude` command to refresh it'});
                    return;
                }
                if (status === 429) {
                    this._apply({ok: false, error: 'Rate limited by the usage API, retrying'});
                    return;
                }
                if (status !== 200) {
                    this._apply({ok: false, error: `Usage API returned HTTP ${status}`});
                    return;
                }
                const text = new TextDecoder('utf-8').decode(bytes.get_data());
                this._apply(Usage.parseUsage(JSON.parse(text)));
            } catch (e) {
                this._apply({ok: false, error: e.message || 'Request failed', hint: 'Check the network connection'});
            }
        });
    }

    _apply(snapshot) {
        if (snapshot.ok) {
            this._snapshot = this._lastGood = snapshot;
            this._stale = false;
            this._updatedAt = new Date();
            const alerts = Usage.evaluateAlerts(snapshot.limits, this._alertState);
            if (this._alertsEnabled) {
                for (const alert of alerts)
                    Main.notify('Claude usage', alert.message);
            }
        } else if (this._lastGood) {
            this._snapshot = {...this._lastGood, error: snapshot.error, hint: snapshot.hint};
            this._stale = true;
        } else {
            this._snapshot = snapshot;
        }
        this._render();
    }

    _setLevel(level) {
        for (const s of SEVERITIES)
            this._panelIcon.remove_style_class_name(`cu-level-${s}`);
        this._panelIcon.add_style_class_name(`cu-level-${level}`);
    }

    _render() {
        const snap = this._snapshot;
        if (!snap)
            return;

        if (snap.limits) {
            this._panelLabel.text = Usage.panelText(snap.limits);
            const worst = Usage.worstSeverity(snap.limits);
            this._setLevel(this._stale && worst === 'ok' ? 'warn' : worst);
        } else {
            this._panelLabel.text = '!';
            this._setLevel('warn');
        }

        this._planLabel.text = this._plan;
        this._planLabel.visible = Boolean(this._plan);

        if (!this._cardOpen)
            return;

        this._body.destroy_all_children();
        if (snap.error) {
            const err = vbox({style_class: this._stale ? 'cu-stale' : 'cu-error', x_expand: true});
            const title = new St.Label({text: this._stale ? `Cached · ${snap.error}` : snap.error, style_class: 'cu-error-title'});
            title.clutter_text.line_wrap = true;
            err.add_child(title);
            if (snap.hint) {
                const hint = new St.Label({text: snap.hint, style_class: 'cu-error-hint'});
                hint.clutter_text.line_wrap = true;
                err.add_child(hint);
            }
            this._body.add_child(err);
        }
        for (const limit of snap.limits || [])
            this._body.add_child(this._buildRow(limit));

        if (this._updatedAt) {
            const time = this._updatedAt.toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'});
            this._footer.text = `Used of plan limits · updated ${time}`;
        } else {
            this._footer.text = 'Used of plan limits';
        }
        this._placeCard();
    }

    _buildRow(limit) {
        const row = vbox({style_class: 'cu-row', x_expand: true});

        const top = new St.BoxLayout({x_expand: true});
        top.add_child(new St.Label({text: limit.label, style_class: 'cu-row-label', x_expand: true}));
        top.add_child(new St.Label({text: `${Math.round(limit.usedPct)}%`, style_class: `cu-pct cu-level-${limit.severity}`}));
        row.add_child(top);

        const track = new St.BoxLayout({style_class: 'cu-bar-track', width: BAR_WIDTH * 2});
        track.add_child(new St.Widget({
            style_class: `cu-bar-fill cu-fill-${limit.severity}`,
            width: Math.max(4, Math.round(BAR_WIDTH * 2 * limit.usedPct / 100)),
        }));
        row.add_child(track);

        const reset = limit.resetsAt
            ? `Resets in ${Usage.formatCountdown(limit.resetsAt)} · ${new Date(limit.resetsAt).toLocaleString([], {weekday: 'short', hour: '2-digit', minute: '2-digit'})}`
            : 'No reset time';
        row.add_child(new St.Label({text: reset, style_class: 'cu-reset'}));
        return row;
    }

    destroy() {
        this._destroyed = true;
        this._cancellable.cancel();
        this._closeCard();
        for (const id of [this._pollId, this._tickId]) {
            if (id)
                GLib.source_remove(id);
        }
        this._pollId = this._tickId = 0;
        Main.layoutManager.removeChrome(this._card);
        this._card.destroy();
        this._card = null;
        this._session.abort();
        super.destroy();
    }
});

export default class ClaudeUsageExtension extends Extension {
    enable() {
        this._indicator = new ClaudeUsageIndicator(this.path);
        Main.panel.addToStatusArea(this.uuid, this._indicator, 1, 'right');
    }

    disable() {
        this._indicator?.destroy();
        this._indicator = null;
    }
}
