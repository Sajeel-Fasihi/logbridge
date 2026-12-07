INSERT INTO "public"."orders__changes" ("id", "customer_id", "quantity", "amount", "status", "ordered_on", "created_at", "attributes", "_lb_op", "_lb_src_pos")
SELECT "id", "customer_id", "quantity", "amount", "status", "ordered_on", "created_at", "attributes", "_lb_op", "_lb_src_pos" FROM "_lb_stage_orders"
