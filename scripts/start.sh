#!/usr/bin/env bash
# Checks the prerequisites, installs, builds and starts shukudai in the foreground, then opens it in the browser.
# If shukudai already answers on the port (e.g. the launchd agent), it only opens the browser.
#   --fake     use the fake claude and in-memory demo tickets; defaults to port 4871 so it runs beside the real server
#   --no-open  do not open the browser
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO"

MODE=real
OPEN=1
for arg in "$@"; do
	case "$arg" in
	--fake) MODE=fake ;;
	--no-open) OPEN=0 ;;
	*)
		echo "usage: scripts/start.sh [--fake] [--no-open]" >&2
		exit 2
		;;
	esac
done

if [[ $MODE == fake ]]; then
	export SHUKUDAI_CLAUDE=fake
	export SHUKUDAI_PORT="${SHUKUDAI_PORT:-4871}"
fi
PORT="${SHUKUDAI_PORT:-4870}"
URL="http://127.0.0.1:$PORT"

open_browser() {
	if [[ $OPEN == 1 ]]; then open "$URL"; fi
}

if STATUS="$(curl -fsS -m 2 "$URL/api/status" 2>/dev/null)"; then
	if [[ "$STATUS" == *"\"mode\":\"$MODE\""* ]]; then
		echo "shukudai ($MODE) is already running on $URL"
		open_browser
		exit 0
	fi
	echo "refused: port $PORT already serves shukudai in another mode; set SHUKUDAI_PORT" >&2
	exit 1
fi
if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
	echo "refused: port $PORT is in use by another program; set SHUKUDAI_PORT" >&2
	exit 1
fi

if ! command -v node >/dev/null || ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 26 ? 0 : 1)'; then
	echo "node 26 or newer is required (found $(node --version 2>/dev/null || echo none))" >&2
	exit 1
fi

if command -v pnpm >/dev/null; then
	PNPM=(pnpm)
elif command -v corepack >/dev/null; then
	PNPM=(corepack pnpm)
else
	echo "pnpm is required: run 'corepack enable pnpm' or 'npm install -g pnpm'" >&2
	exit 1
fi

if [[ $MODE == real ]]; then
	CLAUDE_BIN="${SHUKUDAI_CLAUDE_BIN:-$HOME/.local/bin/claude}"
	if [[ ! -x "$CLAUDE_BIN" ]]; then
		echo "claude not found at $CLAUDE_BIN; install Claude Code or set SHUKUDAI_CLAUDE_BIN (or try --fake)" >&2
		exit 1
	fi
fi

"${PNPM[@]}" install --frozen-lockfile
"${PNPM[@]}" build

# Opens the browser once the server answers; gives up after 30 seconds.
(
	for _ in $(seq 60); do
		if curl -fsS -m 1 "$URL/api/status" >/dev/null 2>&1; then
			open_browser
			exit 0
		fi
		sleep 0.5
	done
	echo "the server did not answer on $URL within 30 seconds" >&2
) &

exec node server/index.ts
