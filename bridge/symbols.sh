#!/bin/sh
# Writes the address table the bridge reads when the game does not export its names (2.1.26 and later):
#   symbols.sh FACTORIO_APP OUT_DIR   ->  OUT_DIR/BUILD-UUID.sym, one "name hexaddress" per line
# The names are the ones bridge.m asks for; the addresses come from the game's own debug file, which must be of the same build.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
bin="$1/Contents/MacOS/factorio"; dbg="$bin.dSYM/Contents/Resources/DWARF/factorio"; out="$2"
id() { dwarfdump --uuid "$1" | awk '/arm64/ {print $2}'; }
uuid=$(id "$bin")
[ -f "$dbg" ] && [ "$(id "$dbg")" = "$uuid" ] || dbg="$bin" # no debug file of this build: what the game itself still names
mkdir -p "$out"
want=$(mktemp); trap 'rm -f "$want"' EXIT
grep -oE '(gameSym|sym)\("[A-Za-z0-9_]+"\)' "$here/bridge.m" | sed 's/.*"\(.*\)".*/_\1/' | sort -u > "$want"
nm -arch arm64 "$dbg" | awk -v want="$want" 'BEGIN { while ((getline n < want) > 0) w[n] = 1 } NF == 3 && ($3 in w) && !d[$3]++ { print substr($3, 2), $1 }' > "$out/$uuid.sym"
n=$(wc -l < "$want" | tr -d ' '); got=$(wc -l < "$out/$uuid.sym" | tr -d ' ')
echo "symbols: $got of $n names for build $uuid"
[ "$got" = "$n" ]
