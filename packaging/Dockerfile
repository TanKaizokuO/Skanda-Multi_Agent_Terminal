# Builds the Linux packages. The core is compiled against an old glibc (2.31)
# so that one package runs on old and new distributions alike.
FROM rust:1.96.0-bullseye AS rust
FROM node:22-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends rpm libarchive-tools fakeroot && rm -rf /var/lib/apt/lists/*
RUN npm install --global pnpm@10.29.1
