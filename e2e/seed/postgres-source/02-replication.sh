#!/usr/bin/env bash
# The prerequisites a DBA runs on a real source (the "Source prerequisites" screen will generate the same SQL):
# a login role with REPLICATION, SELECT on the replicated tables, and a publication for those tables.
set -euo pipefail

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v repl_password="$LB_REPLICATOR_PASSWORD" <<'SQL'
CREATE ROLE lb_replicator WITH LOGIN REPLICATION PASSWORD :'repl_password';
GRANT USAGE ON SCHEMA public TO lb_replicator;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO lb_replicator;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO lb_replicator;
CREATE PUBLICATION logbridge_pub FOR TABLE public.customers, public.products, public.orders;
SQL
