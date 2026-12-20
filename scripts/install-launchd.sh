#!/usr/bin/env bash
# Installs dependencies, builds the web UI and installs the shukudai server as a launchd user agent.
# --dry-run renders the plist to a temp file and lints it, without building or loading anything.
set -euo pipefail

LABEL=com.shukudai.server
REPO="$(cd "$(dirname "$0")/.." && pwd)"
TEMPLATE="$REPO/launchd/$LABEL.plist.template"
cd "$REPO" # so nodenv reads .node-version
NODE="${SHUKUDAI_NODE:-$(command -v node)}"
# A nodenv shim picks its version from the directory it runs in; launchd should run the real binary.
if command -v nodenv >/dev/null && [[ "$NODE" == "$(nodenv root)/shims/"* ]]; then
	NODE="$(nodenv which node)"
fi

DRY_RUN=0
if [[ "${1:-}" == "--dry-run" ]]; then DRY_RUN=1; fi

if ! "$NODE" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 26 ? 0 : 1)'; then
	echo "node 26 or newer is required (found $("$NODE" --version) at $NODE)" >&2
	if command -v nodenv >/dev/null; then echo "with nodenv: nodenv install $(cat .node-version)" >&2; fi
	exit 1
fi

if [[ $DRY_RUN == 1 ]]; then
	TARGET="$(mktemp -t "$LABEL").plist"
else
	TARGET="$HOME/Library/LaunchAgents/$LABEL.plist"
fi

sed -e "s|__NODE__|$NODE|g" -e "s|__REPO__|$REPO|g" -e "s|__HOME__|$HOME|g" "$TEMPLATE" >"$TARGET"
plutil -lint "$TARGET"

if [[ $DRY_RUN == 1 ]]; then
	cat "$TARGET"
	rm -f "$TARGET"
	echo "dry run: nothing built or loaded"
	exit 0
fi

mkdir -p "$HOME/.shukudai/logs"
scripts/pnpm.sh install --frozen-lockfile
scripts/pnpm.sh build

DOMAIN="gui/$(id -u)"
launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
launchctl bootstrap "$DOMAIN" "$TARGET"
echo "installed $TARGET"
echo "open http://127.0.0.1:${SHUKUDAI_PORT:-4870}  (logs: ~/.shukudai/logs)"
