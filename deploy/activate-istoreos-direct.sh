#!/bin/sh
# Run from the existing Compose deployment with the rendered YAML as argument.
set -eu
umask 077
set -C
relay=mihomo-subscription-relay
tunnel=mihomo-subscription-relay-tunnel
for f in compose.yml compose.yaml docker-compose.yaml compose.override.yml compose.override.yaml docker-compose.override.yml docker-compose.override.yaml; do
    if [ -e "$f" ] || [ -L "$f" ]; then
        echo "Existing $f requires a manual merge." >&2
        exit 1
    fi
done
for c in "$relay" "$tunnel"; do
    dir=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$c")
    test "$dir" = "$(pwd -P)" || { echo "Wrong deployment directory." >&2; exit 1; }
    files=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.config_files"}}' "$c")
    test "$files" = "$dir/docker-compose.yml" || { echo "Custom Compose stack requires a manual merge." >&2; exit 1; }
    image=$(docker inspect -f '{{.Config.Image}}' "$c")
    test "$(docker inspect -f '{{.Image}}' "$c")" = "$(docker image inspect -f '{{.Id}}' "$image")"
done

backup="direct-$(date +%Y%m%d-%H%M%S)"
mkdir -m 700 "$backup"
cat docker-compose.yml > "$backup/original.yml"
printf '%s\n' "${1:?Missing rendered override}" > "$backup/direct.yml"
echo "Backup: $backup"
candidate() {
    docker compose -f docker-compose.yml -f "$backup/direct.yml" "$@"
}
candidate config --quiet
test "$(candidate config | grep -c 'user: .*:65534')" = 2
echo "Compose checks passed."
restore() {
    echo "Restoring the original two containers." >&2
    docker compose -f docker-compose.yml up -d --no-build --pull never relay tunnel </dev/null
}
trap restore EXIT
candidate up -d --force-recreate --no-build --pull never --wait --wait-timeout 75 relay tunnel </dev/null
for c in "$relay" "$tunnel"; do
    pid=$(docker inspect -f '{{.State.Pid}}' "$c")
    test "$(awk '/^Gid:/{print $3}' "/proc/$pid/status")" = 65534
done
test "$(curl -q -fsS --noproxy '*' -m 4 http://127.0.0.1:8788/health)" = '{"ok":true}'
# Persist only after the connector has registered. Preserve the old deployment on failure.
for i in 1 2 3 4 5 6 7 8 9 10 11 12; do
    if docker logs --tail 60 "$tunnel" 2>&1 | grep -q 'Registered tunnel connection'; then
        cat "$backup/direct.yml" > docker-compose.override.yml
        trap - EXIT
        echo "Tunnel registered. Compose override installed."
        exit 0
    fi
    sleep 4
done
echo "No registration observed." >&2
exit 1
