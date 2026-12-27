# Builds the Linux packages. The core is compiled against an old glibc (2.31)
# so that one package runs on old and new distributions alike.
FROM rust:1.96.0-bullseye AS rust
RUN apt-get update && apt-get install -y --no-install-recommends gcc-aarch64-linux-gnu libc6-dev-arm64-cross && rm -rf /var/lib/apt/lists/*
RUN rustup target add aarch64-unknown-linux-gnu
FROM node:22-bookworm AS packages
RUN apt-get update && apt-get install -y --no-install-recommends rpm libarchive-tools fakeroot && rm -rf /var/lib/apt/lists/*
RUN npm install --global pnpm@10.29.1
