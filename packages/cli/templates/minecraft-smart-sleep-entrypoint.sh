#!/usr/bin/env bash
set -euo pipefail

# Decide before /start launches either Java or itzg's autopause daemon. Unknown
# versions fail toward the compatibility fallback; an explicit zero disables
# both implementations. Keep this logic in sync with shared smartSleepMode.
seconds="${PAUSE_WHEN_EMPTY_SECONDS:-60}"
if [[ ! "$seconds" =~ ^[0-9]+$ ]]; then
  seconds=60
elif (( ${#seconds} > 6 )); then
  seconds=86400
elif (( 10#$seconds > 86400 )); then
  seconds=86400
fi

mode=legacy
if (( 10#$seconds == 0 )); then
  mode=disabled
elif [[ "${VERSION:-}" =~ ^([0-9]+)\.([0-9]+)(\.([0-9]+))? ]]; then
  patch_text="${BASH_REMATCH[4]:-0}"
  if (( ${#BASH_REMATCH[1]} <= 6 && ${#BASH_REMATCH[2]} <= 6 && ${#patch_text} <= 6 )); then
    major=$((10#${BASH_REMATCH[1]}))
    minor=$((10#${BASH_REMATCH[2]}))
    patch=$((10#$patch_text))
    if (( major > 1 || (major == 1 && (minor > 21 || (minor == 21 && patch >= 2))) )); then
      mode=native
    fi
  fi
fi

export PAUSE_WHEN_EMPTY_SECONDS="$seconds"
export AUTOPAUSE_TIMEOUT_EST="$seconds"
export AUTOPAUSE_TIMEOUT_INIT="$seconds"
if [[ "$mode" == legacy ]]; then
  export ENABLE_AUTOPAUSE=TRUE
  export AUTOPAUSE_BEACON_MAX_TICK_TIME_ORIGINAL="${MAX_TICK_TIME:-__BEACON_UNSET__}"
  export MAX_TICK_TIME=-1
else
  export ENABLE_AUTOPAUSE=FALSE
fi

exec "${BEACON_MINECRAFT_START:-/start}" "$@"
