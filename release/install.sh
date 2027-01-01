#!/bin/sh
# torca webOS installer. Usage: curl -fsSL https://torcahq.com/webos/install.sh | sh
# It needs Docker with the compose plugin, already installed and running.
# It downloads compose.yml into one folder, checks it, and starts torca webOS.
# It never uses sudo, never installs Docker and writes only inside that folder.
# Settings (environment variables):
#   TORCA_WEBOS_DIR   install folder         (default: ~/torca-webos)
#   TORCA_WEBOS_PORT  port on this machine   (default: 3310)
#   TORCA_WEBOS_FROM  where the files come from (default: the latest release)
# Everything is inside main, called on the last line: a cut download runs nothing.
set -eu

say() { printf 'torca: %s\n' "$*"; }
die() { say "$*" >&2; exit 1; }

main() {
  dir=${TORCA_WEBOS_DIR:-$HOME/torca-webos}
  port=${TORCA_WEBOS_PORT:-3310}
  from=${TORCA_WEBOS_FROM:-https://github.com/torcahq/torca-webos/releases/latest/download}

  command -v docker >/dev/null 2>&1 || die "Docker is not installed. Install Docker, then run this again: https://docs.docker.com/get-docker/"
  docker compose version >/dev/null 2>&1 || die "Docker is here, but 'docker compose' does not work. Install the Docker Compose plugin."
  docker info >/dev/null 2>&1 || die "Docker does not answer. Start Docker, or check that your user may use it, then run this again."

  if [ -f "$dir/compose.yml" ]; then
    say "already installed in $dir. Your data is kept."
    found=$(sed -n 's/^PORT=//p' "$dir/.env" 2>/dev/null | tail -n 1)
    port=${found:-$port}
  else
    case $port in ''|*[!0-9]*|??????*) die "TORCA_WEBOS_PORT must be a number from 1 to 65535, not '$port'." ;; esac
    [ "$port" -ge 1 ] && [ "$port" -le 65535 ] || die "TORCA_WEBOS_PORT must be a number from 1 to 65535, not '$port'."
    # Never through a proxy: it would answer for a free port too.
    # Something that answers, or times out, is using the port. Only "refused" (7) means free.
    rc=0; curl -s --noproxy '*' -o /dev/null --max-time 2 "http://127.0.0.1:$port" || rc=$?
    [ "$rc" = 7 ] || die "port $port is in use. Use another one: curl -fsSL https://torcahq.com/webos/install.sh | TORCA_WEBOS_PORT=$((port + 1)) sh"
    made=""; [ -e "$dir" ] || made=$dir
    tmp=$(mktemp -d "${TMPDIR:-/tmp}/torca-webos.XXXXXX")
    trap 'rm -rf "$tmp"; [ -z "$made" ] || rm -rf "$made"' EXIT
    trap 'exit 130' INT; trap 'exit 143' TERM
    curl -fsSL "$from/compose.yml" -o "$tmp/compose.yml" && curl -fsSL "$from/SHA256SUMS" -o "$tmp/SHA256SUMS" || die "download failed from $from. Nothing was installed."
    want=$(awk '$2 == "compose.yml" || $2 == "*compose.yml" { print $1 }' "$tmp/SHA256SUMS")
    if command -v sha256sum >/dev/null 2>&1; then got=$(sha256sum "$tmp/compose.yml"); else got=$(shasum -a 256 "$tmp/compose.yml"); fi
    [ -n "$want" ] && [ "${got%% *}" = "$want" ] || die "checksum does not match. Nothing was installed."
    mkdir -p "$dir"
    mv "$tmp/compose.yml" "$dir/compose.yml"
    printf 'PORT=%s\n' "$port" >"$dir/.env"
    trap 'rm -rf "$tmp"' EXIT
  fi

  cd "$dir"
  docker compose up -d --wait || die "it did not start. See why with: cd $dir && docker compose logs"

  rc=0; out=$(docker compose exec -T web torca-webos setup-code </dev/null) || rc=$?
  case $rc in
    0) say "open this link to create the admin account (it holds the one-time setup code):"; printf '%s\n' "$out" ;;
    3) say "it is already set up. Sign in at http://localhost:$port" ;;
    *) die "could not make the setup link (exit $rc). See the log with: cd $dir && docker compose logs" ;;
  esac
}

main "$@"
