#!/usr/bin/env bash
# Builds the .deb, .rpm, Arch package and AppImage into dist/, for Intel and AMD
# (x64) and for ARM (arm64). Needs only Docker, on an Intel or AMD computer.
# Usage: linux.sh [x64|arm64 ...]    (both when none is named)
set -euo pipefail
cd "$(dirname "$0")/.."
[ $# -gt 0 ] || set -- x64 arm64
targets=() flags=()
for arch in "$@"; do
  case $arch in
    x64) targets+=(x86_64-unknown-linux-gnu) ;;
    arm64) targets+=(aarch64-unknown-linux-gnu) ;;
    *) echo "unknown processor: $arch (x64 or arm64)" >&2; exit 2 ;;
  esac
  flags+=("--$arch")
done
cache="${XDG_CACHE_HOME:-$HOME/.cache}/skanda-packaging"
mkdir -p "$cache"/{cargo,target,home,src} dist
me="$(id -u):$(id -g)"

docker build --quiet --target rust --tag skanda-packaging-rust packaging
docker build --quiet --target packages --tag skanda-packaging packaging

echo "Building the core"
docker run --rm --user "$me" --volume "$PWD/core:/core:ro" \
  --volume "$cache/cargo:/cargo" --volume "$cache/target:/target" \
  --env CARGO_HOME=/cargo --env CARGO_TARGET_DIR=/target --workdir /core \
  --env CARGO_TARGET_AARCH64_UNKNOWN_LINUX_GNU_LINKER=aarch64-linux-gnu-gcc \
  --env CC_aarch64_unknown_linux_gnu=aarch64-linux-gnu-gcc \
  skanda-packaging-rust cargo build --release --locked "${targets[@]/#/--target=}"

echo "Building the packages"
docker run --rm --user "$me" --volume "$PWD:/repo:ro" --volume "$PWD/dist:/dist" \
  --volume "$cache/target:/target:ro" \
  --volume "$cache/src:/src" --volume "$cache/home:/home/build" --env HOME=/home/build \
  --env XZ_DEFAULTS=--threads=6 --env CI=true --workdir /src skanda-packaging bash -euc '
    # A copy, so that the node_modules of the working folder stay as they are.
    find . -mindepth 1 -maxdepth 1 ! -name node_modules -exec rm -rf {} +
    tar -C /repo/window --exclude=./node_modules --exclude=./out --exclude=./release -c . | tar -x
    for flag; do
      case $flag in --x64) from=x86_64 ;; *) from=aarch64 ;; esac
      install -m 755 "/target/$from-unknown-linux-gnu/release/core" "core-${flag#--}"
    done
    cp /repo/LICENSE.md /repo/THIRD-PARTY-NOTICES.txt .
    pnpm install --frozen-lockfile
    pnpm run build
    pnpm exec electron-builder --linux "$@" --publish never --config electron-builder.yml
    cp --remove-destination release/*.deb release/*.rpm release/*.pacman release/*.AppImage /dist/' build "${flags[@]}"
version=$(sed -n 's/.*"version": "\(.*\)".*/\1/p' window/package.json)
(cd dist && sha256sum "skanda-$version-"* > SHA256SUMS.txt)
ls -lh dist
