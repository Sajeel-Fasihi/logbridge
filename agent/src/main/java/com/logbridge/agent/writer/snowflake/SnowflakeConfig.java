package com.logbridge.agent.writer.snowflake;

import java.util.Map;
import java.util.Properties;

/**
 * Snowflake destination settings (mirrors SnowflakeDestinationSettings in packages/contracts). Secrets come from env
 * vars on the agent host only: the private key file path, the passphrase env var, or the password env var.
 */
public record SnowflakeConfig(
        String account,
        String user,
        AuthMethod authMethod,
        String privateKeyPath,
        String privateKeyPassphrase,
        String password,
        String role,
        String warehouse,
        String database,
        String schema,
        String namedStage,
        IdentifierCase identifierCase,
        TimestampType timestampType,
        String queryTag) {

    public enum AuthMethod { KEY_PAIR, PASSWORD }
    public enum IdentifierCase { PRESERVE, UPPER }
    public enum TimestampType { TIMESTAMP_NTZ, TIMESTAMP_TZ }

    public static SnowflakeConfig fromEnv(Map<String, String> env) {
        AuthMethod auth = AuthMethod.valueOf(env.getOrDefault("LB_SF_AUTH", "key_pair").toUpperCase());
        String keyPath = null, passphrase = null, password = null;
        if (auth == AuthMethod.KEY_PAIR) {
            keyPath = req(env, "LB_SF_PRIVATE_KEY_PATH");
            String ppEnv = env.get("LB_SF_PRIVATE_KEY_PASSPHRASE_ENV");
            if (ppEnv != null && !ppEnv.isBlank()) passphrase = env.get(ppEnv);
        } else {
            String pwEnv = env.getOrDefault("LB_SF_PASSWORD_ENV", "SNOWFLAKE_PASSWORD");
            password = env.get(pwEnv);
            if (password == null || password.isEmpty()) throw new IllegalArgumentException("password env var " + pwEnv + " is not set");
        }
        String account = req(env, "LB_SF_ACCOUNT");
        if (!account.matches("^[A-Za-z0-9_]+-[A-Za-z0-9_]+$")) {
            throw new IllegalArgumentException("LB_SF_ACCOUNT must be orgname-accountname");
        }
        return new SnowflakeConfig(
                account, req(env, "LB_SF_USER"), auth, keyPath, passphrase, password,
                req(env, "LB_SF_ROLE"), req(env, "LB_SF_WAREHOUSE"), req(env, "LB_SF_DATABASE"), req(env, "LB_SF_SCHEMA"),
                blankToNull(env.get("LB_SF_NAMED_STAGE")),
                IdentifierCase.valueOf(env.getOrDefault("LB_SF_IDENTIFIER_CASE", "preserve").toUpperCase()),
                TimestampType.valueOf(env.getOrDefault("LB_SF_TIMESTAMP_TYPE", "TIMESTAMP_NTZ").toUpperCase()),
                env.getOrDefault("LB_SF_QUERY_TAG", "logbridge"));
    }

    public String jdbcUrl() {
        return "jdbc:snowflake://" + account + ".snowflakecomputing.com/";
    }

    /** JDBC properties. Values here may be secret: never log the returned object. */
    public Properties jdbcProperties() {
        Properties p = new Properties();
        p.put("user", user);
        p.put("role", role);
        p.put("warehouse", warehouse);
        p.put("db", database);
        p.put("schema", schema);
        p.put("application", "logbridge");
        p.put("query_tag", queryTag);
        p.put("JDBC_QUERY_RESULT_FORMAT", "JSON");
        if (authMethod == AuthMethod.KEY_PAIR) {
            p.put("authenticator", "SNOWFLAKE_JWT");
            p.put("private_key_file", privateKeyPath);
            if (privateKeyPassphrase != null) p.put("private_key_pwd", privateKeyPassphrase);
        } else {
            p.put("password", password);
        }
        return p;
    }

    private static String req(Map<String, String> env, String k) {
        String v = env.get(k);
        if (v == null || v.isBlank()) throw new IllegalArgumentException(k + " is required");
        return v.trim();
    }

    private static String blankToNull(String s) {
        return s == null || s.isBlank() ? null : s.trim();
    }

    @Override
    public String toString() {
        return "SnowflakeDestination[account=" + account + " user=" + user + " auth=" + authMethod + " role=" + role
                + " warehouse=" + warehouse + " db=" + database + " schema=" + schema + "]";
    }
}
