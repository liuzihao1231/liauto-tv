FROM alpine:3.20
ENV HOME=/data
COPY --chmod=0555 ShortDramaCat /usr/local/bin/ShortDramaCat
RUN echo 'f642e9d1c5c487f8796b6508d8f340d7cca7d121cd5471ec22ba3221cbbdbc5d  /usr/local/bin/ShortDramaCat' | sha256sum -c - && mkdir /data && chown 65534:65534 /data
USER 65534:65534
WORKDIR /data
ENTRYPOINT ["ShortDramaCat","run","--foreground","--port","9587","--bind","0.0.0.0"]
