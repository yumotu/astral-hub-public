#!/bin/sh
# A test build of the Android application for checking the plugin pages on a real
# phone (see plugin-android-device.mjs). It differs from the shipped application
# in three ways, all inside a copy of the Android project:
#   - another package name (app.astral.hub.verify), so it is installed next to
#     the installed application and can be removed on its own
#   - plain http to 127.0.0.1 is allowed, for the test server that the phone
#     reaches through the cable
#   - WebView debugging is switched on, so that the page can be read by the check
# Nothing in the repository is modified: the copy is made after `cap sync`, whose
# output is not tracked.
#
#   sh scripts/verification/plugin-android-test-package.sh [工作目录]
#
# The working directory (default /tmp/astral-android-verify) receives the build
# tools, about 2.5 GB that are downloaded the first time and kept for later runs,
# and the package as astral-hub-verify.apk. Run `npm run build` in the repository
# first. Signing uses a throwaway debug key inside the working directory.
set -u
repo=$(cd "$(dirname "$0")/../.." && pwd)
work=${1:-/tmp/astral-android-verify}
downloads=$work/downloads
toolchain=$work/toolchain
export ANDROID_HOME=$toolchain/sdk
export ANDROID_SDK_ROOT=$toolchain/sdk
export GRADLE_USER_HOME=$toolchain/gradle
export ANDROID_USER_HOME=$toolchain/android-user
step() { echo "== $1  $(date '+%H:%M:%S')"; }
fail() { echo "FAILED: $1"; exit 1; }
[ -f "$repo/dist/index.html" ] || fail "没有找到 dist/index.html，请先在仓库根目录执行 npm run build。"
mkdir -p "$toolchain" "$downloads/jdk" "$downloads/cmdline-tools" "$work/logs"

step "Java 21"
if [ ! -d "$toolchain/jdk-unpacked" ]; then
  curl -sS -L -m 900 -o "$downloads/jdk/jdk.tar.gz" \
    "https://api.adoptium.net/v3/binary/latest/21/ga/mac/aarch64/jdk/hotspot/normal/eclipse" \
    || fail "downloading Java"
  mkdir -p "$toolchain/jdk-unpacked"
  tar -xzf "$downloads/jdk/jdk.tar.gz" -C "$toolchain/jdk-unpacked" || fail "unpacking Java"
fi
JAVA_HOME=$(find "$toolchain/jdk-unpacked" -maxdepth 4 -type d -path "*Contents/Home" | head -1)
[ -x "$JAVA_HOME/bin/java" ] || fail "Java was not found after unpacking"
export JAVA_HOME
"$JAVA_HOME/bin/java" -version 2>&1 | head -1

step "Android command line tools"
if [ ! -d "$ANDROID_HOME/cmdline-tools/latest" ]; then
  curl -sS -L -m 900 -o "$downloads/cmdline-tools/tools.zip" \
    "https://dl.google.com/android/repository/commandlinetools-mac-11076708_latest.zip" \
    || fail "downloading the command line tools"
  unzip -q "$downloads/cmdline-tools/tools.zip" -d "$downloads/cmdline-tools" \
    || fail "unpacking the command line tools"
  mkdir -p "$ANDROID_HOME/cmdline-tools"
  mv "$downloads/cmdline-tools/cmdline-tools" "$ANDROID_HOME/cmdline-tools/latest" \
    || fail "placing the command line tools"
fi
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools:$PATH"

step "Android SDK packages"
yes | sdkmanager --licenses >/dev/null 2>&1
sdkmanager "platform-tools" "platforms;android-35" "build-tools;35.0.0" 2>&1 | grep -v "^\[=" | tail -3

step "copy of the Android project"
cd "$repo" || fail "entering the repository"
# dist/ is the current build; the pages go into the copy through Capacitor.
npx cap sync android > "$work/logs/cap-sync.log" 2>&1 || { tail -20 "$work/logs/cap-sync.log"; fail "cap sync"; }
rm -rf "$work/project"
mkdir -p "$work/project"
cp -R android "$work/project/android" || fail "copying the Android project"
# The build reads the Android library of Capacitor from the dependencies of the
# repository, which are not copied.
ln -s "$repo/node_modules" "$work/project/node_modules"
cd "$work/project/android" || fail "entering the copy"

step "test-only changes"
python3 - <<'EOF' || fail "applying the test-only changes"
import json, pathlib
root = pathlib.Path('.')
def edit(path, old, new):
    p = root / path
    s = p.read_text(encoding='utf-8')
    assert s.count(old) == 1, (path, old)
    p.write_text(s.replace(old, new), encoding='utf-8')
edit('app/build.gradle', 'applicationId "app.astral.hub"', 'applicationId "app.astral.hub.verify"')
edit('app/src/main/AndroidManifest.xml', '<application\n', '<application\n        android:usesCleartextTraffic="true"\n')
edit('app/src/main/res/values/strings.xml', '<string name="app_name">星屿</string>', '<string name="app_name">星屿（验证）</string>')
edit('app/src/main/res/values/strings.xml', '<string name="title_activity_main">星屿</string>', '<string name="title_activity_main">星屿（验证）</string>')
config = root / 'app/src/main/assets/capacitor.config.json'
data = json.loads(config.read_text(encoding='utf-8'))
data.setdefault('android', {})['webContentsDebuggingEnabled'] = True
config.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')
print('changed in the copy: package name, app label, plain http to 127.0.0.1, WebView debugging')
EOF

step "building the test package"
sh ./gradlew --no-daemon :app:assembleDebug > "$work/logs/gradle.log" 2>&1 \
  || { tail -40 "$work/logs/gradle.log"; fail "gradle"; }
apk=$(find "$work/project/android/app/build/outputs/apk" -name "*.apk" | head -1)
[ -n "$apk" ] || fail "no apk was built"
cp "$apk" "$work/astral-hub-verify.apk"
step "done"
ls -la "$work/astral-hub-verify.apk"
