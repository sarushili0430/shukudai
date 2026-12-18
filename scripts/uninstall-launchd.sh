#!/usr/bin/env bash
# Stops the shukudai launchd agent and removes its plist. The database in ~/.shukudai stays.
set -euo pipefail

LABEL=com.shukudai.server
TARGET="$HOME/Library/LaunchAgents/$LABEL.plist"

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
rm -f "$TARGET"
echo "removed $LABEL"
