package com.logbridge.agent.runtime;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.logbridge.agent.batch.BatchSink;
import com.logbridge.agent.spec.PipelineSpec;
import com.logbridge.agent.writer.BatchReader;
import com.logbridge.agent.writer.WriteOptions;
import com.logbridge.agent.writer.postgres.PostgresDestinationConfig;
import com.logbridge.agent.writer.postgres.PostgresWriter;
import com.logbridge.agent.writer.snowflake.SnowflakeConfig;
import com.logbridge.agent.writer.snowflake.SnowflakeWriter;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.Locale;

/** Destination writers and configs built from control-plane connection settings plus the agent's own env. */
public final class Sinks {
    private Sinks() {}

    public static BatchSink create(PipelineSpec.Endpoint dest, WriteOptions options, ObjectMapper mapper, Path batchDir) {
        return switch (dest.type()) {
            case "postgres_destination" -> new PostgresWriter(postgres(dest), options, new BatchReader(mapper), batchDir);
            case "snowflake_destination" -> new SnowflakeWriter(snowflake(dest), options, new BatchReader(mapper), batchDir, mapper);
            default -> throw new IllegalArgumentException("unsupported destination type " + dest.type());
        };
    }

    public static PostgresDestinationConfig postgres(PipelineSpec.Endpoint d) {
        return new PostgresDestinationConfig(
                d.text("host", "localhost"), d.integer("port", 5432), d.text("database", null), d.text("user", null),
                d.secret("passwordEnv"), d.text("schema", "public"));
    }

    public static SnowflakeConfig snowflake(PipelineSpec.Endpoint d) {
        JsonNode s = d.settings();
        JsonNode auth = s.path("auth");
        boolean keyPair = !"password".equals(auth.path("method").asText("key_pair"));
        String passphrase = null;
        String password = null;
        if (keyPair) {
            String ppEnv = auth.path("privateKeyPassphraseEnv").asText(null);
            if (ppEnv != null) passphrase = requireEnv(d, ppEnv);
        } else {
            password = requireEnv(d, auth.path("passwordEnv").asText(null));
        }
        JsonNode staging = s.path("staging");
        return new SnowflakeConfig(
                d.text("account", null),
                d.text("user", null),
                keyPair ? SnowflakeConfig.AuthMethod.KEY_PAIR : SnowflakeConfig.AuthMethod.PASSWORD,
                keyPair ? auth.path("privateKeyPath").asText(null) : null,
                passphrase,
                password,
                d.text("role", null),
                d.text("warehouse", null),
                d.text("database", null),
                d.text("schema", null),
                "named_stage".equals(staging.path("kind").asText()) ? staging.path("stageName").asText(null) : null,
                SnowflakeConfig.IdentifierCase.valueOf(d.text("identifierCase", "preserve").toUpperCase(Locale.ROOT)),
                SnowflakeConfig.TimestampType.valueOf(d.text("timestampType", "TIMESTAMP_NTZ").toUpperCase(Locale.ROOT)),
                d.text("queryTag", "logbridge"));
    }

    private static String requireEnv(PipelineSpec.Endpoint d, String name) {
        if (name == null) throw new PipelineSpec.MissingSecretException("no secret env var configured for " + d.type() + " " + d.connectionId());
        String v = d.env().apply(name);
        if (v == null || v.isEmpty()) {
            throw new PipelineSpec.MissingSecretException("environment variable " + name + " is not set on the agent (" + d.type() + " " + d.connectionId() + ")");
        }
        return v;
    }

    /** Connection test for a destination; returns a metadata-only summary. */
    public static String test(PipelineSpec.Endpoint d) throws Exception {
        return switch (d.type()) {
            case "postgres_destination" -> {
                PostgresDestinationConfig cfg = postgres(d);
                try (Connection c = DriverManager.getConnection(cfg.jdbcUrl(), cfg.user(), cfg.password());
                     Statement s = c.createStatement();
                     ResultSet rs = s.executeQuery("SELECT current_setting('server_version'), has_schema_privilege(current_user, '"
                             + cfg.schema().replace("'", "''") + "', 'CREATE')")) {
                    rs.next();
                    yield "connected: PostgreSQL " + rs.getString(1) + ", CREATE on schema " + cfg.schema() + ": " + (rs.getBoolean(2) ? "yes" : "NO");
                }
            }
            case "snowflake_destination" -> SnowflakeWriter.check(snowflake(d));
            default -> throw new IllegalArgumentException("unsupported destination type " + d.type());
        };
    }
}
