MERGE INTO "RAW"."SHOP"."orders" t
USING (
  SELECT * FROM "_LB_STAGE_orders"
  QUALIFY ROW_NUMBER() OVER (PARTITION BY "id" ORDER BY "_lb_src_pos" DESC) = 1
) s
ON t."id" = s."id"
WHEN MATCHED AND s."_lb_op" = 'd' AND s."_lb_src_pos" > t."_lb_src_pos" THEN DELETE
WHEN MATCHED AND s."_lb_op" <> 'd' AND s."_lb_src_pos" > t."_lb_src_pos" THEN UPDATE SET
  "customer_id" = s."customer_id",
  "quantity" = s."quantity",
  "amount" = s."amount",
  "status" = s."status",
  "ordered_on" = s."ordered_on",
  "created_at" = s."created_at",
  "attributes" = s."attributes",
  "_lb_src_pos" = s."_lb_src_pos",
  "_lb_synced_at" = SYSDATE()
WHEN NOT MATCHED AND s."_lb_op" <> 'd' THEN INSERT ("id", "customer_id", "quantity", "amount", "status", "ordered_on", "created_at", "attributes", "_lb_src_pos")
  VALUES (s."id", s."customer_id", s."quantity", s."amount", s."status", s."ordered_on", s."created_at", s."attributes", s."_lb_src_pos")
