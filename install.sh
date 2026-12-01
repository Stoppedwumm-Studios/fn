#!/usr/bin/env bash
set -Eeuo pipefail

if (( EUID != 0 )); then
  echo "Run this installer with sudo: sudo ./install.sh" >&2
  exit 1
fi

if [[ ! -d /run/systemd/system ]] || ! command -v systemctl >/dev/null; then
  echo "This installer needs an Ubuntu host running systemd." >&2
  exit 1
fi

source_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
app_dir=/opt/dead-frequency
config=/etc/dead-frequency.env
service=dead-frequency.service

for file in server.js public/index.html public/style.css public/client.js "$service"; do
  if [[ ! -f "$source_dir/$file" ]]; then
    echo "Missing $file. Run install.sh from a complete checkout." >&2
    exit 1
  fi
done

if [[ ! -x /usr/bin/node ]]; then
  apt-get update
  apt-get install -y nodejs
fi
if ! /usr/bin/node -e 'process.exit(Number(process.versions.node.split(".")[0]) < 18 ? 1 : 0)'; then
  echo "The service requires Node.js 18 or newer at /usr/bin/node. Use Ubuntu 24.04 or newer or install a compatible Node.js package." >&2
  exit 1
fi

install -d -m 0755 "$app_dir"
exec 9>"$app_dir/install.lock"
flock 9
release=$(mktemp -d "$app_dir/release.XXXXXXXX")
trap 'rm -f -- "$app_dir/.current.new"' EXIT
chmod 0755 "$release"
install -D -m 0644 "$source_dir/server.js" "$release/server.js"
for file in index.html style.css client.js; do
  install -D -m 0644 "$source_dir/public/$file" "$release/public/$file"
done
/usr/bin/node --check "$release/server.js"
if [[ ! -e "$config" ]]; then
  install -m 0644 /dev/null "$config"
  cat > "$config" <<'CONFIG'
HOST=0.0.0.0
PORT=8080
CONFIG
fi

previous=$(readlink "$app_dir/current" || true)
activate() {
  ln -sfn -- "$1" "$app_dir/.current.new"
  mv -Tf -- "$app_dir/.current.new" "$app_dir/current"
}
activate "$release"
install -m 0644 "$source_dir/$service" "/etc/systemd/system/$service"
systemctl daemon-reload

if ! systemctl restart "$service" || ! systemctl is-active --quiet "$service"; then
  if [[ -n "$previous" ]]; then
    activate "$previous"
    systemctl restart "$service" || true
  else
    systemctl stop "$service" || true
    rm -f -- "$app_dir/current"
  fi
  rm -rf -- "$release"
  echo "Service failed to start. Inspect journalctl -u $service." >&2
  exit 1
fi

systemctl enable "$service"
if [[ "$previous" == "$app_dir"/release.* && -d "$previous" ]]; then
  rm -rf -- "$previous"
fi
systemctl --no-pager status "$service"
