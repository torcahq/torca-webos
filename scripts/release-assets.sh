#!/bin/sh
# Usage: scripts/release-assets.sh VERSION FOLDER: puts the files of a GitHub release into FOLDER (install.sh, the compose files,
# SHA256SUMS). Stops when compose.yml names another major version than VERSION, so a release never installs an older one.
set -eu
version=$1 out=$2 major=${1%%.*}
case $out in /*) ;; *) out=$PWD/$out;; esac
cd "$(dirname "$0")/.."
grep -q "image: ghcr.io/torcahq/torca-webos:$major\$" release/compose.yml ||
  { echo "release/compose.yml does not name ghcr.io/torcahq/torca-webos:$major" >&2; exit 1; }
[ "$(node -p 'require("./package.json").version')" = "$version" ] || { echo "package.json is not at $version" >&2; exit 1; }
mkdir -p "$out"
cp release/install.sh release/compose.yml release/compose.https.yml "$out/"
cd "$out"
if command -v sha256sum >/dev/null 2>&1; then sha256sum install.sh compose.yml compose.https.yml; else shasum -a 256 install.sh compose.yml compose.https.yml; fi > SHA256SUMS
