#!/bin/sh
# Read-only preflight check for Edge Builder on iStoreOS (GID 65534 direct egress).
# Never runs airport probes, never touches airport/subscription domains, and never prints public IPs.
set -eu

expected_gid="${EXPECTED_GID:-65534}"
expected_mihomo="${EXPECTED_MIHOMO_VERSION:-v1.19.35}"
check_host="${EDGE_CHECK_HOST:-cp.cloudflare.com}"
check_url="${EDGE_CHECK_URL:-https://cp.cloudflare.com/generate_204}"

read_chain_packets() {
    chain="$1"
    nft list chain inet fw4 "$chain" | awk '
        /^[[:space:]]*meta skgid 65534 / && /return([[:space:]]|$)/ {
            found = 1
            for (i = 1; i < NF; i++) {
                if ($i == "packets" && $(i + 1) ~ /^[0-9]+$/) {
                    sum += $(i + 1)
                }
            }
        }
        END {
            if (!found) exit 1
            print sum + 0
        }'
}

before_tcp=$(read_chain_packets openclash_output) || {
    echo "FAIL: missing meta skgid 65534 return in inet fw4 openclash_output" >&2
    exit 1
}
before_udp=$(read_chain_packets openclash_mangle_output) || {
    echo "FAIL: missing meta skgid 65534 return in inet fw4 openclash_mangle_output" >&2
    exit 1
}

echo "Before check — skgid 65534 packets: openclash_output=$before_tcp openclash_mangle_output=$before_udp"

docker compose run --rm --no-deps --entrypoint sh \
    -e "EXPECTED_GID=$expected_gid" \
    -e "EXPECTED_MIHOMO_VERSION=$expected_mihomo" \
    -e "EDGE_CHECK_HOST=$check_host" \
    -e "EDGE_CHECK_URL=$check_url" \
    edge-builder -eu -c '
actual_gid=$(id -g)
echo "Container GID: $actual_gid"
if [ "$actual_gid" != "$EXPECTED_GID" ]; then
    echo "FAIL: expected GID $EXPECTED_GID, got $actual_gid" >&2
    exit 1
fi

mihomo_ver=$(/usr/local/bin/mihomo -v | head -n 1)
echo "Mihomo version: $mihomo_ver"
case "$mihomo_ver" in
    *"$EXPECTED_MIHOMO_VERSION"*) ;;
    *)
        echo "FAIL: expected Mihomo $EXPECTED_MIHOMO_VERSION" >&2
        exit 1
        ;;
esac

if [ ! -r /etc/resolv.conf ]; then
    echo "FAIL: /etc/resolv.conf is not readable" >&2
    exit 1
fi

resolv_summary=$(awk '\''
    $1 == "nameserver" {
        ns = $2
        total++
        if (ns == "::1" || ns ~ /^127\./ || ns ~ /^198\.(18|19)\./) {
            bad++
        }
    }
    END {
        printf "%d %d\n", total + 0, bad + 0
    }'\'' /etc/resolv.conf)
set -- $resolv_summary
ns_total="$1"
ns_bad="$2"
echo "Container /etc/resolv.conf: nameservers=$ns_total loopback_or_fakeip=$ns_bad"
if [ "$ns_total" -lt 1 ] || [ "$ns_bad" -gt 0 ]; then
    echo "FAIL: /etc/resolv.conf must contain valid non-loopback, non-Fake-IP nameservers" >&2
    exit 1
fi

node --input-type=module -e '\''
import { lookup } from "node:dns/promises";
import { isIPv4 } from "node:net";

const host = process.env.EDGE_CHECK_HOST || "cp.cloudflare.com";
const url = process.env.EDGE_CHECK_URL || "https://cp.cloudflare.com/generate_204";

const { address } = await lookup(host, { family: 4 });
if (!isIPv4(address)) {
  console.error("FAIL: DNS lookup did not return an IPv4 address");
  process.exit(1);
}
const isLoopback = /^127\./.test(address);
const isFakeIp = /^198\.(18|19)\./.test(address);
console.log(`DNS lookup (${host}): IPv4 resolved, loopback=${isLoopback}, fakeIp=${isFakeIp}`);
if (isLoopback || isFakeIp) {
  console.error("FAIL: resolved IPv4 is loopback or in 198.18.0.0/15 Fake-IP range");
  process.exit(1);
}

const response = await fetch(url, {
  method: "HEAD",
  redirect: "manual",
  signal: AbortSignal.timeout(8000),
});
console.log(`Public connectivity check (${host}): HTTP ${response.status}`);
if (response.status < 200 || response.status >= 400) {
  console.error(`FAIL: unexpected HTTP status ${response.status}`);
  process.exit(1);
}
'\''
'

after_tcp=$(read_chain_packets openclash_output)
after_udp=$(read_chain_packets openclash_mangle_output)
delta_tcp=$((after_tcp - before_tcp))
delta_udp=$((after_udp - before_udp))
delta_total=$((delta_tcp + delta_udp))

echo "After check  — skgid 65534 packets: openclash_output=$after_tcp (+$delta_tcp) openclash_mangle_output=$after_udp (+$delta_udp)"

if [ "$delta_total" -le 0 ]; then
    echo "FAIL: nft skgid 65534 packet counters did not increment (delta=$delta_total)" >&2
    exit 1
fi

echo "PASS: Edge Builder iStoreOS direct-egress preflight verified."
