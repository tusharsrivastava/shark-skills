# The product bench image: the eval image (evals/docker/Dockerfile) plus the toolchains of the bench repositories.
# Go and Rust come from the official images, pinned by digest; pnpm comes through corepack, pinned by version.
# Needs (2026-12-04): gin-gonic/gin go 1.26, sharkdp/fd rust 1.90 and edition 2024, pmndrs/jotai pnpm 11.3.0 and
# node 22.12 or later, pallets/click python 3.11 or later (the base image has 3.11).
ARG GO_IMAGE=golang:1.26-bookworm@sha256:ea47ee45f1284d60f9cc09cb2c3bb4f508c256b640bd8bb30342ff13d1adcb52
ARG RUST_IMAGE=rust:1-slim-bookworm@sha256:e7e97f5b70b6b2ddad4aa07a235d2cf56863618ea254483aebf9e93fbac6f3bc
ARG BASE_IMAGE=shark-evals
FROM ${GO_IMAGE} AS go
FROM ${RUST_IMAGE} AS rust
FROM ${BASE_IMAGE}

ARG PNPM_VERSION=11.3.0
USER root
COPY --from=go /usr/local/go /usr/local/go
COPY --from=rust /usr/local/cargo /usr/local/cargo
COPY --from=rust /usr/local/rustup /usr/local/rustup
ENV RUSTUP_HOME=/usr/local/rustup \
    CARGO_HOME=/usr/local/cargo \
    GOPATH=/home/node/go \
    PATH=/usr/local/go/bin:/usr/local/cargo/bin:$PATH
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3-venv less \
 && rm -rf /var/lib/apt/lists/* \
 && chown -R node:node /usr/local/cargo \
 && corepack enable
# Each pnpm call copies the package files into node_modules, so a copy of a prepared repository works offline. The
# setup installs with --ignore-scripts (third-party install scripts do not run), so pnpm must not check the install
# again before a run: that check sees the skipped builds and installs again, which fails offline.
ENV COREPACK_DEFAULT_TO_LATEST=0 \
    pnpm_config_package_import_method=copy \
    pnpm_config_verify_deps_before_run=false
USER node
RUN corepack prepare "pnpm@${PNPM_VERSION}" --activate \
 && rustup component add rustfmt clippy
RUN go version && rustc --version && cargo --version && pnpm --version && python3 --version
