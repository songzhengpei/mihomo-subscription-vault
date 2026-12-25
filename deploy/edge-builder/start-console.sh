#!/bin/sh
# Refresh iStoreOS direct-egress WAN DNS override and start/update edge-console.
#
# Usage:
#   sh ./start-console.sh            # Render DNS override and start edge-console
#   sh ./start-console.sh --build    # Rebuild image from latest repo before starting
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
cd "$SCRIPT_DIR"

if [ ! -f .env ]; then
    echo "Missing deploy/edge-builder/.env — copy .env.example and set EDGE_CONSOLE_PASSCODE first." >&2
    exit 1
fi

sh ./render-istoreos-direct.sh --write

if [ "${1:-}" = "--build" ]; then
    docker compose up -d --build edge-console
else
    docker compose up -d edge-console
fi

host=$(awk -F= '/^EDGE_CONSOLE_HOST=/{print $2; exit}' .env 2>/dev/null | tr -d '\r"' || true)
[ -n "$host" ] || host="127.0.0.1"
port=$(awk -F= '/^EDGE_CONSOLE_PORT=/{print $2; exit}' .env 2>/dev/null | tr -d '\r"' || true)
[ -n "$port" ] || port="8789"

echo "Edge Console started on ${host}:${port}."
if [ "$host" = "127.0.0.1" ]; then
    echo "Listening on loopback for Cloudflare Workers VPC Service (EDGE_CONSOLE)."
else
    lan_ip=$(ip -4 addr show br-lan 2>/dev/null | awk '/inet /{split($2,a,"/"); print a[1]; exit}' || true)
    if [ -n "$lan_ip" ]; then
        echo "Open on LAN / Tailscale: http://${lan_ip}:${port}"
    else
        echo "Open on LAN / Tailscale: http://<router-lan-ip>:${port}"
    fi
fi
