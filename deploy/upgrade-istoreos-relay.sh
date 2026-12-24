#!/bin/sh
# Run from the existing home Compose directory. Argument: staged JS file.
set -eu
umask 077
name=mihomo-subscription-relay
local_image=$name:local
source_file=${1:?Supply the new upstream-relay.mjs}
for f in "$source_file" upstream-relay.mjs docker-compose.yml Dockerfile; do
    test -f "$f" && test ! -L "$f" || exit 1
done
test "$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$name")" = "$(pwd -P)"
test "$(docker inspect -f '{{.Config.Image}}' "$name")" = "$local_image"
old=$(docker inspect -f '{{.Image}}' "$name")
test -n "$old"
has_override=0
files="$(pwd -P)/docker-compose.yml"
if [ -f docker-compose.override.yml ]; then
    test ! -L docker-compose.override.yml
    has_override=1
    files="$files,$(pwd -P)/docker-compose.override.yml"
fi
running_files=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.config_files"}}' "$name")
case "$running_files" in
    "$files") ;;
    "$(pwd -P)/docker-compose.yml,$(pwd -P)"/direct-????????-??????/direct.yml)
        # The first activation uses a dated candidate before persisting it.
        test "$has_override" = 1
        cmp -s "${running_files#*,}" docker-compose.override.yml ;;
    *) echo "Compose files differ from running relay. Check overrides before upgrading." >&2; exit 1 ;;
esac
compose() {
    if [ "$has_override" = 1 ]; then
        docker compose -f docker-compose.yml -f docker-compose.override.yml "$@"
    else
        docker compose -f docker-compose.yml "$@"
    fi
}
start_relay() {
    compose up -d --no-deps --force-recreate --no-build --pull never --wait --wait-timeout 75 relay </dev/null
}
compose config --quiet
mkdir .relay-upgrade-lock
work=.relay-upgrade-lock
stamp=$(date +%Y%m%d%H%M%S)-$$
rollback=$name:rollback-$stamp
candidate=$name:candidate-$stamp
switched=0
cleanup() {
    rc=$?
    trap - EXIT HUP INT TERM
    if [ "$switched" = 1 ]; then
        echo "Restoring relay from $rollback" >&2
        cp -p "$work/previous" upstream-relay.mjs
        docker image tag "$rollback" "$local_image"
        start_relay
        test "$(docker inspect -f '{{.Image}}' "$name")" = "$old"
    fi
    rm -f "$work/previous" "$work/build/Dockerfile" "$work/build/upstream-relay.mjs"
    rmdir "$work/build" "$work"
    exit "$rc"
}
mkdir "$work/build"
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
docker image tag "$old" "$rollback"
echo "Rollback image: $rollback"
cp -p upstream-relay.mjs "$work/previous"
# Send only the two build inputs, even if the deployment has no .dockerignore.
cp Dockerfile "$work/build/Dockerfile"
cp "$source_file" "$work/build/upstream-relay.mjs"
chmod 0644 "$work/build/upstream-relay.mjs"
docker build -t "$candidate" "$work/build"
new=$(docker image inspect -f '{{.Id}}' "$candidate")
switched=1
docker image tag "$candidate" "$local_image"
cp "$work/build/upstream-relay.mjs" upstream-relay.mjs
start_relay
test "$(docker inspect -f '{{.Image}}' "$name")" = "$new"
if [ "$has_override" = 1 ]; then test "$(docker exec "$name" id -g)" = 65534; fi
probe() {
    curl -q -fsS --noproxy '*' -m 5 "http://127.0.0.1:8788/$1"
}
test "$(probe health)" = '{"ok":true}'
test "$(probe capabilities)" = '{"version":2,"fetch":true,"doh":true}'
switched=0
echo "Relay v2 verified. Retained $rollback"
