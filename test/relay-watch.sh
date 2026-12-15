#!/bin/sh
# Isolated, deterministic BusyBox/POSIX exercise. No Docker or network calls.
set -eu
umask 077
dir=$(mktemp -d)
trap 'rm -f "$dir"/watch.sh "$dir"/watch.* "$dir"/curl "$dir"/docker "$dir"/logger "$dir"/date "$dir"/calls; rmdir "$dir"' EXIT
cp "$1" "$dir/watch.sh"
cd "$dir"
cat >curl <<'EOF'
#!/bin/sh
case "$*" in
  *127.0.0.1*) echo "$LOCAL";;
  *) echo "$RESULT";;
esac
EOF
cat >docker <<'EOF'
#!/bin/sh
case "$1" in
 inspect) echo true;;
 restart) echo "$*" >>calls;;
 *) exit 1;;
esac
EOF
printf '%s\n' '#!/bin/sh' 'echo "$NOW"' >date
printf '%s\n' '#!/bin/sh' 'exit 0' >logger
chmod 700 curl docker date logger
export PATH="$dir:$PATH" LOCAL='{"ok":true}' NOW=100000
: >calls
step() {
  NOW=$((NOW+120))
  RESULT="$1" sh ./watch.sh
  [ "$(wc -l <calls)" -eq "$2" ] || exit 1
}
bad='relay:failed 502'
good='relay:ok 200'
step "$bad" 0
step "$bad" 0
step 'blocked 403' 0
step "$bad" 0
step "$bad" 0
LOCAL=failed
step "$bad" 0
LOCAL='{"ok":true}'
step "$good" 0
step "$bad" 0
step "$bad" 0
step "$bad" 1
step "$bad" 1
step "$bad" 1
step "$bad" 1
NOW=$((NOW+1800))
step "$bad" 1
step "$bad" 1
step "$bad" 2
NOW=$((NOW+1800))
step "$bad" 2
step "$bad" 2
step "$bad" 2
step "$good" 2
[ "$(grep -c '^restart -t 10 mihomo-subscription-relay-tunnel$' calls)" -eq 2 ]
echo "relay watch recovery tests passed"
