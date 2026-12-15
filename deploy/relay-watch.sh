#!/bin/sh
# Run every two minutes from root cron. The curl config contains only the
# Worker HTTPS probe URL and its dedicated bearer header (mode 0600).
set -eu
umask 077
cd "$(dirname "$0")"
exec 9>watch.lock
flock -n 9 || exit 0
now=$(date +%s)
count=0 last=0 restarted=0 attempts=0
if [ -f watch.state ]; then
    read -r count last restarted attempts <watch.state || exit 1
fi

save() {
    printf '%s %s %s %s\n' "$count" "$last" "$restarted" "$attempts" >watch.next
    mv -f watch.next watch.state
}
# Require consecutive, explicit failures, not an ISP outage, a failed
# login, a missing Worker binding, or an airport refusing a subscription.
result=$(curl -q -sS --max-time 18 --connect-timeout 5 --proto '=https' \
    --max-filesize 64 -X POST -K probe.curl -w ' %{http_code}' 2>/dev/null) || result=unknown
case "$result" in
    'relay:ok 200')
        if [ "$count" -ne 0 ] || [ "$attempts" -ne 0 ]; then
            count=0 attempts=0
            save
            logger -t vault-relay 'End-to-end probe recovered'
        fi
        exit 0 ;;
    'relay:failed 502') ;;
    *) if [ "$count" -gt 0 ]; then count=0; save; fi
       logger -t vault-relay 'Inconclusive probe; no restart'
       exit 0 ;;
esac
if [ "$now" -lt "$last" ] || [ "$((now-last))" -gt 300 ]; then count=0; fi
last=$now
if [ "$count" -lt 3 ]; then count=$((count+1)); fi
save
[ "$count" -ge 3 ] || exit 0
[ "$((now-restarted))" -ge 1800 ] || exit 0
[ "$attempts" -lt 2 ] || exit 0
tunnel=mihomo-subscription-relay-tunnel
local_health=$(curl -q -fsS --noproxy '*' --max-time 4 http://127.0.0.1:8788/health) || local_health=unknown
if [ "$local_health" != '{"ok":true}' ] || [ "$(docker inspect -f '{{.State.Running}}' "$tunnel")" != true ]; then
    logger -t vault-relay 'Check local relay and tunnel; no restart'
    exit 0
fi
count=0 restarted=$now attempts=$((attempts+1))
save
logger -t vault-relay "Three confirmed failures; reconnecting tunnel ($attempts/2)"
docker restart -t 10 "$tunnel" >/dev/null
