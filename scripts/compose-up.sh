#!/usr/bin/env sh
set -eu

cd "$(dirname "$0")/.."

docker compose up -d --build "$@"
docker image prune --force --filter "label=com.semantica.image=explorer" >/dev/null
