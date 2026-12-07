FROM gradle:9.9.3-jdk21-noble AS build
WORKDIR /src
COPY settings.gradle.kts build.gradle.kts ./
RUN gradle --no-daemon dependencies > /dev/null
COPY src src
RUN gradle --no-daemon test installDist

FROM eclipse-temurin:21-jre-noble
RUN useradd --system --uid 10001 logbridge && mkdir -p /data && chown logbridge /data
COPY --from=build /src/build/install/logbridge-agent /opt/logbridge-agent
USER logbridge
VOLUME /data
ENV LB_DATA_DIR=/data
ENTRYPOINT ["/opt/logbridge-agent/bin/logbridge-agent"]
