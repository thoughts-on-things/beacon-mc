#!/bin/sh
# Named volumes come up root-owned on first creation. Make the SQLite volume
# writable before dropping to the unprivileged `node` user.
set -e
mkdir -p /data
chown -R node:node /data
exec gosu node "$@"
