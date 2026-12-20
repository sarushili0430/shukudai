#!/usr/bin/env bash
# Runs pnpm with the given arguments: the installed pnpm, else corepack's, else the version
# package.json pins in packageManager, through npx. Node 26 no longer ships corepack, so a Mac
# with only Homebrew's node has neither of the first two.
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"

if command -v pnpm >/dev/null; then
	exec pnpm "$@"
fi
if command -v corepack >/dev/null; then
	exec corepack pnpm "$@"
fi
VERSION="$(node -p 'require(process.argv[1]).packageManager.split("@")[1].split("+")[0]' "$REPO/package.json")"
exec npx --yes "pnpm@$VERSION" "$@"
