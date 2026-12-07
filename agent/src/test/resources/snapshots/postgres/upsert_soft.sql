INSERT INTO "public"."orders" AS t ("id", "customer_id", "quantity", "amount", "status", "ordered_on", "created_at", "attributes", "_lb_src_pos", "_lb_deleted")
SELECT "id", "customer_id", "quantity", "amount", "status", "ordered_on", "created_at", "attributes", "_lb_src_pos", false FROM (SELECT DISTINCT ON ("id") * FROM "_lb_stage_orders" WHERE "_lb_op" <> 'd' ORDER BY "id", "_lb_src_pos" DESC) s
ON CONFLICT ("id") DO UPDATE SET
  "customer_id" = EXCLUDED."customer_id",
  "quantity" = EXCLUDED."quantity",
  "amount" = EXCLUDED."amount",
  "status" = EXCLUDED."status",
  "ordered_on" = EXCLUDED."ordered_on",
  "created_at" = EXCLUDED."created_at",
  "attributes" = EXCLUDED."attributes",
  "_lb_src_pos" = EXCLUDED."_lb_src_pos",
  "_lb_synced_at" = now(),
  "_lb_deleted" = false
WHERE EXCLUDED."_lb_src_pos" > t."_lb_src_pos"
