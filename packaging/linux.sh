#!/usr/bin/env bash
# Builds the .deb, .rpm, Arch package and AppImage into dist/. Needs only Docker.
set -euo pipefail
cd "$(dirname "$0")/.."
cache="${XDG_CACHE_HOME:-$HOME/.cache}/skanda-packaging"
mkdir -p "$cache"/{cargo,target,home,src} dist
me="$(id -u):$(id -g)"

docker build --quiet --tag skanda-packaging packaging

echo "Building the core"
docker run --rm --user "$me" --volume "$PWD/core:/core:ro" \
  --volume "$cache/cargo:/cargo" --volume "$cache/target:/target" \
  --env CARGO_HOME=/cargo --env CARGO_TARGET_DIR=/target --workdir /core \
  rust:1.96.0-bullseye cargo build --release --locked

echo "Building the packages"
docker run --rm --user "$me" --volume "$PWD:/repo:ro" --volume "$PWD/dist:/dist" \
  --volume "$cache/target/release/core:/core-bin:ro" \
  --volume "$cache/src:/src" --volume "$cache/home:/home/build" --env HOME=/home/build \
  --env XZ_DEFAULTS=--threads=6 --env CI=true --workdir /src skanda-packaging bash -euc '
    # A copy, so that the node_modules of the working folder stay as they are.
    find . -mindepth 1 -maxdepth 1 ! -name node_modules -exec rm -rf {} +
    tar -C /repo/window --exclude=./node_modules --exclude=./out -c . | tar -x
    install -m 755 /core-bin core
    cp /repo/LICENSE.md /repo/THIRD-PARTY-NOTICES.txt .
    pnpm install --frozen-lockfile
    pnpm run build
    pnpm exec electron-builder --linux --x64 --publish never --config electron-builder.yml
    cp --remove-destination release/*.deb release/*.rpm release/*.pacman release/*.AppImage /dist/'
ls -lh dist
