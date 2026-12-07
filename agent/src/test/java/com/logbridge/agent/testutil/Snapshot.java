package com.logbridge.agent.testutil;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

/**
 * Minimal snapshot assertion. Expected output lives in src/test/resources/snapshots/<name>. A missing snapshot is
 * recorded on first run; re-record on purpose with {@code gradle test -Dsnapshots.update=true} and review the diff.
 */
public final class Snapshot {
    private static final Path DIR = Path.of("src", "test", "resources", "snapshots");

    private Snapshot() {}

    public static void assertMatches(String name, String actual) {
        Path file = DIR.resolve(name);
        try {
            String normalized = actual.strip() + "\n";
            if (!Files.exists(file) || Boolean.getBoolean("snapshots.update")) {
                Files.createDirectories(file.getParent());
                Files.writeString(file, normalized, StandardCharsets.UTF_8);
                return;
            }
            assertEquals(Files.readString(file, StandardCharsets.UTF_8).replace("\r\n", "\n"), normalized, "snapshot " + name);
        } catch (IOException e) {
            throw new RuntimeException(e);
        }
    }
}
