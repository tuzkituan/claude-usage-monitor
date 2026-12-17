# Claude Usage Monitor

A GNOME Shell extension that shows your Claude plan limits in the top bar: the 5-hour session, the weekly limit and any per-model weekly limit, with reset countdowns.

![Card](screenshot.png)

- Top bar shows `session% · weekly%` used, with an icon that turns amber or red at the warning and critical lines the API reports (75% and 90% by default).
- Hover the indicator to open the card. It closes when the pointer leaves; clicking also toggles it.
- Desktop notification when a limit crosses the warning or critical line, and when it resets. The bell in the card mutes them.
- Refreshes every 60 seconds. If a refresh fails, the card keeps the last numbers and marks them as cached.

## How it works

It reads the OAuth token Claude Code keeps in `~/.claude/.credentials.json` and calls `https://api.anthropic.com/api/oauth/usage`, the same endpoint behind Claude Code's `/usage`. It never writes to the credentials file. When the token expires, the card asks you to run `claude` once, which refreshes it.

You need Claude Code signed in with a Claude account (Pro, Max, Team or Enterprise). API-key logins have no plan limits to show.

## Install

GNOME Shell 45 to 50.

```sh
./install.sh
```

On Wayland, log out and back in once, then:

```sh
gnome-extensions enable claude-usage@tuzkituan
```

Remove it with `./install.sh --uninstall`. Settings live in `~/.config/claude-usage-monitor/config.json`.

## Development

```sh
node tests/test_usage.mjs   # parser, countdown, credentials and alert tests
```

`extension/usage.js` holds all the logic that does not touch GNOME, so the tests run under plain Node. `extension/extension.js` is the indicator and card.

Inspired by [antigravity-usage-monitor](https://github.com/Mike-Teng/antigravity-usage-monitor).
