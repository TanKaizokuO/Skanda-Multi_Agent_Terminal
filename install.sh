#!/bin/sh
# Installs Skanda on Linux or macOS, or updates it.
#   curl -fsSL https://raw.githubusercontent.com/TanKaizokuO/Skanda-Multi_Agent_Terminal/main/install.sh | sh
#
# It takes the package for this system from the latest release, checks it against the
# release's list of checksums, and installs it with the system's own package manager.
# Where there is none for it, the app goes into the home folder, without a password.
#
# SKANDA_VERSION=0.2.0   installs that version instead of the latest
# SKANDA_HOME_ONLY=1     Linux: always installs into the home folder
# SKANDA_FILES=<folder>  takes the files from a folder instead of the internet
set -eu

repo=https://github.com/TanKaizokuO/Skanda-Multi_Agent_Terminal

say() { printf '%s\n' "$*"; }
fail() { printf 'Skanda was not installed: %s\n' "$*" >&2; exit 1; }
has() { command -v "$1" >/dev/null 2>&1; }

as_root() {
  if [ "$(id -u)" = 0 ]; then "$@"
  elif has sudo; then say "Your password may be asked for, to run: $*"; sudo "$@"
  elif has doas; then doas "$@"
  else fail "this needs root rights, and neither sudo nor doas is here. Run it again with SKANDA_HOME_ONLY=1."
  fi
}

get() { # <file name> <where to>
  if [ -n "${SKANDA_FILES:-}" ]; then cp "$SKANDA_FILES/$1" "$2" 2>/dev/null
  elif has curl; then curl -fL --retry 2 --progress-bar -o "$2" "$repo/releases/download/v$version/$1"
  elif has wget; then wget -q -O "$2" "$repo/releases/download/v$version/$1"
  else fail "it needs curl or wget."
  fi
}

latest() {
  if [ -n "${SKANDA_FILES:-}" ]; then
    # The list names every package, each with the version in it.
    sed -n 's/.*skanda-\([0-9][0-9.]*\)-.*/\1/p' "$SKANDA_FILES/SHA256SUMS.txt" | sort -t. -k1,1n -k2,2n -k3,3n | tail -n 1
  elif has curl; then
    curl -fsSLI -o /dev/null -w '%{url_effective}' "$repo/releases/latest" | sed -n 's|.*/tag/v||p'
  else
    wget -S --spider "$repo/releases/latest" 2>&1 | sed -n 's|.*[Ll]ocation: .*/tag/v\([0-9.]*\).*|\1|p' | tail -n 1
  fi
}

checksum() {
  if has sha256sum; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d ' ' -f 1
}

fetch() { # <file name>: downloads it to $work and checks it
  say "Getting $1"
  get SHA256SUMS.txt "$work/sums" || fail "version $version was not found."
  want=$(awk -v name="$1" '$2 == name || $2 == "*" name { print $1 }' "$work/sums")
  [ -n "$want" ] || fail "version $version has no package for this system ($1)."
  get "$1" "$work/$1" || fail "$1 could not be downloaded."
  [ "$(checksum "$work/$1")" = "$want" ] || fail "$1 is damaged: its checksum is wrong."
  # apt and dnf read local packages as other users.
  chmod 755 "$work"
  chmod 644 "$work/$1"
}

# --- Linux -------------------------------------------------------------------

linux() {
  case $(uname -m) in
    x86_64 | amd64) deb=amd64 rpm=x86_64 pacman=x64 image=x86_64 ;;
    aarch64 | arm64) deb=arm64 rpm=aarch64 pacman=aarch64 image=arm64 ;;
    *) fail "there is no version for $(uname -m) processors, only for 64-bit Intel, AMD and ARM." ;;
  esac
  if [ "$(getconf LONG_BIT 2>/dev/null || echo 64)" = 32 ]; then
    fail "this is a 32-bit system. Skanda needs a 64-bit one."
  fi
  if [ -e /etc/NIXOS ]; then
    fail "NixOS runs no ready-made programs by itself. Use the AppImage with appimage-run: $repo/releases"
  fi
  if ! getconf GNU_LIBC_VERSION >/dev/null 2>&1; then
    fail "this system does not use glibc (Alpine and Void musl do not), and Electron needs it."
  fi
  libc=$(getconf GNU_LIBC_VERSION | sed 's/glibc //')
  if [ "$(printf '%s\n' 2.30 "$libc" | sort -t. -k1,1n -k2,2n | head -n 1)" != 2.30 ]; then
    fail "this system is too old: it has glibc $libc, and Skanda needs 2.30."
  fi

  # The folders of a system like Silverblue or SteamOS cannot be changed by a package.
  if [ -n "${SKANDA_HOME_ONLY:-}" ] || [ -e /run/ostree-booted ] || has steamos-readonly; then
    in_home
  elif has apt-get; then
    fetch "skanda-$version-$deb.deb"
    as_root apt-get update -q || true
    as_root apt-get install -y "$work/skanda-$version-$deb.deb"
    done_with "sudo apt remove skanda"
  elif has dnf; then
    fetch "skanda-$version-$rpm.rpm"
    as_root dnf install -y "$work/skanda-$version-$rpm.rpm"
    done_with "sudo dnf remove skanda"
  elif has zypper; then
    fetch "skanda-$version-$rpm.rpm"
    as_root zypper --non-interactive install --allow-unsigned-rpm "$work/skanda-$version-$rpm.rpm"
    done_with "sudo zypper remove skanda"
  elif has pacman; then
    fetch "skanda-$version-$pacman.pacman"
    as_root pacman -U --noconfirm "$work/skanda-$version-$pacman.pacman"
    done_with "sudo pacman -R skanda"
  else
    in_home
  fi
}

# The AppImage, unpacked: it then needs no FUSE, and starts faster.
in_home() {
  data=${XDG_DATA_HOME:-$HOME/.local/share}
  app=$data/skanda-app
  fetch "skanda-$version-$image.AppImage"
  chmod 755 "$work/skanda-$version-$image.AppImage"
  (cd "$work" && "./skanda-$version-$image.AppImage" --appimage-extract >/dev/null) || fail "the package could not be unpacked."
  unpacked=$work/squashfs-root
  [ -x "$unpacked/skanda" ] || fail "the package could not be unpacked."
  missing=$(ldd "$unpacked/skanda" 2>/dev/null | sed -n 's/^[[:space:]]*\(.*\) => not found$/\1/p' | tr '\n' ' ')

  mkdir -p "$data/applications" "$data/icons/hicolor/512x512/apps" "$HOME/.local/bin"
  rm -rf "$app.new"
  cp -R "$unpacked" "$app.new"
  chmod 755 "$app.new"
  cp "$unpacked/usr/share/icons/hicolor/512x512/apps/skanda.png" "$data/icons/hicolor/512x512/apps/skanda.png"
  cat > "$app.new/start" <<EOF
#!/bin/sh
# Chromium shields its pages with user namespaces. Where the system forbids them it
# would not start at all, so there it runs without that shield.
if ! unshare -Ur true 2>/dev/null; then set -- --no-sandbox "\$@"; fi
exec "$app/skanda" "\$@"
EOF
  chmod 755 "$app.new/start"
  # The running app keeps its open files, so it is not disturbed.
  rm -rf "$app.old"
  [ ! -e "$app" ] || mv "$app" "$app.old"
  mv "$app.new" "$app"
  rm -rf "$app.old"
  ln -sf "$app/start" "$HOME/.local/bin/skanda"
  cat > "$data/applications/skanda.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Skanda
GenericName=Terminal
Comment=A simple terminal for running and managing many coding agents
Exec="$app/start"
Icon=skanda
Terminal=false
Categories=Development;System;TerminalEmulator;
Keywords=terminal;shell;agent;claude;
StartupWMClass=skanda
EOF
  if [ -n "$missing" ]; then
    say "Skanda is in place, but it will not start before these libraries are installed:"
    say "  $missing"
    say "Install them with your system's package manager. They belong to GTK 3, NSS and ALSA."
  fi
  case :$PATH: in *":$HOME/.local/bin:"*) ;; *) say "To start it by typing skanda, add $HOME/.local/bin to your PATH." ;; esac
  done_with "rm -r '$app' '$data/applications/skanda.desktop' '$HOME/.local/bin/skanda'"
}

# --- macOS -------------------------------------------------------------------

mac() {
  # A shell that runs under Rosetta calls an Apple processor an Intel one.
  if [ "$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)" = 1 ]; then arch=arm64; else arch=x64; fi
  fetch "skanda-$version-$arch.dmg"
  folder=/Applications
  if [ ! -w "$folder" ]; then
    folder=$HOME/Applications
    mkdir -p "$folder"
  fi
  mkdir "$work/disk"
  hdiutil attach -quiet -nobrowse -readonly -mountpoint "$work/disk" "$work/skanda-$version-$arch.dmg" || fail "the package could not be opened."
  mounted=$work/disk
  minimum=$(defaults read "$work/disk/Skanda.app/Contents/Info" LSMinimumSystemVersion 2>/dev/null || echo 0)
  own=$(sw_vers -productVersion)
  if [ "$(printf '%s\n' "$minimum" "$own" | sort -t. -k1,1n -k2,2n | head -n 1)" != "$minimum" ]; then
    fail "it needs macOS $minimum, and this Mac has $own."
  fi
  # Copied next to its place first, so that a failure leaves the old app as it was.
  new=$folder/.skanda-new
  rm -rf "$new"
  mkdir "$new"
  ditto "$work/disk/Skanda.app" "$new/Skanda.app"
  codesign --verify --deep --strict "$new/Skanda.app" || { rm -rf "$new"; fail "the app is damaged: its signature is wrong."; }
  rm -rf "$folder/Skanda.app"
  mv "$new/Skanda.app" "$folder/Skanda.app"
  rmdir "$new"
  done_with "move $folder/Skanda.app to the Trash"
}

done_with() { # <how to remove it>
  say ""
  say "Skanda $version is installed. Open it from your list of apps."
  say "If it was open during an update, close and open it again."
  say "To remove it: $1"
}

# Everything is inside functions and starts here, so that half a download runs nothing.
main() {
  work=$(mktemp -d)
  mounted=
  trap '[ -z "$mounted" ] || hdiutil detach -quiet "$mounted" || true; rm -rf "$work"' EXIT
  trap 'exit 1' HUP INT TERM
  version=${SKANDA_VERSION:-$(latest)}
  [ -n "$version" ] || fail "the latest version could not be found. Is there an internet connection?"
  case $(uname -s) in
    Linux) linux ;;
    Darwin) mac ;;
    *) fail "there is no version for $(uname -s), only for Linux and macOS." ;;
  esac
}
main
