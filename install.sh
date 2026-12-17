#!/usr/bin/env bash
# Installs the extension for the current user. `./install.sh --uninstall` removes it.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
UUID="claude-usage@tuzkituan"
DEST="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/${UUID}"

if [[ "${1:-}" == "--uninstall" ]]; then
    gnome-extensions disable "$UUID" >/dev/null 2>&1 || true
    rm -rf "$DEST"
    echo "Removed $UUID"
    exit 0
fi

mkdir -p "$DEST"
cp "$ROOT"/extension/{extension.js,usage.js,metadata.json,stylesheet.css,claude-usage-symbolic.svg} "$DEST/"
echo "Installed to $DEST"

if gnome-extensions info "$UUID" >/dev/null 2>&1; then
    gnome-extensions enable "$UUID"
    echo "Enabled. After an update, log out and back in so GNOME Shell reloads the code."
else
    echo "Log out and back in so GNOME Shell finds the extension, then run:"
    echo "  gnome-extensions enable $UUID"
fi
