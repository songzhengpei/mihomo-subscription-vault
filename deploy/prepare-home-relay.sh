#!/usr/bin/env bash
# Stage only the private relay and its tunnel. Use a new directory so existing
# credentials, proxy configuration and live deployments are never overwritten.
set -euo pipefail
umask 077
root="$(cd "$(dirname "$0")/.." && pwd)"
target="${1:-/opt/mihomo-subscription-relay}"
if [[ "$target" != /* || -e "$target" || -L "$target" ]]; then
    echo "Choose a new absolute directory for the home relay." >&2
    exit 1
fi
mkdir -m 0700 -- "$target"
for file in Dockerfile .dockerignore docker-compose.yml; do
    cp "$root/deploy/vps-relay/$file" "$target/$file"
done
cp "$root/scripts/upstream-relay.mjs" "$target/upstream-relay.mjs"
# iStoreOS includes BusyBox cp and chmod, but may not have install(1).
chmod 0644 "$target/Dockerfile" "$target/.dockerignore" "$target/docker-compose.yml" "$target/upstream-relay.mjs"
cat > "$target/.env" <<'EOF'
RELAY_USE_ENV_PROXY=0
RELAY_HTTP_PROXY=
RELAY_PREFER_IPV6=0
EOF
echo "Prepared $target. Add the private tunnel-token there before starting Compose."
