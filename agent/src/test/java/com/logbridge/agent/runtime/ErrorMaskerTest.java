package com.logbridge.agent.runtime;

import static org.junit.jupiter.api.Assertions.*;

import java.sql.SQLException;
import org.junit.jupiter.api.Test;

class ErrorMaskerTest {

    @Test
    void masksKeyValuesButKeepsColumnNames() {
        String m = ErrorMasker.mask("ERROR: duplicate key value violates unique constraint \"customers_email_key\"\n  Detail: Key (email)=(alice@example.com) already exists.");
        assertTrue(m.contains("Key (email)=(***)"), m);
        assertFalse(m.contains("alice"), m);
    }

    @Test
    void masksFailingRowAndQuotedLiterals() {
        String m = ErrorMasker.mask("null value in column \"name\" violates not-null constraint. Detail: Failing row contains (42, null, secret (x)).");
        assertFalse(m.contains("secret"), m);
        assertFalse(m.contains("42"), m);
        String q = ErrorMasker.mask("invalid input syntax for type integer: \"abc123\" at 'some value'");
        assertFalse(q.contains("abc123"), q);
        assertFalse(q.contains("some value"), q);
    }

    @Test
    void classifiesBySqlState() {
        assertEquals("connection", ErrorMasker.kind(new RuntimeException(new SQLException("x", "08006"))));
        assertEquals("permission", ErrorMasker.kind(new SQLException("x", "42501")));
        assertEquals("constraint", ErrorMasker.kind(new SQLException("x", "23505")));
        assertEquals("type_mismatch", ErrorMasker.kind(new SQLException("x", "22P02")));
        assertEquals("ddl", ErrorMasker.kind(new SQLException("x", "42P01")));
        assertEquals("ddl", ErrorMasker.kind(new SQLException("x", "3F000")));
        assertEquals("unknown", ErrorMasker.kind(new IllegalStateException("x")));
    }

    @Test
    void truncatesLongMessages() {
        assertEquals(4000, ErrorMasker.mask("x".repeat(10_000)).length());
    }
}
