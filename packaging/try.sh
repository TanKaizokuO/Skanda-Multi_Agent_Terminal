#!/usr/bin/env bash
# Installs the packages of a folder in a clean container with install.sh, opens the app
# on a virtual screen, runs a command in it, closes it, opens it again and checks that the
# chat went on. Saves a picture.
# Usage: try.sh <image> <folder with packages> <picture folder> [package|home|appimage]
#   package   what install.sh picks for the system (the usual)
#   home      install.sh into the home folder, without root rights
#   appimage  the AppImage itself, with no installer
set -euo pipefail
image=$1 files=$(realpath "$2") shots=$(realpath "$3") way=${4:-package}
here=$(cd "$(dirname "$0")/.." && pwd)
[ -f "$files/SHA256SUMS.txt" ] || { echo "no SHA256SUMS.txt in $files" >&2; exit 2; }
# An AppImage mounts itself, which containers forbid unless told otherwise.
extra=()
[ "$way" != appimage ] || extra=(--device /dev/fuse --cap-add SYS_ADMIN --security-opt apparmor=unconfined)

# seccomp is off only so that Chromium can make its own sandbox inside the container.
docker run --rm --security-opt seccomp=unconfined --shm-size 512m "${extra[@]}" \
  --volume "$files:/pkg:ro" --volume "$here/install.sh:/install.sh:ro" --volume "$shots:/shots" \
  --env WAY="$way" --env NAME="${image//[:\/]/-}-$way" --env OWNER="$(id -u):$(id -g)" \
  "$image" bash -euc '
    tools() {
      if command -v apt-get; then
        apt-get update -q; apt-get install -yq xvfb xdotool imagemagick procps
        [ "$WAY" = package ] || apt-get install -yq fuse3 libgtk-3-0 libnss3 libasound2 libgbm1 || apt-get install -yq fuse3 libgtk-3-0t64 libnss3 libasound2t64 libgbm1
      elif command -v dnf; then
        dnf install -yq epel-release || true
        dnf install -yq xorg-x11-server-Xvfb xdotool ImageMagick procps-ng util-linux
        [ "$WAY" = package ] || dnf install -yq fuse3 gtk3 nss alsa-lib mesa-libgbm
      elif command -v zypper; then
        # Unlike every desktop, this image has no font at all, and then no text is drawn.
        zypper -n install xorg-x11-server-Xvfb xdotool ImageMagick procps util-linux shadow gawk dejavu-fonts
        [ "$WAY" = package ] || zypper -n install fuse3 libgtk-3-0 mozilla-nss libasound2 libgbm1
      else
        pacman -Syu --noconfirm --needed xorg-server-xvfb xdotool imagemagick procps-ng
        [ "$WAY" = package ] || pacman -S --noconfirm --needed fuse3 gtk3 nss alsa-lib mesa
      fi
    }
    tools >/tmp/tools.log 2>&1 || { tail -20 /tmp/tools.log; exit 1; }
    useradd -m tester
    export SKANDA_FILES=/pkg
    case $WAY in
      package) sh /install.sh >/tmp/install.log 2>&1 || { tail -20 /tmp/install.log; exit 1; }
        tail -3 /tmp/install.log
        grep -E "^(Name|Exec|Icon)=" /usr/share/applications/skanda.desktop
        echo skanda > /tmp/start ;;
      home) su tester -c "SKANDA_HOME_ONLY=1 sh /install.sh"
        grep -E "^(Name|Exec|Icon)=" /home/tester/.local/share/applications/skanda.desktop
        echo /home/tester/.local/bin/skanda > /tmp/start ;;
      # A download is not executable, so it is made so first, as the README says.
      appimage) install -m 755 "$(ls /pkg/*-"$(uname -m | sed s/aarch64/arm64/)".AppImage | tail -1)" /home/tester/skanda.AppImage
        echo /home/tester/skanda.AppImage > /tmp/start ;;
    esac
    cat > /tmp/drive.sh <<"EOF"
export DISPLAY=:7 HOME=/home/tester SHELL=/bin/bash XDG_RUNTIME_DIR=/tmp/run
mkdir -m 700 $XDG_RUNTIME_DIR; cd
Xvfb :7 -screen 0 1440x900x24 >/dev/null 2>&1 &
sleep 2
open() {
  $(cat /tmp/start) >>/tmp/app.log 2>&1 &
  win=$(timeout 30 xdotool search --sync --onlyvisible --name "Skanda" | head -1)
  xdotool windowmove $win 0 0 windowsize $win 1440 900; sleep 2
}
run() { xdotool type --delay 20 "$1"; xdotool key Return; sleep 2; }
open
xdotool mousemove 720 604 click 1; sleep 1
xdotool key Return; sleep 2
run "head -2 /etc/os-release; echo works > ~/proof; env > ~/env; kept=yes"
import -window root /tmp/shot.png
echo "command run in the app: $(cat ~/proof 2>/dev/null || echo NO)"
echo "core: $(pgrep -a core || echo NOT RUNNING)"
echo "variables of the package seen by the shell: $(grep -E "^(LD_LIBRARY_PATH|APPDIR|APPIMAGE|GSETTINGS_SCHEMA_DIR)=" ~/env | tr "\n" " ")"
before=$(pgrep -x core)
pkill -TERM -o -x skanda; sleep 4
echo "windows left after closing: $(pgrep -c -x skanda)"
open
xdotool mousemove 900 500 click 1; sleep 1
run "echo \$kept > ~/again"
echo "same shell after opening again: $(cat ~/again 2>/dev/null || echo NO), same core: $([ "$before" = "$(pgrep -x core)" ] && echo yes || echo NO)"
grep -iE "sandbox|error while loading|fatal" /tmp/app.log | head -5 || true
EOF
    chmod 755 /tmp/drive.sh
    su tester -s /bin/bash -c "bash /tmp/drive.sh"
    install -o ${OWNER%:*} -g ${OWNER#*:} /tmp/shot.png "/shots/$NAME.png"
    [ "$(cat /home/tester/proof 2>/dev/null)" = works ]
    [ "$(cat /home/tester/again 2>/dev/null)" = yes ]
    ! grep -qE "^(LD_LIBRARY_PATH|APPDIR|APPIMAGE)=" /home/tester/env'
