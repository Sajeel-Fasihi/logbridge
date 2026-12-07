CREATE TABLE IF NOT EXISTS "RAW"."SHOP"."orders" (
  "id" NUMBER(19,0) NOT NULL,
  "customer_id" NUMBER(19,0),
  "quantity" NUMBER(10,0),
  "amount" NUMBER(12,2),
  "status" VARCHAR,
  "ordered_on" DATE,
  "created_at" TIMESTAMP_NTZ(9),
  "attributes" VARIANT,
  "_lb_src_pos" VARCHAR(40) NOT NULL,
  "_lb_synced_at" TIMESTAMP_NTZ(9) NOT NULL DEFAULT SYSDATE(),
  PRIMARY KEY ("id")
)
