#!/usr/bin/env bash
# Installs dependencies, builds the web UI, then builds 宿題.app (mac/main.swift, mac/Info.plist, assets/icon) and
# installs it in ~/Applications. The app runs this checkout's server with this node while it is open.
#   --no-install  build into mac/build without installing
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
BUILD="$REPO/mac/build"
APP="$BUILD/宿題.app"
DEST="$HOME/Applications/宿題.app"
cd "$REPO" # so nodenv reads .node-version

INSTALL=1
if [[ "${1:-}" == "--no-install" ]]; then INSTALL=0; fi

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

rm -rf "$BUILD"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources" "$BUILD/AppIcon.iconset"

swiftc -O -o "$APP/Contents/MacOS/Shukudai" "$REPO/mac/main.swift"
cp "$REPO/mac/Info.plist" "$APP/Contents/Info.plist"
plutil -insert ShukudaiRepo -string "$REPO" "$APP/Contents/Info.plist"
plutil -insert ShukudaiNode -string "$NODE" "$APP/Contents/Info.plist"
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

if pgrep -xq Shukudai; then
	osascript -e 'quit app id "com.shukudai.app"'
	sleep 1
fi
mkdir -p "$HOME/Applications"
rm -rf "$DEST"
cp -R "$APP" "$DEST"
echo "installed $DEST"
echo "open it from Launchpad or Spotlight (宿題), then keep it in the Dock"
