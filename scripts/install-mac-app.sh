#!/usr/bin/env bash
# Builds 宿題.app (mac/main.swift, mac/Info.plist, assets/icon) and installs it in ~/Applications.
# The app is only a window: the server it shows is the launchd agent from scripts/install-launchd.sh.
#   --no-install  build into mac/build without installing
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
BUILD="$REPO/mac/build"
APP="$BUILD/宿題.app"
DEST="$HOME/Applications/宿題.app"

INSTALL=1
if [[ "${1:-}" == "--no-install" ]]; then INSTALL=0; fi

rm -rf "$BUILD"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources" "$BUILD/AppIcon.iconset"

swiftc -O -o "$APP/Contents/MacOS/Shukudai" "$REPO/mac/main.swift"
cp "$REPO/mac/Info.plist" "$APP/Contents/Info.plist"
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
