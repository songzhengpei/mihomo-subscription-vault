#!/bin/sh
# One-click iStoreOS CLI helper for Edge Builder.
# Always refreshes WAN direct-DNS override before probing so broadband redials
# never leave stale DNS resolvers in docker-compose.override.yml.
#
# Usage:
#   sh ./update-main.sh probe              # Run full probe & build checklist (no publish)
#   sh ./update-main.sh reuse              # Fast reapply Baota template using last-verified
#   sh ./update-main.sh inspect            # Zero-probe drift check
#   sh ./update-main.sh publish [run-id]   # Explicitly publish a validated run
#   sh ./update-main.sh auto               # Probe + publish only if validation succeeds
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
cd "$SCRIPT_DIR"

usage() {
    cat <<'EOF'
Usage: sh ./update-main.sh <probe | reuse | inspect | publish [run-id] | auto>

  probe              刷新直连 DNS 并执行完整检测，生成待审阅清单（不自动发布）
  reuse              刷新直连 DNS 并沿用上次可信节点快速重套宝塔底板（不自动发布）
  inspect            零探测漂移巡检（检查机场改名/删节点）
  publish [run-id]   发布最新（或指定）已通过三层校验的 run
  auto               刷新直连 DNS → 完整检测 → 仅校验通过时自动发布
EOF
}

refresh_dns() {
    sh ./render-istoreos-direct.sh --write
}

cmd="${1:-}"
case "$cmd" in
    probe)
        refresh_dns
        docker compose run --rm edge-builder run --probe --require-gid 65534
        ;;
    reuse)
        refresh_dns
        docker compose run --rm edge-builder run --reuse-verified --require-gid 65534
        ;;
    inspect)
        docker compose run --rm edge-builder inspect
        ;;
    publish)
        if [ "$#" -ge 2 ] && [ -n "$2" ]; then
            docker compose run --rm edge-builder publish --run "$2"
        else
            docker compose run --rm edge-builder publish
        fi
        ;;
    auto)
        refresh_dns
        docker compose run --rm edge-builder run --probe --require-gid 65534
        docker compose run --rm edge-builder publish
        ;;
    -h|--help|"")
        usage
        [ -n "$cmd" ] || exit 1
        ;;
    *)
        echo "Unknown command: $cmd" >&2
        usage >&2
        exit 1
        ;;
esac
