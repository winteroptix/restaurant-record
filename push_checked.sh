#!/bin/bash
# Checked push for the PUBLIC restaurant-record repo.
# 1) Scans every commit ahead of origin/main for the actual secret values
#    (current + previous shared API key, photo secret, admin key,
#    registration key, per-user keys). Never prints them.
# 2) Asserts server/src/actions.ts in HEAD carries the __SHARED_API_KEY__
#    placeholder.
# 3) Only then pushes. Any hit aborts before anything leaves the machine.
set -u
cd "$(dirname "$0")"
SECRETS_DIR="$HOME/workspace/restaurant-record-d1-migration/worker"
export GIT_SSH_COMMAND="ssh -i $HOME/.ssh/id_ed25519 -o IdentitiesOnly=yes -o UserKnownHostsFile=$HOME/.ssh/known_hosts"
git fetch -q origin main || { echo "fetch failed; aborting"; exit 1; }
RANGE="origin/main..HEAD"
fail=0
for f in shared_key.txt shared_key_prev.txt photo_secret.txt admin_key.txt reg_key.txt; do
  [ -f "$SECRETS_DIR/$f" ] || continue
  val=$(cat "$SECRETS_DIR/$f")
  [ -n "$val" ] || continue
  for c in $(git rev-list $RANGE); do
    if git grep -q -F "$val" "$c" -- 2>/dev/null; then
      echo "BLOCKED: a registered secret value is present in commit $c (source file: $f). Scrub and rotate before pushing."
      fail=1
    fi
  done
done
for f in "$SECRETS_DIR"/user_keys/*.txt; do
  [ -f "$f" ] || continue
  val=$(cat "$f")
  [ -n "$val" ] || continue
  for c in $(git rev-list $RANGE); do
    if git grep -q -F "$val" "$c" -- 2>/dev/null; then
      echo "BLOCKED: a registered secret value is present in commit $c (source file: user_keys/$(basename "$f")). Scrub and rotate before pushing."
      fail=1
    fi
  done
done
if ! git show HEAD:server/src/actions.ts | grep -q "__SHARED_API_KEY__"; then
  echo "BLOCKED: server/src/actions.ts in HEAD does not carry the __SHARED_API_KEY__ placeholder."
  fail=1
fi
[ "$fail" = "1" ] && exit 1
echo "secret scan clean; pushing"
git push origin main
