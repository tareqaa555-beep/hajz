#!/bin/sh
set -e
# Mounted volumes (Railway Volumes, Docker named volumes) start out root-owned
# and hide the /data ownership baked into the image. Fix ownership so the app
# can write its JSON store under DATA_DIR, then drop privileges to node.
mkdir -p "${DATA_DIR:-/data}"
chown -R node:node "${DATA_DIR:-/data}"
exec su-exec node "$@"
