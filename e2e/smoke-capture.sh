#!/usr/bin/env bash
# Smoke test for the Day 1 capture path against the running compose stack:
#   1. stream a few changes and wait for a flush
#   2. restart the agent
#   3. stream more changes and check that srcPos keeps increasing across the restart and nothing is replayed
# Usage (repo root, stack up): bash e2e/smoke-capture.sh
set -euo pipefail
cd "$(dirname "$0")/.."

PIPE=pipe_local0001
psql_src() { docker compose exec -T postgres-source psql -U postgres -d shop -qAt -c "$1" >/dev/null; }
manifests() { docker compose exec -T agent sh -c "ls /data/batches/$PIPE/manifests 2>/dev/null | wc -l"; }
wait_flush() {
  local n=$1 deadline=$((SECONDS + 120))
  until [ "$(manifests)" -gt "$n" ]; do
    [ $SECONDS -lt $deadline ] || { echo "FAIL: no flush within 120s"; exit 1; }
    sleep 3
  done
}
dump_streamed() {
  docker compose exec -T agent sh -c "cd /data/batches/$PIPE && for t in public.*; do zcat \$t/*.ndjson.gz; done" \
    | grep -v '"op":"r"' || true
}

tag=$(date +%s)
n=$(manifests)
psql_src "UPDATE public.orders SET status='paid', updated_at=now() WHERE id = 1; INSERT INTO public.customers(email, full_name) VALUES ('pre-$tag@example.com', 'Pre');"
wait_flush "$n"
pre_pos=$(dump_streamed | grep "pre-$tag" | sed -E 's/.*"srcPos":"([0-9]+)".*/\1/')

docker compose restart agent >/dev/null 2>&1
until docker compose logs agent --since 120s 2>&1 | grep -q "Starting replication stream"; do sleep 2; done

n=$(manifests)
psql_src "UPDATE public.orders SET status='shipped', updated_at=now() WHERE id = 1; INSERT INTO public.customers(email, full_name) VALUES ('post-$tag@example.com', 'Post');"
wait_flush "$n"
events=$(dump_streamed)
post_pos=$(echo "$events" | grep "post-$tag" | sed -E 's/.*"srcPos":"([0-9]+)".*/\1/')
pre_count=$(echo "$events" | grep -c "pre-$tag" || true)

echo "pre-restart srcPos:  $pre_pos"
echo "post-restart srcPos: $post_pos"
[[ "$post_pos" > "$pre_pos" ]] || { echo "FAIL: srcPos went backwards across restart"; exit 1; }
[ "$pre_count" -eq 1 ] || { echo "FAIL: pre-restart event appears $pre_count times (replayed after committed flush)"; exit 1; }
echo "PASS"
