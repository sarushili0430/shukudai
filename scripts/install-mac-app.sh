#!/usr/bin/env bash
# Installs dependencies, builds the web UI, then builds 宿題.app (mac/main.swift, mac/Info.plist, assets/icon) and
# installs it in ~/Applications. The app runs this checkout's server with this node while it is open.
# It builds in a temporary folder that Spotlight does not index, so ~/Applications holds the only 宿題.app.
#   --no-install  build without installing, and print where the app is
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
BUILD="$(mktemp -d)"
APP="$BUILD/宿題.app"
DEST="$HOME/Applications/宿題.app"
LSREGISTER=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
cd "$REPO" # so nodenv reads .node-version

INSTALL=1
if [[ "${1:-}" == "--no-install" ]]; then INSTALL=0; fi
if [[ $INSTALL == 1 ]]; then trap 'rm -rf "$BUILD"' EXIT; fi

# Earlier versions built into mac/build, where Launchpad and Spotlight listed a 宿題 for every checkout.
if [[ -d "$REPO/mac/build" ]]; then
	"$LSREGISTER" -u "$REPO/mac/build/宿題.app" 2>/dev/null || true
	rm -rf "$REPO/mac/build"
fi

NODE="${SHUKUDAI_NODE:-$(command -v node)}"
# A nodenv shim picks its version from the directory it runs in; the app should run the real binary.
if command -v nodenv >/dev/null && [[ "$NODE" == "$(nodenv root)/shims/"* ]]; then
	NODE="$(nodenv which node)"
fi
if ! "$NODE" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 26 ? 0 : 1)'; then
	echo "node 26 or newer is required (found $("$NODE" --version) at $NODE)" >&2
	if command -v nodenv >/dev/null; then echo "with nodenv: nodenv install $(cat .node-version)" >&2; fi
	exit 1
fi

scripts/pnpm.sh install --frozen-lockfile
scripts/pnpm.sh build
git rev-parse HEAD >web/dist/commit # what scripts/deploy.sh compares origin/main with

mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources" "$BUILD/AppIcon.iconset"

swiftc -O -o "$APP/Contents/MacOS/Shukudai" "$REPO/mac/main.swift"
cp "$REPO/mac/Info.plist" "$APP/Contents/Info.plist"
plutil -insert ShukudaiRepo -string "$REPO" "$APP/Contents/Info.plist"
plutil -insert ShukudaiNode -string "$NODE" "$APP/Contents/Info.plist"
plutil -insert ShukudaiCommit -string "$(git rev-parse HEAD)" "$APP/Contents/Info.plist"
plutil -lint "$APP/Contents/Info.plist" >/dev/null

ICON="$REPO/assets/icon/shukudai-icon.png"
for size in 16 32 128 256 512; do
	sips -z "$size" "$size" "$ICON" --out "$BUILD/AppIcon.iconset/icon_${size}x${size}.png" >/dev/null
	double=$((size * 2))
	sips -z "$double" "$double" "$ICON" --out "$BUILD/AppIcon.iconset/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$BUILD/AppIcon.iconset" -o "$APP/Contents/Resources/AppIcon.icns"

# Ad-hoc signature: enough to run on this Mac; nothing is distributed.
codesign --force --sign - "$APP"

if [[ $INSTALL == 0 ]]; then
	echo "built $APP"
	exit 0
fi

WAS_OPEN=0
# -a: pgrep skips its own ancestors, and 宿題.app is one when its deploy.sh runs this script.
if pgrep -axq Shukudai; then
	WAS_OPEN=1
	osascript -e 'quit app id "com.shukudai.app"'
	for _ in {1..50}; do
		pgrep -axq Shukudai || break
		sleep 0.2
	done
fi
mkdir -p "$HOME/Applications"
rm -rf "$DEST"
cp -R "$APP" "$DEST"
"$LSREGISTER" -f "$DEST"
echo "installed $DEST"
if [[ $WAS_OPEN == 1 ]]; then
	open "$DEST"
else
	echo "open it from Launchpad or Spotlight (宿題), then keep it in the Dock"
fi
