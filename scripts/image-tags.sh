#!/bin/sh
# Usage: printf '%s\n' RELEASED... | scripts/image-tags.sh VERSION: prints the names the image of VERSION gets, one on a line.
# A candidate gets only its own. 1.2, 1 and latest move only to the highest version they cover, so a late fix of an older version
# never takes people back.
set -eu
version=$1
all=$(cat; echo "$version") # always read it all: a writer whose reader has gone fails
echo "$version"
case $version in *-rc*) exit 0;; esac
highest() { printf '%s\n' "$all" | grep -E "^$1[0-9.]+\$" | sort -t. -k1,1n -k2,2n -k3,3n | tail -n 1; }
minor=${version%.*} major=${version%%.*}
[ "$(highest "$major\\.${minor#*.}\\.")" != "$version" ] || echo "$minor"
[ "$(highest "$major\\.")" != "$version" ] || echo "$major"
[ "$(highest "")" != "$version" ] || echo latest
