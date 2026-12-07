DELETE FROM "public"."orders" t
USING (SELECT DISTINCT ON ("id") * FROM "_lb_stage_orders" WHERE "_lb_op" = 'd' ORDER BY "id", "_lb_src_pos" DESC) s
WHERE t."id" = s."id" AND t."_lb_src_pos" < s."_lb_src_pos"
