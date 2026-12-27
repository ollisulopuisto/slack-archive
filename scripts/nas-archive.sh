#!/bin/sh
# Archive one Slack workspace, publish the public half, and clean up after
# itself.
#
#   Usage:  nas-archive.sh <workspace-directory-name>
#
# Machine-specific paths, hosts, and the image pin live in a config file that
# is not this script:
#
#   NAS_ARCHIVE_CONF  (default /root/.slack-archive/nas.conf)
#
# Copy scripts/nas-archive.conf.example there and fill it in. The Slack token
# is a file named after the workspace under TOKEN_DIR (default
# /root/.slack-archive/tokens/<workspace>), mounted into the container at
# /run/secrets/slack-token. It does not live in the archive tree.

set -eu

WORKSPACE="${1:?usage: nas-archive.sh <workspace-directory-name>}"
CONF="${NAS_ARCHIVE_CONF:-/root/.slack-archive/nas.conf}"

if [ ! -f "$CONF" ] && [ -f "$(dirname "$0")/nas.conf" ]; then
  CONF="$(dirname "$0")/nas.conf"
fi

if [ ! -f "$CONF" ]; then
  echo "nas-archive.sh: no config at $CONF" >&2
  echo "Copy scripts/nas-archive.conf.example and fill it in." >&2
  exit 1
fi

# shellcheck disable=SC1090
. "$CONF"

: "${ROOT:?ROOT is required in $CONF}"
: "${IMAGE:?IMAGE is required in $CONF}"
: "${TIMEZONE:?TIMEZONE is required in $CONF}"
: "${RUN_AS:?RUN_AS is required in $CONF}"

ARCHIVE="$ROOT/$WORKSPACE/slack-archive"
TOKEN_DIR="${TOKEN_DIR:-/root/.slack-archive/tokens}"
TOKEN_FILE="$TOKEN_DIR/$WORKSPACE"
HEARTBEAT_URL_FILE="${HEARTBEAT_URL_FILE:-/root/.nas-heartbeat-url}"
PING_URL_FILE="${PING_URL_FILE:-/root/.slack-archive/ping-url}"
START_CHANNEL="${START_CHANNEL:-}"
EXCLUDE_USER_FILES="${EXCLUDE_USER_FILES:-}"
SEARCH_EXCLUDE_USERS="${SEARCH_EXCLUDE_USERS:-}"
SYNC_KEY="${SYNC_KEY:-}"
SYNC_HOST="${SYNC_HOST:-}"
PUBLISH_DIR="${PUBLISH_DIR:-}"
SITE="${SITE:-}"
GROUP_ADD="${GROUP_ADD:-}"
MEDIA_KEY="${MEDIA_KEY:-}"
MEDIA_DEST="${MEDIA_DEST:-}"
MEDIA_PORT="${MEDIA_PORT:-23}"
MEDIA_KNOWN_HOSTS="${MEDIA_KNOWN_HOSTS:-}"

# Reading the pictures on another machine. All optional: with OCR_HOST empty the
# two steps below do nothing and say nothing.
OCR_HOST="${OCR_HOST:-}"
OCR_KEY="${OCR_KEY:-}"
OCR_DIR="${OCR_DIR:-slack-archive-ocr}"
OCR_PORT="${OCR_PORT:-22}"
OCR_KNOWN_HOSTS="${OCR_KNOWN_HOSTS:-}"

HEARTBEAT_PID=""

# What went wrong after the archive itself was done, for report().
PROBLEMS=""

LOG="$ROOT/logs/$WORKSPACE.log"
LOCK="$ROOT/logs/$WORKSPACE.lock"

mkdir -p "$ROOT/logs"

log() {
  echo "$(date '+%Y-%m-%d %H:%M:%S') $*" >> "$LOG"
}

heartbeat_start() {
  if [ ! -f "$HEARTBEAT_URL_FILE" ]; then
    log "HEARTBEAT SKIP: no $HEARTBEAT_URL_FILE - the NAS may shut down mid-render"
    return 0
  fi

  url=$(cat "$HEARTBEAT_URL_FILE")
  if [ -z "$url" ]; then
    log "HEARTBEAT SKIP: $HEARTBEAT_URL_FILE is empty"
    return 0
  fi

  if ! curl -sf -m 10 -X POST -H 'Content-Type: application/json' \
      -d '{"client":"nas-archive.sh"}' "$url" >/dev/null 2>&1
  then
    log "HEARTBEAT SKIP: webhook unreachable - the NAS may shut down mid-render"
    return 0
  fi

  while :; do
    sleep 240
    curl -sf -m 10 -X POST -H 'Content-Type: application/json' \
      -d '{"client":"nas-archive.sh"}' "$url" >/dev/null 2>&1 \
      || log "HEARTBEAT: ping failed"
  done &
  HEARTBEAT_PID=$!
  log "HEARTBEAT started (pid $HEARTBEAT_PID)"
}

heartbeat_stop() {
  [ -n "$HEARTBEAT_PID" ] || return 0
  kill "$HEARTBEAT_PID" 2>/dev/null || true
  HEARTBEAT_PID=""
}

find_docker() {
  for candidate in \
    /usr/local/bin/docker \
    /var/packages/ContainerManager/target/usr/bin/docker \
    /var/packages/Docker/target/usr/bin/docker \
    /usr/bin/docker
  do
    [ -x "$candidate" ] && { echo "$candidate"; return 0; }
  done
  command -v docker 2>/dev/null && return 0
  return 1
}

problem() {
  PROBLEMS="${PROBLEMS:+$PROBLEMS, }$1"
}

# Tell somebody who is not this machine how the night went. A failure cannot be
# left to report itself: the night the NAS is off, nothing here runs at all. So
# the other end expects a ping every night and raises the alarm when none
# comes, and only a night where everything worked pings.
#
# /fail is how healthchecks.io is told at once instead of by silence. A service
# that does not know it answers with an error, and still gets the silence.
report() {
  if [ ! -s "$PING_URL_FILE" ]; then
    log "PING SKIP: no $PING_URL_FILE - nobody is told when a night fails"
    return 0
  fi

  ping_url=$(head -n 1 "$PING_URL_FILE" | tr -d '[:space:]')

  if [ "$1" -eq 0 ] && [ -z "$PROBLEMS" ]; then
    if curl -sf -m 30 --retry 3 "$ping_url" > /dev/null 2>&1; then
      log "PING OK"
    else
      log "PING FAIL: could not report a good night, expect a false alarm"
    fi
    return 0
  fi

  log "PING WITHHELD: ${PROBLEMS:-the archive run, exit $1}"
  case "$ping_url" in
    *\?*) ;;
    *)
      curl -sf -m 30 --retry 3 --data-raw "failed: ${PROBLEMS:-the archive run, exit $1}" \
        "${ping_url%/}/fail" > /dev/null 2>&1 || true
      ;;
  esac
}

on_exit() {
  _status=$?
  heartbeat_stop
  [ "$_status" -eq 0 ] || log "DIED: exit $_status"
  report "$_status"
  tail -n 5000 "$LOG" > "$LOG.tmp" 2>/dev/null && mv "$LOG.tmp" "$LOG"
}

on_signal() {
  log "DIED: signal, stopping"
  heartbeat_stop
  exit 143
}

if [ ! -d "$ARCHIVE" ]; then
  log "FAIL: no archive directory at $ARCHIVE"
  exit 1
fi

if [ ! -f "$TOKEN_FILE" ]; then
  log "FAIL: no Slack token at $TOKEN_FILE"
  exit 1
fi

if [ ! -f /etc/passwd ]; then
  log "FAIL: no /etc/passwd to mount, ssh inside the container will not start"
  exit 1
fi

exec 9>"$LOCK"
if ! flock -n 9; then
  log "SKIP: a previous run is still going"
  exit 0
fi

CONTAINER_NAME=$(printf '%s' "slack-archive-$WORKSPACE" | tr -c 'a-zA-Z0-9_.-' '_')

# DOCKER overrides the search, as it does in prune-images.sh: the tests use it.
DOCKER="${DOCKER:-$(find_docker)}" || { log "FAIL: docker not found"; exit 1; }

GROUP_ADD_ARGS=""
if [ -n "$GROUP_ADD" ]; then
  GROUP_ADD_ARGS="--group-add $GROUP_ADD"
fi

trap on_exit EXIT
trap on_signal INT TERM

log "START $IMAGE (docker: $DOCKER)"
heartbeat_start

log "PULL $IMAGE"
if "$DOCKER" pull "$IMAGE" >> "$LOG" 2>&1; then
  log "PULL OK"
else
  log "PULL WARN: failed to pull $IMAGE, continuing with local cache"
fi

sweep_backups() {
  ls -1dt "$ARCHIVE"/data_backup_* 2>/dev/null | tail -n +3 | while read -r old; do
    log "removing old backup $(basename "$old")"
    rm -rf "$old"
  done

  for trashed in "$ARCHIVE"/.Trash-*; do
    [ -d "$trashed" ] || continue
    log "removing trashed backup $(basename "$trashed")"
    rm -rf "$trashed"
  done
}

prune_images() {
  DOCKER="$DOCKER" "$(dirname "$0")/prune-images.sh" "$IMAGE" 3 2>&1 | while read -r line; do
    log "$line"
  done
}

sync_index() {
  if [ -z "$SYNC_KEY" ] || [ ! -f "$SYNC_KEY" ]; then
    log "SYNC SKIP: no key at ${SYNC_KEY:-'(unset)'}, nothing shipped"
    [ -z "$SYNC_KEY" ]
    return
  fi

  if [ -z "$SYNC_HOST" ]; then
    log "SYNC SKIP: SYNC_HOST is empty"
    return 0
  fi

  if [ ! -f "$ARCHIVE/data/search.db" ] || [ ! -f "$ARCHIVE/data/search.js" ]; then
    log "SYNC SKIP: search.db or search.js missing in $ARCHIVE/data"
    return 1
  fi

  log "SYNC START $(du -ch "$ARCHIVE/data/search.db" "$ARCHIVE/data/search.js" 2>/dev/null | tail -1 | cut -f1)"

  # Empty path after the colon, NOT an absolute one. A key restricted to
  # rrsync resolves what it is given against that root. An absolute path
  # is stripped and nested one directory deeper, and rsync still exits 0.
  if rsync -z --timeout=1800 \
      -e "ssh -i $SYNC_KEY -o StrictHostKeyChecking=yes -o BatchMode=yes" \
      "$ARCHIVE/data/search.db" "$ARCHIVE/data/search.js" \
      "$SYNC_HOST:" >> "$LOG" 2>&1
  then
    log "SYNC OK"
  else
    status=$?
    log "SYNC FAIL: exit $status"
    return "$status"
  fi
}

sync_media() {
  if [ -z "$MEDIA_KEY" ] || [ ! -f "$MEDIA_KEY" ]; then
    log "MEDIA SKIP: no key at ${MEDIA_KEY:-'(unset)'}, nothing uploaded"
    [ -z "$MEDIA_KEY" ]
    return
  fi

  if [ -z "$MEDIA_DEST" ]; then
    log "MEDIA SKIP: MEDIA_DEST is empty"
    return 0
  fi

  if [ ! -d "$ARCHIVE/html/files" ]; then
    log "MEDIA SKIP: no files directory at $ARCHIVE/html/files"
    return 0
  fi

  log "MEDIA START"

  ssh_cmd="ssh -p $MEDIA_PORT -i $MEDIA_KEY -o StrictHostKeyChecking=yes -o BatchMode=yes"
  if [ -n "$MEDIA_KNOWN_HOSTS" ]; then
    ssh_cmd="$ssh_cmd -o UserKnownHostsFile=$MEDIA_KNOWN_HOSTS"
  fi

  # --chmod, not --perms: --perms would COPY the source mode, and the source
  # is whatever the archive downloaded a file with, unpredictable and beside
  # the point. What the file needs on the far side is exactly "the public
  # proxy can read it" - nothing more, nothing keyed to what it arrived as.
  #
  # Without either, the mode is left to rsync's own default for a new file:
  # the source permissions moderated by the umask of the process that creates
  # it - and that differs by how the upload was launched. Run by hand at a
  # terminal against this box it came out 0775; run the same command from
  # nas-archive.sh's cron-launched shell and it came out 0000. Every
  # attachment archived since incremental sync went live (v26.09.05.243)
  # uploaded unreadable - a 404 on the public proxy indistinguishable from a
  # file that was never downloaded at all.
  if rsync -rlt \
      --chmod=Da+rx,Fa+r \
      --exclude='@eaDir' \
      --partial --partial-dir=.rsync-partial \
      --stats --timeout=1800 \
      -e "$ssh_cmd" \
      "$ARCHIVE/html/files/" "$MEDIA_DEST" >> "$LOG" 2>&1
  then
    log "MEDIA OK"
  else
    status=$?
    log "MEDIA FAIL: exit $status"
    return "$status"
  fi
}

# Reading the pictures is slow, and this machine is the wrong one to do it on:
# the readings are made elsewhere (scripts/vps-ocr.sh) from files this machine
# sends, and come back as ocr.jsonl. The search index is still built HERE, so
# the file has to be here before it is.
#
# What follows is the ssh the OCR machine is reached with. The key is one that
# machine accepts for nothing but this.
ocr_configured() {
  [ -n "$OCR_HOST" ] || return 1

  if [ -z "$OCR_KEY" ] || [ ! -f "$OCR_KEY" ]; then
    log "$1 SKIP: no key at ${OCR_KEY:-'(unset)'}"
    return 1
  fi

  ocr_ssh="ssh -p $OCR_PORT -i $OCR_KEY -o StrictHostKeyChecking=yes -o BatchMode=yes"
  if [ -n "$OCR_KNOWN_HOSTS" ]; then
    ocr_ssh="$ocr_ssh -o UserKnownHostsFile=$OCR_KNOWN_HOSTS"
  fi
}

# Fetch what the OCR machine has read. It is the only place the file is
# written, so its copy is the one to keep - unless it is SHORTER than ours, in
# which case something is wrong over there (a restored backup, an empty disk)
# and replacing ours would throw away readings that took hours to make.
fetch_ocr() {
  ocr_configured "OCR FETCH" || return 0

  fetched="$ARCHIVE/data/ocr.jsonl.fetched"

  if rsync -t --timeout=300 -e "$ocr_ssh" \
      "$OCR_HOST:$OCR_DIR/data/ocr.jsonl" "$fetched" >> "$LOG" 2>&1
  then
    have=0
    [ -f "$ARCHIVE/data/ocr.jsonl" ] && have=$(wc -l < "$ARCHIVE/data/ocr.jsonl" | tr -d ' ')
    got=$(wc -l < "$fetched" | tr -d ' ')

    if [ "$got" -ge "$have" ]; then
      mv "$fetched" "$ARCHIVE/data/ocr.jsonl"
      log "OCR FETCH OK: $got readings"
    else
      rm -f "$fetched"
      log "OCR FETCH KEPT: the OCR machine has $got readings and this one has $have; kept ours"
    fi
  else
    status=$?
    rm -f "$fetched"
    # Not a failure of the archive: nothing has been read yet, or the machine
    # is off. The index is built with whatever readings are already here.
    log "OCR FETCH SKIP: exit $status (nothing read yet, or the machine is unreachable)"
  fi

  return 0
}

# Send what reading needs: channels.json and the message files of the channels
# that may be read. Direct messages are not in the list, so they are not sent.
# The list comes from the image because the NAS has no jq, and a list built in
# shell from JSON is how a direct message ends up on another machine.
#
# The remote directory has to exist (mkdir -p DIR/data there once): the oldest
# rsync this runs against creates only the last component of a path.
push_ocr_inputs() {
  ocr_configured "OCR PUSH" || return 0

  if [ ! -f "$ARCHIVE/data/channels.json" ]; then
    log "OCR PUSH SKIP: no channels.json in $ARCHIVE/data"
    return 0
  fi

  list="$ROOT/logs/$WORKSPACE.ocr-inputs"

  if ! "$DOCKER" run --rm \
      --user "$RUN_AS" \
      $GROUP_ADD_ARGS \
      --entrypoint node \
      -v "$ARCHIVE:/archive:ro" \
      "$IMAGE" \
      scripts/list-ocr-inputs.mjs /archive > "$list" 2>> "$LOG"
  then
    log "OCR PUSH FAIL: could not list the files to send"
    return 1
  fi

  log "OCR PUSH START $(wc -l < "$list" | tr -d ' ') files"

  if rsync -rt --timeout=1800 --files-from="$list" -e "$ocr_ssh" \
      "$ARCHIVE/data/" "$OCR_HOST:$OCR_DIR/data/" >> "$LOG" 2>&1
  then
    log "OCR PUSH OK"
  else
    status=$?
    log "OCR PUSH FAIL: exit $status"
    return "$status"
  fi
}

publish_site() {
  if [ -z "$PUBLISH_DIR" ] || [ -z "$SITE" ]; then
    log "PUBLISH SKIP: PUBLISH_DIR or SITE unset"
    return 0
  fi

  if [ ! -f "$PUBLISH_DIR/publish-key" ] || [ ! -f "$PUBLISH_DIR/known_hosts" ]; then
    log "PUBLISH SKIP: no key or known_hosts in $PUBLISH_DIR"
    return 1
  fi

  mkdir -p "$PUBLISH_DIR/publish-work"
  log "PUBLISH START"

  if "$DOCKER" run --rm \
      --name "${CONTAINER_NAME}_publish" \
      --user "$RUN_AS" \
      $GROUP_ADD_ARGS \
      --entrypoint bash \
      -e TZ="$TIMEZONE" \
      -e HOME=/tmp \
      -v "$ARCHIVE:/archive:ro" \
      -v "$PUBLISH_DIR/publish-work:/work" \
      -v "$PUBLISH_DIR/publish-key:/keys/id_ed25519:ro" \
      -v "$PUBLISH_DIR/known_hosts:/keys/known_hosts:ro" \
      -v /etc/passwd:/etc/passwd:ro \
      "$IMAGE" \
      scripts/publish.sh --archive /archive --work /work \
        --site "$SITE" \
        --ssh-key /keys/id_ed25519 --known-hosts /keys/known_hosts \
        --timezone "$TIMEZONE" \
        ${START_CHANNEL:+--start-channel "$START_CHANNEL"} \
        ${EXCLUDE_USER_FILES:+--exclude-user-files "$EXCLUDE_USER_FILES"} >> "$LOG" 2>&1
  then
    log "PUBLISH OK"
  else
    status=$?
    log "PUBLISH FAIL: exit $status"
    return "$status"
  fi
}

# The readings first: both indexes the run below builds use them.
fetch_ocr || true

# THE TWO EXCLUDE FLAGS DIFFER ON PURPOSE. DO NOT "FIX" THE MISMATCH.
#
#   the publish, the website:  --exclude-kinds        im,mpim,private
#   the archive run, the bot:  --search-exclude-kinds im,mpim
#
# The website excludes private everywhere; the bot's index does not. Two
# indexes are built, on purpose, because one file cannot answer to both rules.
if "$DOCKER" run --rm \
    --name "$CONTAINER_NAME" \
    --user "$RUN_AS" \
    $GROUP_ADD_ARGS \
    -e TZ="$TIMEZONE" \
    -e HOME=/tmp \
    -e TRASH_HARDER=1 \
    -e SLACK_TOKEN_FILE=/run/secrets/slack-token \
    -v "$ARCHIVE:/app/slack-archive" \
    -v "$TOKEN_FILE:/run/secrets/slack-token:ro" \
    "$IMAGE" \
    node bin/slack-archive.js --automatic \
      --timezone "$TIMEZONE" \
      --search-exclude-kinds im,mpim \
      ${SEARCH_EXCLUDE_USERS:+--search-exclude-users "$SEARCH_EXCLUDE_USERS"} \
      ${EXCLUDE_USER_FILES:+--exclude-user-files "$EXCLUDE_USER_FILES"} >> "$LOG" 2>&1
then
  sweep_backups
  log "OK"
  # One step that fails is no reason to leave out the next, and no reason to
  # call the night a good one.
  sync_index || problem "index sync"
  sync_media || problem "media sync"
  push_ocr_inputs || problem "OCR inputs"
  publish_site || problem "publish"
  prune_images
else
  status=$?
  log "FAIL: exit $status"
  exit "$status"
fi
