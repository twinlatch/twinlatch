#!/bin/sh
# Install or update Twinlatch on the shared VPS. Run as root from the unpacked bundle directory.
# Idempotent: re-running updates code and units, keeps /var/lib/twinlatch (database) and /etc/twinlatch (env).
set -eu
B=$(cd "$(dirname "$0")" && pwd)
id twinlatch >/dev/null 2>&1 || useradd --system --home-dir /var/lib/twinlatch --shell /sbin/nologin twinlatch
install -d -o twinlatch -g twinlatch -m 750 /var/lib/twinlatch /var/lib/twinlatch/backups
install -d -m 755 /etc/twinlatch /var/www/twinlatch-acme
# code: swap in the new tree, keep the previous one as .old
rm -rf /opt/twinlatch.new && mkdir -p /opt/twinlatch.new
cp -r "$B/app/." /opt/twinlatch.new/
# exact versions from the committed lockfiles; no package install scripts run as root
(cd /opt/twinlatch.new/sdk && npm ci --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error)
(cd /opt/twinlatch.new/engine && npm ci --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error)
rm -rf /opt/twinlatch.old
if [ -d /opt/twinlatch/engine ]; then mv /opt/twinlatch /opt/twinlatch.old; else rm -rf /opt/twinlatch; fi
mv /opt/twinlatch.new /opt/twinlatch
chown -R root:root /opt/twinlatch
# env: written once, never overwritten
[ -f /etc/twinlatch/engine.env ] || { install -m 640 -g twinlatch "$B/engine.env" /etc/twinlatch/engine.env; }
install -m 644 "$B/twinlatch-engine.service" "$B/twinlatch-backup.service" "$B/twinlatch-backup.timer" /etc/systemd/system/
# nginx: full config once the certificate exists, ACME-only before
if [ -f /etc/letsencrypt/live/twinlatch.cloud/fullchain.pem ]; then install -m 644 "$B/twinlatch.cloud.conf" /etc/nginx/conf.d/twinlatch.cloud.conf
else install -m 644 "$B/twinlatch.cloud.http.conf" /etc/nginx/conf.d/twinlatch.cloud.conf; fi
nginx -t && systemctl reload nginx
systemctl daemon-reload
systemctl enable --now twinlatch-backup.timer
systemctl enable twinlatch-engine.service
systemctl restart twinlatch-engine.service
sleep 4; systemctl --no-pager --lines=5 status twinlatch-engine.service | head -12
curl -s -m 5 http://127.0.0.1:8796/api/health; echo
