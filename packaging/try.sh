#!/usr/bin/env bash
# Installs a package from dist/ in a clean container of its distribution, opens the
# app on a virtual screen, runs a command in it and saves a picture.
# Usage: try.sh <image> <package file> <picture folder>
set -euo pipefail
image=$1 package=$(realpath "$2") shots=$(realpath "$3")

case $package in
  *.deb) install='apt-get update -q && apt-get install -yq "/pkg/$P" xvfb xdotool imagemagick procps' ;;
  *.rpm) install='dnf install -yq "/pkg/$P" xorg-x11-server-Xvfb xdotool ImageMagick procps-ng' ;;
  *.pacman) install='pacman -Syu --noconfirm --needed xorg-server-xvfb xdotool imagemagick procps-ng && pacman -U --noconfirm "/pkg/$P"' ;;
  *) echo "unknown package type: $package" >&2; exit 2 ;;
esac

# seccomp is off only so that Chromium can make its own sandbox inside the container.
docker run --rm --security-opt seccomp=unconfined --shm-size 512m \
  --volume "$(dirname "$package"):/pkg:ro" --volume "$shots:/shots" \
  --env P="$(basename "$package")" --env NAME="${image//[:\/]/-}" --env OWNER="$(id -u):$(id -g)" \
  "$image" bash -euc "($install) >/tmp/install.log 2>&1 || { tail -20 /tmp/install.log; exit 1; }"'
    useradd -m tester
    desktop=/usr/share/applications/skanda.desktop
    grep -E "^(Name|Exec|Icon)=" $desktop
    ls /usr/share/icons/hicolor/*/apps/skanda.png | wc -l
    cat > /tmp/drive.sh <<"EOF"
export DISPLAY=:7 HOME=/home/tester SHELL=/bin/bash XDG_RUNTIME_DIR=/tmp/run
mkdir -m 700 $XDG_RUNTIME_DIR; cd
Xvfb :7 -screen 0 1440x900x24 >/dev/null 2>&1 &
sleep 2
skanda >/tmp/app.log 2>&1 &
win=$(timeout 30 xdotool search --sync --onlyvisible --name "Skanda" | head -1)
xdotool windowmove $win 0 0 windowsize $win 1440 900; sleep 2
xdotool mousemove 720 604 click 1; sleep 1
xdotool key Return; sleep 2
xdotool type --delay 20 "head -2 /etc/os-release; echo works > ~/proof"; xdotool key Return; sleep 2
import -window root /tmp/shot.png
echo "command run in the app: $(cat ~/proof 2>/dev/null || echo NO)"
echo "core: $(pgrep -a core || echo NOT RUNNING)"
grep -iE "sandbox|error while loading|fatal" /tmp/app.log | head -5 || true
EOF
    chmod 755 /tmp/drive.sh
    su tester -s /bin/bash -c "bash /tmp/drive.sh"
    install -o ${OWNER%:*} -g ${OWNER#*:} /tmp/shot.png "/shots/$NAME.png"
    [ "$(cat /home/tester/proof 2>/dev/null)" = works ]'
