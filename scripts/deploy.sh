#!/usr/bin/env bash
# Updates this checkout to origin/main and restarts the server 宿題.app runs, but only when CI passed on that commit.
# It runs in the checkout that scripts/install-mac-app.sh installed: 宿題.app runs it each time it opens.
# It does nothing when the checkout is already at origin/main.
# When the update changes the app itself, it runs scripts/install-mac-app.sh, which reopens 宿題.app.
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO"

if [[ -n "$(git status --porcelain)" ]]; then
	echo "refused: $REPO has uncommitted changes" >&2
	exit 1
fi
if [[ "$(git branch --show-current)" != main ]]; then
	echo "refused: $REPO is not on main" >&2
	exit 1
fi

git fetch --quiet origin main
SHA="$(git rev-parse origin/main)"
OLD="$(git rev-parse HEAD)"
if [[ "$OLD" == "$SHA" ]]; then
	echo "already at ${SHA:0:7}"
	exit 0
fi
CONCLUSION="$(gh run list --workflow ci.yml --commit "$SHA" --json conclusion --jq '.[0].conclusion // ""')"
if [[ "$CONCLUSION" != success ]]; then
	echo "refused: CI on ${SHA:0:7} is '${CONCLUSION:-not run}', not success" >&2
	exit 1
fi

git merge --ff-only --quiet "$SHA"
if ! git diff --quiet "$OLD" "$SHA" -- mac assets/icon scripts/install-mac-app.sh; then
	echo "deploying ${SHA:0:7} with a new 宿題.app"
	exec scripts/install-mac-app.sh
fi
scripts/pnpm.sh install --frozen-lockfile
scripts/pnpm.sh build
# The app starts its server again when it stops. The server leads its own process group, so its claude runs stop too.
if PID="$(pgrep -f "^[^ ]*node $REPO/server/index.ts$")"; then
	kill -TERM -- "-$PID"
fi
echo "deployed ${SHA:0:7}"
