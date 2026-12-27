#!/usr/bin/env bash
# Starts a built Silverload and checks that it comes up: after a moment it has to be
# running still and to have created its database. If an FFmpeg is bundled next to it,
# that has to run on this system as well.
#
#   scripts/smoke-test.sh <path to the silverload executable>
#
# SMOKE_SECONDS sets how long it is given (default 15).
set -u

binary=${1:?usage: smoke-test.sh <path to the silverload executable>}
seconds=${SMOKE_SECONDS:-15}
identifier=io.github.dochevviktor.silverload

if [ ! -f "$binary" ]; then
  echo "There is no executable at $binary" >&2
  exit 1
fi

case "$(uname -s)" in
  Linux)
    if [ -z "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then
      # No display, as on a build server: bring a virtual one, and the session bus that the
      # application uses to find an instance that is already running.
      export WEBKIT_DISABLE_DMABUF_RENDERER=1
      exec dbus-run-session -- xvfb-run -a "$0" "$@"
    fi
    data_dir="${XDG_DATA_HOME:-$HOME/.local/share}/$identifier"
    ;;
  Darwin)
    if file "$binary" | grep -q x86_64 && ! arch -x86_64 /usr/bin/true 2>/dev/null; then
      echo "Skipped: $binary is built for Intel and this Mac cannot run that."
      exit 0
    fi
    data_dir="$HOME/Library/Application Support/$identifier"
    ;;
  *)
    data_dir="$APPDATA/$identifier"
    ;;
esac

sidecar="$(dirname "$binary")/silverload-ffmpeg"
[ -f "$sidecar.exe" ] && sidecar="$sidecar.exe"
if [ -f "$sidecar" ]; then
  if ! version=$("$sidecar" -hide_banner -version 2>&1); then
    echo "The bundled FFmpeg at $sidecar does not run here:" >&2
    echo "$version" >&2
    exit 1
  fi
  echo "Bundled FFmpeg: ${version%%$'\n'*}"
fi

database="$data_dir/silverload.db"
created="and created its database"
if [ -f "$database" ]; then
  echo "Note: $database is there already, so only the start itself is checked."
  created="with the database it had"
fi

log=$(mktemp)
"$binary" >"$log" 2>&1 &
pid=$!
sleep "$seconds"

if ! kill -0 "$pid" 2>/dev/null; then
  wait "$pid"
  echo "Silverload stopped within $seconds seconds, with exit status $?. Its output:" >&2
  cat "$log" >&2
  exit 1
fi

kill "$pid" 2>/dev/null
wait "$pid" 2>/dev/null

if [ ! -f "$database" ]; then
  echo "Silverload ran, but did not create $database. Its output:" >&2
  cat "$log" >&2
  exit 1
fi

echo "Silverload started $created."
