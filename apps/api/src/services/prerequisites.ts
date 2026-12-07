import type { MySqlSourceSettings, PostgresSourceSettings } from "@logbridge/contracts";

/**
 * Generates the SQL a DBA runs once on a source so Logbridge can read its log. Pure function (UI screen,
 * REST and the MCP check_source_prerequisites tool all show the same text). Contains no secrets: the password
 * is a placeholder the DBA fills in.
 */
export function prerequisiteSql(
  type: "postgres_source" | "mysql_source",
  settings: PostgresSourceSettings | MySqlSourceSettings,
  tables: string[],
): string {
  if (type === "postgres_source") {
    const s = settings as PostgresSourceSettings;
    const user = ident(s.user);
    const publication = s.publicationName ?? "logbridge_pub";
    const schemas = [...new Set(tables.map((t) => t.split(".")[0]!))];
    const tableList = tables.length ? tables.map((t) => t.split(".").map(ident).join(".")).join(", ") : "<schema.table>, ...";
    return [
      "-- 1. Server settings (postgresql.conf or your cloud provider's parameter group), then restart:",
      "--      wal_level = logical",
      "--      max_replication_slots >= 4   (one per pipeline, plus headroom)",
      "--      max_wal_senders >= 4",
      "-- 2. A login role for Logbridge with replication rights:",
      `CREATE ROLE ${user} WITH LOGIN REPLICATION PASSWORD '<choose-a-password>';`,
      `-- On Amazon RDS / Aurora use instead:  GRANT rds_replication TO ${user};`,
      "-- 3. Read access to the replicated tables (needed for the initial snapshot):",
      ...schemas.map((sc) => `GRANT USAGE ON SCHEMA ${ident(sc)} TO ${user};`),
      ...(tables.length ? [`GRANT SELECT ON ${tableList} TO ${user};`] : [`GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${user};`]),
      "-- 4. A publication listing the tables (run as the table owner):",
      `CREATE PUBLICATION ${ident(publication)} FOR TABLE ${tableList};`,
      "-- Adding tables later:",
      `--   ALTER PUBLICATION ${ident(publication)} ADD TABLE <schema.table>;`,
    ].join("\n");
  }
  const s = settings as MySqlSourceSettings;
  return [
    "-- 1. Server settings (my.cnf or your cloud provider's parameter group):",
    "--      binlog_format = ROW",
    "--      binlog_row_image = FULL",
    "--      gtid_mode = ON, enforce_gtid_consistency = ON   (recommended)",
    "--      binlog retention >= 24 hours (binlog_expire_logs_seconds / RDS: CALL mysql.rds_set_configuration('binlog retention hours', 24))",
    "-- 2. A user for Logbridge:",
    `CREATE USER '${s.user.replace(/'/g, "''")}'@'%' IDENTIFIED BY '<choose-a-password>';`,
    `GRANT SELECT, RELOAD, SHOW DATABASES, REPLICATION SLAVE, REPLICATION CLIENT ON *.* TO '${s.user.replace(/'/g, "''")}'@'%';`,
  ].join("\n");
}

const ident = (s: string) => (/^[a-z_][a-z0-9_]*$/.test(s) ? s : `"${s.replace(/"/g, '""')}"`);
