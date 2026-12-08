package com.logbridge.agent.runtime;

import java.sql.SQLException;
import java.util.regex.Pattern;

/**
 * Errors leave the agent with values masked (MCP safety rule #2: no row data). Database messages often quote row
 * values ("Key (id)=(42) already exists", "Failing row contains (...)", "invalid input syntax for type integer: \"x\"");
 * those parts become ***. Identifiers (table and column names) are kept so the error is still actionable.
 */
public final class ErrorMasker {
    private static final Pattern KEY_VALUE = Pattern.compile("\\(([^()]*)\\)=\\((?:[^()]|\\([^()]*\\))*\\)");
    private static final Pattern FAILING_ROW = Pattern.compile("(?i)(failing row contains )\\(.*\\)(\\.|$)", Pattern.MULTILINE);
    private static final Pattern SINGLE_QUOTED = Pattern.compile("'(?:[^']|'')*'");
    private static final Pattern DOUBLE_QUOTED_VALUE = Pattern.compile("(?i)(value|input|syntax for type \\w+|for column \\S+ is)(:?\\s*)\"[^\"]*\"");
    private static final int MAX = 4000;

    private ErrorMasker() {}

    public static String mask(String message) {
        if (message == null) return "";
        String m = KEY_VALUE.matcher(message).replaceAll("($1)=(***)");
        m = FAILING_ROW.matcher(m).replaceAll("$1(***)$2");
        m = SINGLE_QUOTED.matcher(m).replaceAll("'***'");
        m = DOUBLE_QUOTED_VALUE.matcher(m).replaceAll("$1$2\"***\"");
        return m.length() > MAX ? m.substring(0, MAX - 3) + "..." : m;
    }

    /** Masked one-line description of a throwable and its causes. */
    public static String describe(Throwable t) {
        StringBuilder sb = new StringBuilder();
        Throwable cur = t;
        int depth = 0;
        while (cur != null && depth++ < 5) {
            if (!sb.isEmpty()) sb.append(" <- ");
            sb.append(cur.getClass().getSimpleName());
            if (cur.getMessage() != null) sb.append(": ").append(cur.getMessage());
            if (cur.getCause() == cur) break;
            cur = cur.getCause();
        }
        return mask(sb.toString());
    }

    /** ApplyError.kind from the deepest SQLException (SQLSTATE class), else from the exception type. */
    public static String kind(Throwable t) {
        SQLException sql = null;
        for (Throwable c = t; c != null; c = c.getCause() == c ? null : c.getCause()) {
            if (c instanceof SQLException s) sql = s;
            if (c instanceof java.net.ConnectException || c instanceof java.net.UnknownHostException) return "connection";
        }
        if (sql == null || sql.getSQLState() == null) return "unknown";
        String state = sql.getSQLState();
        if (state.startsWith("08") || state.startsWith("57P")) return "connection";
        if (state.equals("42501") || state.startsWith("28")) return "permission";
        if (state.startsWith("23")) return "constraint";
        if (state.startsWith("22")) return "type_mismatch";
        if (state.startsWith("42") || state.startsWith("3F")) return "ddl";
        return "unknown";
    }
}
