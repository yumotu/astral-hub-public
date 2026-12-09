#!/bin/sh
# A test build of the Android application for checks on a real phone. It differs from the
# shipped application in three ways, all inside a copy of the Android project:
#   - another package name (app.astral.hub.verify), so it is installed next to the installed
#     application and can be removed on its own
#   - plain http to 127.0.0.1 is allowed, for the test server that the phone reaches through the
#     cable
#   - WebView debugging is switched on, so that the page can be read by the check
# Nothing in the repository is modified: the copy is made after `cap sync`, whose output is not
# tracked.
#
#   JAVA_HOME=<JDK 21> ANDROID_HOME=<安卓 SDK> GRADLE_USER_HOME=<目录> ANDROID_USER_HOME=<目录> \
#   sh scripts/verification/phone-android-test-package.sh [工作目录]
#
# Run `npm run build` in the repository first. The working directory (default
# /tmp/astral-android-verify) receives a copy of the project, logs and the package as
# astral-hub-verify.apk. Signing uses the debug key kept in ANDROID_USER_HOME.
set -u
repo=$(cd "$(dirname "$0")/../.." && pwd)
work=${1:-/tmp/astral-android-verify}
logs=$work/logs
step() { echo "== $1  $(date '+%H:%M:%S')"; }
fail() { echo "FAILED: $1"; exit 1; }
[ -n "${JAVA_HOME:-}" ] && [ -x "$JAVA_HOME/bin/java" ] || fail "请用 JAVA_HOME 指向 JDK 21。"
[ -n "${ANDROID_HOME:-}" ] && [ -d "$ANDROID_HOME/platforms" ] || fail "请用 ANDROID_HOME 指向安卓 SDK。"
[ -f "$repo/dist/index.html" ] || fail "没有找到 dist/index.html，请先在仓库根目录执行 npm run build。"
mkdir -p "$logs"

step "copy of the Android project"
cd "$repo" || fail "entering the repository"
npx cap sync android > "$logs/cap-sync.log" 2>&1 || { tail -20 "$logs/cap-sync.log"; fail "cap sync"; }
rm -rf "$work/project"
mkdir -p "$work/project"
cp -R android "$work/project/android" || fail "copying the Android project"
# The build reads the Android library of Capacitor from the dependencies of the repository,
# which are not copied.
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
sh ./gradlew --no-daemon :app:assembleDebug > "$logs/gradle.log" 2>&1 \
  || { tail -40 "$logs/gradle.log"; fail "gradle"; }
apk=$(find app/build/outputs/apk -name "*.apk" | head -1)
[ -n "$apk" ] || fail "no apk was built"
cp "$apk" "$work/astral-hub-verify.apk"
step "done"
ls -la "$work/astral-hub-verify.apk"
