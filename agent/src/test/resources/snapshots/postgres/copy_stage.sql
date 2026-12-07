COPY "_lb_stage_orders" ("id", "customer_id", "quantity", "amount", "status", "ordered_on", "created_at", "attributes", "_lb_op", "_lb_src_pos") FROM STDIN (FORMAT text)
