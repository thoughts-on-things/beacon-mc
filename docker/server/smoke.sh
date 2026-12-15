#!/usr/bin/env bash
# Exercise the real services and volume permissions without contacting Atlas
# or downloading a game server. The child stands in for /start.
set -euo pipefail
child='set -eu
test "$(id -u)" = 1000
test ! -r /data/.beacon-state/secrets.env
test ! -r /data/.beacon-state/db/db.sqlite
test ! -x /usr/local/bin/admin-node
test -z "${ADMIN_RPC_TOKEN:-}${BEACON_SESSION_SECRET:-}${DATABASE_URL:-}"
test -n "$RCON_PASSWORD"
echo test > /data/server.properties
exec sleep 300'
command=$(jq -cn --arg child "$child" '["bash","-c",$child]')
id=$(docker run -d --network none \
  -e BEACON_SERVER_COMMAND="$command" -e DATABASE_URL=private \
  -e BEACON_AUTH_CLIENT_ID=test -e BEACON_AUTH_CLIENT_SECRET=test \
  -e EULA=TRUE -e VERSION=26.3 -e PUBLIC_APP_URL=http://localhost:3000 \
  -e BOOTSTRAP_ADMIN_USERNAME=TestUser "$1")
trap 'docker rm -fv "$id" >/dev/null' EXIT
for attempt in {1..60}; do
  if docker exec "$id" test -f /data/server.properties; then break; fi
  sleep 1
done
docker exec "$id" test -f /data/server.properties
docker exec -u beacon-web "$id" sh -ec '
  test ! -r /data/server.properties
  test ! -r /data/.beacon-state/secrets.env
  test ! -x /usr/local/bin/admin-node
  test -w /data/.beacon-state/db/db.sqlite'
docker exec "$id" node -e '
  Promise.all([fetch("http://127.0.0.1:8080/health"), fetch("http://127.0.0.1:3000/", {redirect:"manual"})])
    .then(([rpc,web]) => process.exit(rpc.ok && web.status < 500 ? 0 : 1))'
docker stop -t 60 "$id"
test "$(docker inspect -f '{{.State.ExitCode}}' "$id")" = 0
docker logs "$id" 2>&1 | grep -F '[shutdown] clean' >/dev/null
