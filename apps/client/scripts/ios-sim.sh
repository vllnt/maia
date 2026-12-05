#!/bin/sh
# Builds the iOS shell for the simulator once, then installs and launches it
# on one simulator per device class, named maia-ios-<class> and created on
# first use.
#
#   sh scripts/ios-sim.sh iphone [ipad]
#
# Needs macOS, Xcode, CocoaPods and a `pnpm install`. xcrun and xcodebuild
# follow DEVELOPER_DIR, so DEVELOPER_DIR=<Xcode.app>/Contents/Developer picks
# the Xcode. Derived data stays in .artifacts/ios-sim at the repository root,
# out of git and out of this package, whose lint would read the bundled export.
set -eu

if [ "$#" -eq 0 ]; then
  echo "usage: ios-sim.sh iphone|ipad [iphone|ipad]" >&2
  exit 64
fi
for class in "$@"; do
  case "$class" in
    iphone | ipad) ;;
    *)
      echo "ios-sim.sh: unknown device class '$class'; use iphone or ipad" >&2
      exit 64
      ;;
  esac
done

client=$(cd "$(dirname "$0")/.." && pwd)
root=$(cd "$client/../.." && pwd)
derived="$root/.artifacts/ios-sim"

if ! xcrun --find simctl > /dev/null 2>&1; then
  echo "ios-sim.sh: no simctl; set DEVELOPER_DIR to an Xcode's Contents/Developer" >&2
  exit 69
fi

# The UDID of the simulator named maia-ios-<class>. A new one takes the
# newest device type of its family (simctl lists newest first) and the newest
# runtime that supports it.
device_of() {
  name="maia-ios-$1"
  udid=$(xcrun simctl list devices available |
    sed -n "s/^ *$name (\([0-9A-F-]*\)) .*/\1/p" | sed -n 1p)
  if [ -z "$udid" ]; then
    family=iPhone
    [ "$1" = ipad ] && family=iPad
    type=$(xcrun simctl list devicetypes |
      sed -n "s/^$family .*(\(com\.apple\.CoreSimulator\.SimDeviceType\.[^)]*\))\$/\1/p" |
      sed -n 1p)
    runtime=$(xcrun simctl list runtimes available |
      sed -n "s/^iOS .* - \(com\.apple\.CoreSimulator\.SimRuntime\.iOS-[0-9-]*\)\$/\1/p" |
      tail -n 1)
    if [ -z "$type" ] || [ -z "$runtime" ]; then
      echo "ios-sim.sh: no $family device type or iOS runtime installed in this Xcode" >&2
      exit 69
    fi
    udid=$(xcrun simctl create "$name" "$type" "$runtime")
  fi
  echo "$udid"
}

udids=""
for class in "$@"; do
  udids="$udids $(device_of "$class")"
done

# The web export the shell bundles; the workspace packages it imports build first.
cd "$root"
pnpm exec turbo run build --filter='@maiaos/web^...'
pnpm --filter @maiaos/web build:export

cd "$client"
CI=1 pnpm exec expo prebuild --platform ios

# Ad-hoc signing: an unsigned app gets no Keychain (-34018), where the shell keeps its credential.
first=$(echo "$udids" | awk '{ print $1 }')
xcodebuild -workspace ios/Maia.xcworkspace -scheme Maia -configuration Release \
  -sdk iphonesimulator -destination "id=$first" -derivedDataPath "$derived" \
  ONLY_ACTIVE_ARCH=YES CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=- build

app="$derived/Build/Products/Release-iphonesimulator/Maia.app"
for udid in $udids; do
  # Boots the device when it is not booted and waits until it is ready: an
  # install straight after `simctl boot` can fail.
  xcrun simctl bootstatus "$udid" -b
  xcrun simctl install "$udid" "$app"
  xcrun simctl launch "$udid" dev.maia.mobile
done
