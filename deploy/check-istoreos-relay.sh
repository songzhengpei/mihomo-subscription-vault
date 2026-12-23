#!/bin/sh
# Read-only checks. Report comparisons, never addresses, raw logs or response bodies.
set -eu
relay=mihomo-subscription-relay
tunnel=mihomo-subscription-relay-tunnel
for c in "$relay" "$tunnel"; do
    pid=$(docker inspect -f '{{.State.Pid}}' "$c")
    test "$pid" -gt 0 || { echo "$c is stopped"; exit 1; }
    gid=$(awk '/^Gid:/{print $3}' "/proc/$pid/status")
    echo "$c effective GID: $gid"
    test "$gid" = 65534 || { echo "Expected direct group 65534"; exit 1; }
done
test "$(curl -q -fsS --noproxy '*' -m 4 http://127.0.0.1:8788/health)" = '{"ok":true}'
echo 'Local Relay health: OK'
printf 'Registrations in the last 50 tunnel log lines: '
docker logs --tail 50 "$tunnel" 2>&1 | grep -c 'Registered tunnel connection' || true
check_counters() {
    for chain in openclash_output openclash_mangle_output; do
        nft list chain inet fw4 "$chain" | awk -v name="$chain" '
            /meta skgid 65534 .*return/ {
                for (i=1;i<NF;i++) if ($i=="packets") print name, "group packets:", $(i+1)
                found=1
            }
            END {if(!found) {print name, "missing direct group"; exit 1}}'
    done
}

# A Tailscale STUN observation is an optional reference, not a requirement.
reference=""
if command -v tailscale >/dev/null 2>&1; then
    reference=$(tailscale netcheck 2>/dev/null | awk '/IPv4: yes,/{split($NF,a,":"); print a[1]; exit}')
fi
export RELAY_CHECK_REFERENCE="$reference"
check_counters
start=$(date -u '+%Y-%m-%dT%H:%M:%S')
docker exec -i -e RELAY_CHECK_REFERENCE "$relay" node --input-type=module <<'RELAYNODE'
import { isIPv4 } from "node:net";
import { lookup } from "node:dns/promises";

const reference = process.env.RELAY_CHECK_REFERENCE;
const observed = new Set();
let successes = 0;
let failed = false;
try {
  const { address } = await lookup("region1.v2.argotunnel.com", { family: 4 });
  const fake = /^198\.(18|19)\./.test(address);
  console.log("Tunnel DNS:", fake ? "Fake-IP detected" : "outside Fake-IP range");
  if (fake) failed = true;
} catch {
  console.log("Tunnel DNS lookup failed");
  failed = true;
}

async function probe(url) {
  const host = new URL(url).hostname;
  try {
    const response = await fetch("http://127.0.0.1:8788/fetch", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url, maxBytes: 65536, maxRedirects: 0, timeoutMs: 10000 }),
      signal: AbortSignal.timeout(16500),
    });
    const text = await response.text();
    const ip = text.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g)?.find(isIPv4);
    if (!response.ok || response.headers.get("x-vault-relay") !== "1" || !ip) {
      console.log(host, response.status, "no verified IP");
      return;
    }
    observed.add(ip);
    successes++;
    const result = !isIPv4(reference) ? "no STUN reference"
      : ip === reference ? "matches STUN" : "differs from STUN";
    console.log(host, response.status, result);
  } catch {
    console.log(host, "request failed");
  }
}

await Promise.all([
  "https://myip.ipip.net/",
  "https://www.cloudflare.com/cdn-cgi/trace",
  "https://api.ipify.org/",
  "https://checkip.amazonaws.com/",
].map(probe));
console.log("Verified responses:", successes, "distinct exits:", observed.size);
if (failed || successes < 2 || observed.size !== 1 ||
    (isIPv4(reference) && !observed.has(reference))) process.exitCode = 1;
RELAYNODE
check_counters
if [ -r /tmp/openclash.log ]; then
    tail -n 1400 /tmp/openclash.log | awk -v start="$start" '
        /^time="/ && substr($0,7,19)>=start &&
        /myip\.ipip\.net:443|api\.ipify\.org:443|www\.cloudflare\.com:443|checkip\.amazonaws\.com:443|:7844 / {n++}
        END {print "Matching OpenClash log entries:", n+0}'
else
    echo "OpenClash log unavailable"
fi
