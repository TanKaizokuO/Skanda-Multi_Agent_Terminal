#!/usr/bin/env bash
# Builds the .dmg for the processor of this Mac into dist/. Needs Rust, Node 22,
# pnpm 10 and Apple's command line tools (xcode-select --install).
set -euo pipefail
cd "$(dirname "$0")/.."
[ "$(uname -s)" = Darwin ] || { echo "mac.sh needs a Mac" >&2; exit 2; }
case $(uname -m) in
  arm64) arch=arm64 target=aarch64-apple-darwin ;;
  x86_64) arch=x64 target=x86_64-apple-darwin ;;
  *) echo "unknown processor: $(uname -m)" >&2; exit 2 ;;
esac

echo "Building the core"
(cd core && cargo build --release --locked --target "$target")

echo "Building the package"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
# A copy, so that the working folder stays as it is.
tar -C window --exclude=./node_modules --exclude=./out --exclude=./release -cf - . | tar -C "$work" -xf -
install -m 755 "core/target/$target/release/core" "$work/core-$arch"
cp LICENSE.md THIRD-PARTY-NOTICES.txt "$work/"
mkdir -p dist
dist=$PWD/dist
cd "$work"
pnpm install --frozen-lockfile
pnpm run build
# Mac apps carry their name with a capital letter; on Linux it is also a command.
# The builder signs nothing in pull requests, to protect certificates. There is none here.
CSC_FOR_PULL_REQUEST=true pnpm exec electron-builder --mac "--$arch" --publish never --config electron-builder.yml --config.productName=Skanda
codesign --verify --deep --strict release/mac*/Skanda.app
cp release/*.dmg "$dist/"
cd "$dist"
shasum -a 256 skanda-"$(node -p "require('$work/package.json').version")"-* > SHA256SUMS.txt
ls -lh
