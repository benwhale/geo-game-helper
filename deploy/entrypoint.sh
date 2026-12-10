#!/bin/sh
# Clone or update the repo, build it, serve the build with `vite preview`,
# then check for new commits every UPDATE_INTERVAL seconds and rebuild.
# A failed build keeps the last good version running.
set -u

REPO_URL=${REPO_URL:-https://github.com/benwhale/geo-game-helper.git}
BRANCH=${BRANCH:-main}
UPDATE_INTERVAL=${UPDATE_INTERVAL:-300}
PORT=${PORT:-4173}
SRC=/data/src
WWW=/data/www
PID=""

log() { echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] $*"; }

build() {
  log "Building $(git -C "$SRC" rev-parse --short HEAD)"
  cd "$SRC" || return 1
  # No dependency install scripts: the build doesn't need them, and this runs
  # whatever lands on the branch without a human step.
  npm ci --ignore-scripts --no-audit --no-fund --loglevel=error || return 1
  npx tsc --noEmit || return 1
  rm -rf "$WWW.new"
  npx vite build --outDir "$WWW.new" --emptyOutDir || return 1
  rm -rf "$WWW.old"
  if [ -d "$WWW" ]; then mv "$WWW" "$WWW.old"; fi
  mv "$WWW.new" "$WWW"
  log "Build ready"
}

start_server() {
  cd "$SRC" || exit 1
  node node_modules/vite/bin/vite.js preview --outDir "$WWW" \
    --host 0.0.0.0 --port "$PORT" --strictPort &
  PID=$!
}

stop_server() {
  if [ -n "$PID" ]; then kill "$PID" 2>/dev/null; wait "$PID" 2>/dev/null; fi
  PID=""
}

trap 'stop_server; exit 0' TERM INT

if [ ! -d "$SRC/.git" ]; then
  log "Cloning $REPO_URL ($BRANCH)"
  git clone --branch "$BRANCH" "$REPO_URL" "$SRC" || exit 1
fi
cd "$SRC" || exit 1
# Offline at boot is fine: serve the last build we have.
if git fetch -q origin "$BRANCH"; then git reset -q --hard "origin/$BRANCH"; fi

if ! build; then
  if [ -d "$WWW" ]; then
    log "Build failed, serving the previous build"
  else
    log "Build failed and there is no previous build"
    exit 1
  fi
fi
start_server

while true; do
  sleep "$UPDATE_INTERVAL" &
  wait $!
  cd "$SRC" || continue
  if git fetch -q origin "$BRANCH" &&
    [ "$(git rev-parse HEAD)" != "$(git rev-parse "origin/$BRANCH")" ]; then
    git reset -q --hard "origin/$BRANCH"
    if build; then
      stop_server
      start_server
    else
      log "Build failed, still serving the previous build"
    fi
  fi
  if [ -z "$PID" ] || ! kill -0 "$PID" 2>/dev/null; then
    log "Server stopped, restarting it"
    start_server
  fi
done
