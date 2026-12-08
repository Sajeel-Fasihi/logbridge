package com.logbridge.agent.runtime;

import static com.logbridge.agent.runtime.RunnerHarness.*;
import static org.junit.jupiter.api.Assertions.*;

import com.logbridge.agent.source.MySqlDialect;
import com.logbridge.agent.spec.PipelineSpec;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.testcontainers.mysql.MySQLContainer;
import org.testcontainers.postgresql.PostgreSQLContainer;
import org.testcontainers.utility.DockerImageName;

/**
 * MySQL 8.4 -> Postgres through {@link PipelineRunner}: snapshot, streaming with several statements on one key inside
 * one transaction (srcPos must order them), restart, prerequisite checks, validation and re-sync.
 */
@Tag("integration")
class MySqlPipelineIT {
    @TempDir Path dataDir;

    private static final String SRC_ROWS = "SELECT id, qty, note, amount, DATE_FORMAT(created, '%Y-%m-%d %H:%i:%s.%f') FROM test.orders ORDER BY id";
    private static final String DST_ROWS = "SELECT id, qty, note, amount, to_char(created, 'YYYY-MM-DD HH24:MI:SS.US') FROM public.orders ORDER BY id";

    @Test
    void mysqlToPostgres() throws Exception {
        try (var my = new MySQLContainer(DockerImageName.parse("mysql:8.4"))
                     .withCommand("--server-id=1", "--log-bin=mysql-bin", "--binlog-format=ROW", "--binlog-row-image=FULL",
                             "--gtid-mode=ON", "--enforce-gtid-consistency=ON");
             var pg = new PostgreSQLContainer(DockerImageName.parse("postgres:16"))) {
            my.start();
            pg.start();
            try (Connection c = DriverManager.getConnection(my.getJdbcUrl(), "root", my.getPassword())) {
                exec(c,
                        "CREATE TABLE test.orders (id BIGINT PRIMARY KEY, qty INT NOT NULL, note VARCHAR(100), amount DECIMAL(10,2), created DATETIME(6) NOT NULL)",
                        "INSERT INTO test.orders WITH RECURSIVE s(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM s WHERE n < 300) "
                                + "SELECT n, n % 7, CONCAT('note ', n), n * 2.5, TIMESTAMP('2026-12-08 10:00:00.123456') + INTERVAL n SECOND FROM s");
            }

            RunnerHarness h = new RunnerHarness(dataDir, "pipe_myrunner01");
            h.env.put("MY_PW", my.getPassword());
            h.env.put("DST_PW", pg.getPassword());
            h.source = h.connection("conn_my", "mysql_source", h.settings()
                    .put("host", my.getHost()).put("port", my.getMappedPort(3306)).put("user", "root")
                    .put("passwordEnv", "MY_PW").put("serverId", 5401).put("sslMode", "disabled"));
            h.destination = h.connection("conn_dst", "postgres_destination", h.settings()
                    .put("host", pg.getHost()).put("port", pg.getMappedPort(5432)).put("database", pg.getDatabaseName())
                    .put("user", pg.getUsername()).put("passwordEnv", "DST_PW").put("schema", "public"));

            try (Connection src = DriverManager.getConnection(my.getJdbcUrl(), "root", my.getPassword());
                 Connection dst = DriverManager.getConnection(pg.getJdbcUrl(), pg.getUsername(), pg.getPassword())) {

                PipelineSpec spec = h.spec(1, List.of("test.orders"));
                var dialect = new MySqlDialect();
                try (Connection c = dialect.connect(spec.source())) {
                    var checks = dialect.checkPrerequisites(c, spec.source(), List.of("test.orders"));
                    assertTrue(checks.stream().allMatch(x -> Boolean.TRUE.equals(x.get("ok"))), checks.toString());
                    var tables = dialect.listTables(c);
                    assertTrue(tables.stream().anyMatch(t -> "test.orders".equals(t.get("table")) && Boolean.TRUE.equals(t.get("hasPrimaryKey"))), tables.toString());
                }

                PipelineRunner r = h.start(spec);
                waitFor(() -> count(dst, "SELECT count(*) FROM public.orders") == 300, "snapshot", 180);
                waitFor(() -> "streaming".equals(r.status()), "streaming", 60);
                assertEquals(rows(src, SRC_ROWS), rows(dst, DST_ROWS));

                // Several changes to one key inside one transaction, plus inserts/deletes: newest must win.
                src.setAutoCommit(false);
                exec(src, "UPDATE test.orders SET qty = 101 WHERE id = 1",
                        "UPDATE test.orders SET qty = 102, note = 'second' WHERE id = 1",
                        "INSERT INTO test.orders VALUES (301, 1, 'tx insert', 1.00, NOW(6))",
                        "DELETE FROM test.orders WHERE id = 2",
                        "UPDATE test.orders SET qty = 103 WHERE id IN (1, 3, 4)");
                src.commit();
                exec(src, "UPDATE test.orders SET note = 'next tx' WHERE id = 1", "DELETE FROM test.orders WHERE id = 301");
                src.commit();
                src.setAutoCommit(true);
                waitFor(() -> rows(src, SRC_ROWS).equals(rows(dst, DST_ROWS)), "streamed transaction", 60);
                assertEquals(List.of("1|103|next tx"), rows(dst, "SELECT id, qty, note FROM public.orders WHERE id = 1"));

                // Restart from offsets: no replays visible, new changes flow.
                r.stop();
                PipelineRunner r2 = h.start(spec);
                exec(src, "INSERT INTO test.orders VALUES (400, 4, 'after restart', 4.00, NOW(6))");
                waitFor(() -> rows(src, SRC_ROWS).equals(rows(dst, DST_ROWS)), "changes after restart", 90);

                List<Map<String, Object>> v = r2.validate(List.of("test.orders"));
                assertEquals(Boolean.TRUE, v.get(0).get("match"), v.toString());

                exec(dst, "DELETE FROM public.orders WHERE id > 250");
                r2.requestResync("test.orders");
                exec(src, "UPDATE test.orders SET qty = 999 WHERE id = 10", "INSERT INTO test.orders VALUES (401, 1, 'during resync', 1.00, NOW(6))");
                waitFor(() -> rows(src, SRC_ROWS).equals(rows(dst, DST_ROWS)), "re-sync to converge", 120);
                waitFor(() -> "streaming".equals(phase(r2, "test.orders")), "resync finished", 60);
                r2.stop();
                assertTrue(h.errors.isEmpty(), h.errors.toString());
            }
        }
    }
}
