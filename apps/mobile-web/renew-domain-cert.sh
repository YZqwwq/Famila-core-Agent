#!/bin/sh
# Certbot deploy hook for the Famila mobile HTTPS listener.
set -eu
host=famila.taliaterritory.com
[ "${RENEWED_LINEAGE:-}" = "/etc/letsencrypt/live/$host" ] || exit 0
dest=/etc/famila-mobile
install -o root -g famila-mobile -m 0640 "$RENEWED_LINEAGE/privkey.pem" "$dest/domain-key.next"
install -o root -g famila-mobile -m 0640 "$RENEWED_LINEAGE/fullchain.pem" "$dest/domain-chain.next"
mv "$dest/domain-key.next" "$dest/domain-key.pem"
mv "$dest/domain-chain.next" "$dest/domain-chain.pem"
systemctl kill --kill-who=main --signal=HUP famila-mobile.service
expected=$(openssl x509 -noout -fingerprint -sha256 -in "$dest/domain-chain.pem")
for attempt in 1 2 3 4 5; do
    served=$(openssl s_client -connect 127.0.0.1:443 -servername "$host" </dev/null 2>/dev/null | openssl x509 -noout -fingerprint -sha256) || served=''
    [ "$served" = "$expected" ] && exit 0
    sleep 1
done
exit 1
