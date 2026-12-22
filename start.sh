#!/usr/bin/env bash
# Starts the Sloprock server. Installs Node.js first if it is missing (asks for your password).
#   ./start.sh              then open the address it prints
#   PORT=9000 ./start.sh    use another port
#   PUBLIC=1 ./start.sh     on the internet: nobody may write config.js or read the developer notes
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"

need=18
major() { node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0; }

if [ "$(major)" -lt "$need" ]; then
  if ! command -v apt-get >/dev/null; then
    echo "Sloprock needs Node.js $need or newer. Please install it: https://nodejs.org" >&2
    exit 1
  fi
  echo "Installing Node.js ..."
  if [ "$(id -u)" -eq 0 ]; then sudo=(); else sudo=(sudo); fi
  "${sudo[@]}" apt-get update
  "${sudo[@]}" apt-get install -y --no-install-recommends nodejs
  hash -r
  if [ "$(major)" -lt "$need" ]; then
    echo "The Node.js of this system is too old, Sloprock needs $need or newer: https://nodejs.org" >&2
    exit 1
  fi
fi

if grep -qs '^ENABLED=yes' /etc/ufw/ufw.conf; then
  echo "The firewall (ufw) is on. If others cannot connect: sudo ufw allow ${PORT:-8080}/tcp"
fi
exec node server/server.js
