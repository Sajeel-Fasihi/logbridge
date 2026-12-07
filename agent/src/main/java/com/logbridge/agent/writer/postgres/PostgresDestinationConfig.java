package com.logbridge.agent.writer.postgres;

import java.util.Map;

/** Connection settings for the Postgres destination. The password is read from the env var named by LB_DEST_PASSWORD_ENV. */
public record PostgresDestinationConfig(String host, int port, String database, String user, String password, String schema) {

    public static PostgresDestinationConfig fromEnv(Map<String, String> env) {
        String passwordEnv = env.getOrDefault("LB_DEST_PASSWORD_ENV", "PG_TARGET_PASSWORD");
        String password = env.get(passwordEnv);
        if (password == null || password.isEmpty()) {
            throw new IllegalArgumentException("destination password env var " + passwordEnv + " is not set");
        }
        return new PostgresDestinationConfig(
                req(env, "LB_DEST_HOST"),
                Integer.parseInt(env.getOrDefault("LB_DEST_PORT", "5432")),
                req(env, "LB_DEST_DATABASE"),
                req(env, "LB_DEST_USER"),
                password,
                env.getOrDefault("LB_DEST_SCHEMA", "public"));
    }

    public String jdbcUrl() {
        return "jdbc:postgresql://" + host + ":" + port + "/" + database + "?ApplicationName=logbridge-agent";
    }

    private static String req(Map<String, String> env, String k) {
        String v = env.get(k);
        if (v == null || v.isBlank()) throw new IllegalArgumentException(k + " is required");
        return v.trim();
    }

    @Override
    public String toString() {
        return "PostgresDestination[" + host + ":" + port + "/" + database + " user=" + user + " schema=" + schema + "]";
    }
}
