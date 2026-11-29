#!/usr/bin/env bash
# Store screenshots with staged data (#50), after the E2E run, on the app already installed:
#   store-screenshots.sh android <out>          on the booted emulator (adb)
#   store-screenshots.sh ios <out> <udid> <app> on an iPhone Simulator (booted here, after
#                                               the Mac's time zone is set; installs <app>)
# The device clock is put around 12:55 local time (by time zone) so the demo week has the
# midday nap running, and the status bar is cleaned up. Failures don't fail the workflow.
set -uo pipefail

PLATFORM="$1"
OUT="$2"
UDID="${3:-}"
APP="${4:-}"
HERE="$(cd "$(dirname "$0")" && pwd)"
FLOW="$(cd "$HERE/../.maestro/store" && pwd)/screenshots.yaml"
mkdir -p "$OUT"

# The whole-hour UTC offset that puts local time nearest 12:55 (Etc/GMT signs are reversed).
now_min=$(( 10#$(date -u +%H) * 60 + 10#$(date -u +%M) ))
offset=$(( ((12 * 60 + 55 - now_min + 30 + 24 * 60) / 60 ) % 24 ))
(( offset > 14 )) && offset=$(( offset - 24 ))
if (( offset > 0 )); then TZ_NAME="Etc/GMT-$offset"; elif (( offset < 0 )); then TZ_NAME="Etc/GMT+$(( -offset ))"; else TZ_NAME="Etc/UTC"; fi
echo "Time zone for the screenshots: $TZ_NAME (UTC now $(date -u +%H:%M))" | tee "$OUT/clock.txt"

export MAESTRO_CLI_NO_ANALYTICS=1
export MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED=true

if [ "$PLATFORM" = android ]; then
  adb root > /dev/null 2>&1 && adb wait-for-device
  adb shell settings put global auto_time_zone 0
  adb shell setprop persist.sys.timezone "$TZ_NAME"
  adb shell service call alarm 3 s16 "$TZ_NAME" > /dev/null
  echo "Device time: $(adb shell date)" | tee -a "$OUT/clock.txt"
  # Play takes screenshots up to 2:1; the Pixel 6 screen is 20:9.
  adb shell wm size 1080x2160
  adb shell settings put global sysui_demo_allowed 1
  demo() { adb shell am broadcast -a com.android.systemui.demo -e command "$@" > /dev/null; }
  demo enter
  demo clock -e hhmm "$(adb shell date +%H%M | tr -d '\r')"
  demo battery -e level 100 -e plugged false
  demo network -e wifi show -e level 4 -e mobile show -e level 4 -e datatype none
  demo notifications -e visible false
  (cd "$OUT" && timeout 10m maestro test --test-output-dir "$OUT/maestro" "$FLOW" < /dev/null) \
    > "$OUT/maestro.txt" 2>&1
  status=$?
  # The running nap on the lock screen: Live Update in the notification shade.
  demo notifications -e visible true
  adb shell cmd statusbar expand-notifications
  sleep 3
  adb exec-out screencap -p > "$OUT/6-notification.png"
  adb shell cmd statusbar collapse
  demo exit
  adb shell wm size reset
else
  # The Simulator takes the Mac's time zone when it boots.
  sudo ln -sf "/usr/share/zoneinfo/$TZ_NAME" /etc/localtime
  xcrun simctl shutdown "$UDID" > /dev/null 2>&1
  xcrun simctl boot "$UDID"
  xcrun simctl bootstatus "$UDID" -b > /dev/null
  xcrun simctl install "$UDID" "$APP"
  echo "Device time: $(date)" | tee -a "$OUT/clock.txt"
  xcrun simctl status_bar "$UDID" override --time "$(date +%H:%M)" --dataNetwork wifi \
    --wifiMode active --wifiBars 3 --cellularMode active --cellularBars 4 \
    --batteryState charged --batteryLevel 100
  (cd "$OUT" && perl -e 'alarm shift; exec @ARGV' 600 maestro --device "$UDID" test \
    --test-output-dir "$OUT/maestro" "$FLOW" < /dev/null) > "$OUT/maestro.txt" 2>&1
  status=$?
fi
# Only the screenshots, not Maestro's own files, at the top of $OUT.
ls -la "$OUT"
echo "Store screenshots: flow exit $status" | tee -a "$OUT/clock.txt"
exit 0
