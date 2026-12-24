#!/bin/sh
#
# publish-gate.sh - the far side of publish.sh, and all its key needs to do.
#
# publish.sh runs this on the web host by sending it over ssh, so a host needs
# nothing installed. A host that wants to limit the key installs it and names
# it in authorized_keys:
#
#   command="/usr/local/bin/publish-gate.sh /var/www/archive",restrict ssh-ed25519 AAAA...
#
# From then on the key can put files under that one directory, and run the two
# operations below on it, and nothing else. Without this it is a shell as
# whoever owns the web root, held by the machine that runs every night.
#
# The file must belong to somebody the key does not log in as, and lie outside
# the web root: a gate its own visitor can rewrite is no gate.
#
#   publish-gate.sh ROOT             as a forced command: decide what was asked
#   publish-gate.sh ROOT finish      clean up after an upload and describe it
#   publish-gate.sh ROOT check       what the web root holds that it must not
#
# Nothing the client sends is ever given to a shell. A request is compared with
# the ones publish.sh makes; rsync's is taken apart, and rsync is started with
# the options and the directory named here.

set -u

ROOT="${1:?usage: publish-gate.sh ROOT [finish|check]}"
[ "$ROOT" = "/" ] || ROOT="${ROOT%/}"

refuse() {
  echo "publish-gate: refused: $1" >&2
  # sshd logs that the key was used, not what for.
  logger -p auth.warning -t publish-gate -- "refused: $1" 2>/dev/null || true
  exit 126
}

finish() {
  # The index the database replaced: 100 MB, in a directory that --delete does
  # not reach, served to anybody who asks for it.
  rm -f "$ROOT/data/search.js"

  # macOS ships openrsync, which ACCEPTS --chmod and silently ignores it, so
  # files arrive with the sender's umask - 700, which a web server's workers
  # cannot read. Fixing it on this side is the only reliable way.
  chmod -R a+rX "$ROOT"

  echo "  pages: $(find "$ROOT/html" -maxdepth 1 -name '*.html' | wc -l | tr -d ' ')"
  echo "  unreadable: $(find "$ROOT" -type f ! -perm -o=r | wc -l | tr -d ' ')"
  echo "  size: $(du -sh "$ROOT" | cut -f1)"
}

# What is actually THERE, not what somebody meant to send. This has to say that
# all is well rather than say nothing: an ls that failed also finds no strays.
check() {
  problems=0

  for part in index.html html data/search.db; do
    if [ ! -e "$ROOT/$part" ]; then
      echo "  WEB ROOT HAS NO $part"
      problems=1
    fi
  done

  # shellcheck disable=SC2010
  stray=$(ls -A "$ROOT/data" | grep -vxF -e search.db -e .rsync-partial)
  if [ -n "$stray" ]; then
    echo "  WEB ROOT HOLDS FILES IT SHOULD NOT, in data/:"
    echo "$stray" | sed 's/^/    /'
    problems=1
  fi

  # D and G are the ids of direct messages, group messages and private
  # channels: their pages, their chunks and their numbers.
  # shellcheck disable=SC2010
  dms=$(ls "$ROOT/html" | grep -E '^(channel-)?[DG][A-Z0-9]+([-.]|$)')
  if [ -n "$dms" ]; then
    echo "  WEB ROOT HOLDS $(echo "$dms" | wc -l | tr -d ' ') DIRECT-MESSAGE PAGES"
    problems=1
  fi

  [ "$problems" = 0 ] || return 1
  echo "  data/: search.db only"
  echo "  html/: no direct-message pages"
}

# An upload, and only an upload: rsync --server without --sender receives.
# Options are named rather than passed on, since an rsync server takes many
# that reach outside the directory (--log-file, --temp-dir, --backup-dir) and
# some that would let a later request do so (-l, a link to anywhere).
receive() {
  shift 2 # rsync --server
  delete=""
  partial=""
  options=""

  while [ $# -gt 2 ]; do
    case "$1" in
      --delete | --delete-during) delete="--delete" ;;
      --partial-dir)
        [ "$2" = ".rsync-partial" ] || refuse "$request"
        partial="--partial-dir=.rsync-partial"
        shift
        ;;
      --*) refuse "$request" ;;
      -*)
        [ -z "$options" ] || refuse "$request"
        options="$1"
        # Up to the e are options; after it is what the client can do.
        letters="${options%%e*}"
        case "${letters#-}" in
          *[!rtz]*) refuse "$request" ;;
        esac
        ;;
      *) refuse "$request" ;;
    esac
    shift
  done

  case "$# ${options:+options} $1 $2" in
    "2 options . $ROOT/" | "2 options . $ROOT/data/") ;;
    *) refuse "$request" ;;
  esac
  # Only somebody with other access could have made it one, but then it leads
  # out of here.
  [ ! -L "$ROOT/data" ] || refuse "$ROOT/data is a link"

  exec rsync --server "$options" ${delete:+"$delete"} ${partial:+"$partial"} . "$2"
}

forced() {
  request="${SSH_ORIGINAL_COMMAND:-}"
  PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
  # Or [A-Z] is whatever the client's locale, which sshd passes on, says it is.
  LC_ALL=C
  export PATH LC_ALL

  # Written into authorized_keys once and trusted ever after, so it is checked
  # where a mistake costs nothing.
  case "$ROOT" in
    / | *[!A-Za-z0-9._/-]* | *..* | [!/]*)
      refuse "the root must be a plain absolute path, not $ROOT"
      ;;
  esac
  [ -d "$ROOT" ] || refuse "there is no $ROOT"

  # publish.sh sends this script along with the request, for a host that has
  # not installed it. It is not read here.
  case "$request" in
    "sh -s -- '$ROOT' finish") finish ;;
    "sh -s -- '$ROOT' check") check ;;
    "rsync --server "*)
      case "$request" in
        *[!A-Za-z0-9\ ._/-]*) refuse "$request" ;;
      esac
      set -f
      # shellcheck disable=SC2086
      receive $request
      ;;
    "") refuse "a login" ;;
    *) refuse "$request" ;;
  esac
}

case "${2:-}" in
  finish) finish ;;
  check) check ;;
  "") forced ;;
  *) echo "publish-gate: no operation called $2" >&2; exit 2 ;;
esac
