INSERT INTO "public"."orders" AS t ("id", "_lb_src_pos", "_lb_deleted")
SELECT "id", "_lb_src_pos", true FROM (SELECT DISTINCT ON ("id") * FROM "_lb_stage_orders" WHERE "_lb_op" = 'd' ORDER BY "id", "_lb_src_pos" DESC) s
ON CONFLICT ("id") DO UPDATE SET
  "_lb_deleted" = true,
  "_lb_src_pos" = EXCLUDED."_lb_src_pos",
  "_lb_synced_at" = now()
WHERE EXCLUDED."_lb_src_pos" > t."_lb_src_pos"
