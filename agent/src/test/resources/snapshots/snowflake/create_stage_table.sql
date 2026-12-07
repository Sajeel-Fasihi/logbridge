CREATE OR REPLACE TEMPORARY TABLE "_LB_STAGE_orders" (
  "id" NUMBER(19,0),
  "customer_id" NUMBER(19,0),
  "quantity" NUMBER(10,0),
  "amount" NUMBER(12,2),
  "status" VARCHAR,
  "ordered_on" DATE,
  "created_at" TIMESTAMP_NTZ(9),
  "attributes" VARIANT,
  "_lb_op" VARCHAR(1) NOT NULL,
  "_lb_src_pos" VARCHAR(40) NOT NULL
)
