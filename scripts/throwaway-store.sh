#!/bin/sh
# A throwaway store for one show: an APFS clone of the owner's store (~/HomeStudio, only read) that a workflow
# may break, with an engine on its own port that links the show's set folder into its library.
#
#   scripts/throwaway-store.sh <show> <port> [set folder]
#     show        a name, e.g. standup (the store lands in ~/HomeStudio-sets/stores/<show>)
#     port        the engine's port, not 4710 (the owner's engine)
#     set folder  default ~/HomeStudio-sets/<show>-*; linked, not copied, as library folder <its name>
#
# Leaves the engine running and prints its pid; stop it with `kill <pid>`. Re-running reuses the store if it is there.
# The clone is copy-on-write (cp -c): no extra disk until it is written. Its engine lock is removed so it starts.
set -eu
show=${1:?show name}
port=${2:?engine port}
[ "$port" != 4710 ] || { echo "4710 is the owner's engine: pick another port" >&2; exit 1; }
src=${HOMESTUDIO_SOURCE_STORE:-$HOME/HomeStudio}
root=$HOME/HomeStudio-sets/stores/$show
store=$root/store
set_dir=${3:-$(ls -d "$HOME/HomeStudio-sets/$show"-* 2>/dev/null | head -1)}
[ -d "$set_dir" ] || { echo "no set folder for $show" >&2; exit 1; }
repo=$(cd "$(dirname "$0")/.." && pwd)

if lsof -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then echo "port $port is taken" >&2; exit 1; fi
mkdir -p "$root"
if [ ! -d "$store" ]; then
  cp -c -R "$src" "$store"
  rm -f "$store/queue/engine.json"
fi

cd "$repo/packages/app"
HOMESTUDIO_PORT=$port HOMESTUDIO_STORE=$store nohup npx tsx src/main.ts > "$root/engine.log" 2>&1 &
pid=$!
i=0
until curl -sf "http://localhost:$port/api/library" >/dev/null; do
  i=$((i + 1)); [ $i -lt 60 ] || { echo "engine did not answer on :$port, see $root/engine.log" >&2; kill $pid; exit 1; }
  sleep 1
done
curl -sf -X POST "http://localhost:$port/api/library/folders/from-path" -H 'content-type: application/json' \
  -d "{\"path\":\"$set_dir\",\"folder\":\"$(basename "$set_dir")\",\"requestedBy\":\"cli\"}" >/dev/null || true
echo "store=$store port=$port pid=$pid folder=$(basename "$set_dir")"
