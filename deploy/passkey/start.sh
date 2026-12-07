#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"
docker compose up -d --wait
if docker compose exec -T panel test -s /etc/x-ui/passkey-setup.url; then
    printf '%s\n' 'Одноразовая ссылка для настройки доступа владельца'
    docker compose exec -T panel cat /etc/x-ui/passkey-setup.url
fi
