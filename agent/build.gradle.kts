plugins {
    java
    application
}

group = "com.logbridge"
version = "0.1.0"

java {
    toolchain { languageVersion = JavaLanguageVersion.of(21) }
}

repositories { mavenCentral() }

val debezium = "3.7.1.Final"

dependencies {
    implementation("io.debezium:debezium-api:$debezium")
    implementation("io.debezium:debezium-embedded:$debezium")
    implementation("io.debezium:debezium-connector-postgres:$debezium")
    implementation("io.debezium:debezium-connector-mysql:$debezium")
    implementation("io.debezium:debezium-storage-file:$debezium")
    implementation("com.fasterxml.jackson.core:jackson-databind:2.23.0")
    implementation("org.postgresql:postgresql:42.7.15")
    implementation("net.snowflake:snowflake-jdbc:4.4.1")
    implementation("ch.qos.logback:logback-classic:1.5.18")

    testImplementation(platform("org.junit:junit-bom:5.13.4"))
    testImplementation("org.junit.jupiter:junit-jupiter")
    testRuntimeOnly("org.junit.platform:junit-platform-launcher")
    testImplementation("org.testcontainers:testcontainers:2.0.5")
    testImplementation("org.testcontainers:testcontainers-postgresql:2.0.5")
    testImplementation("org.testcontainers:testcontainers-mysql:2.0.5")
    testImplementation("org.testcontainers:testcontainers-junit-jupiter:2.0.5")
}

application {
    mainClass = "com.logbridge.agent.Main"
}

tasks.withType<Test>().configureEach {
    systemProperty("snapshots.update", System.getProperty("snapshots.update") ?: "false")
    testLogging { events("failed"); exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL }
}

tasks.test {
    useJUnitPlatform {
        // Integration tests need Docker; run them with `gradle integrationTest`.
        excludeTags("integration")
    }
}

tasks.register<Test>("integrationTest") {
    description = "Runs Testcontainers-based integration tests (requires Docker)."
    group = "verification"
    testClassesDirs = sourceSets["test"].output.classesDirs
    classpath = sourceSets["test"].runtimeClasspath
    useJUnitPlatform { includeTags("integration") }
}
