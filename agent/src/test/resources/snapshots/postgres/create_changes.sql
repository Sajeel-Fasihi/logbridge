CREATE TABLE IF NOT EXISTS "public"."orders__changes" (
  "id" bigint,
  "customer_id" bigint,
  "quantity" integer,
  "amount" numeric(12,2),
  "status" text,
  "ordered_on" date,
  "created_at" timestamptz(6),
  "attributes" jsonb,
  "_lb_op" char(1) NOT NULL,
  "_lb_src_pos" varchar(40) COLLATE "C" NOT NULL,
  "_lb_synced_at" timestamptz NOT NULL DEFAULT now()
)
