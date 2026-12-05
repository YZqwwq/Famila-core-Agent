#!/bin/sh
# Run on the Ubuntu executor with a verified public client CA certificate.
set -eu
umask 077
dir=/etc/famila-codex-https
src=$(dirname "$(readlink -f "$0")")
ca=${1:?provide the path to client-ca.crt}
ip=${2:-43.165.187.223}
[ "$(id -u)" = 0 ]
python3 -c 'import ipaddress,sys; ipaddress.IPv4Address(sys.argv[1])' "$ip"
openssl x509 -in "$ca" -noout -checkend 0
curl -fsS --unix-socket /run/famila-codex-test/control.sock http://localhost/health >/dev/null
install -d -m 0750 -o root -g ubuntu "$dir"
if [ -e "$dir/client-ca.crt" ] && ! cmp -s "$ca" "$dir/client-ca.crt"; then
  echo "Existing client CA differs; review certificate rotation before replacing it." >&2
  exit 1
fi
if [ ! -e "$dir/server.key" ] && [ ! -e "$dir/server.crt" ]; then
  openssl req -x509 -newkey rsa:3072 -nodes -days 365 -subj "/CN=$ip" \
    -addext "subjectAltName=IP:$ip" -addext 'extendedKeyUsage=serverAuth' \
    -keyout "$dir/server.key" -out "$dir/server.crt"
fi
openssl x509 -in "$dir/server.crt" -noout -checkip "$ip" | grep -q 'does match'
chown root:ubuntu "$dir/server.key"
chmod 0640 "$dir/server.key"
chmod 0644 "$dir/server.crt"
install -m 0644 "$ca" "$dir/client-ca.crt"
install -m 0644 "$src/https-gateway.py" "$dir/https-gateway.py"
install -m 0644 "$src/famila-codex-https.service" /etc/systemd/system/
systemctl daemon-reload
systemctl enable famila-codex-https.service
systemctl restart famila-codex-https.service
systemctl is-active famila-codex-https.service
