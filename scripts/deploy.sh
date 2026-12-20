#!/usr/bin/env bash
# Updates this checkout to origin/main and restarts the launchd server, but only when CI passed on that commit.
# Run it in the checkout that scripts/install-launchd.sh installed.
set -euo pipefail

LABEL=com.shukudai.server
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
CONCLUSION="$(gh run list --workflow ci.yml --commit "$SHA" --json conclusion --jq '.[0].conclusion // ""')"
if [[ "$CONCLUSION" != success ]]; then
	echo "refused: CI on ${SHA:0:7} is '${CONCLUSION:-not run}', not success" >&2
	exit 1
fi

git merge --ff-only --quiet "$SHA"
scripts/pnpm.sh install --frozen-lockfile
scripts/pnpm.sh build
launchctl kickstart -k "gui/$(id -u)/$LABEL"
echo "deployed ${SHA:0:7}"
