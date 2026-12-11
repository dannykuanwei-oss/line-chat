#!/usr/bin/env bash
# 隨時網：在一台新的國外雲端主機（Ubuntu 22.04 / 24.04、Debian 12）上一鍵裝好連線節點
# 用法（用 root 執行）：
#   curl -fsSL https://raw.githubusercontent.com/dannykuanwei-oss/line-chat/main/net/agent/install.sh | bash
set -euo pipefail

WG_PORT="${WG_PORT:-51820}"
AGENT_PORT="${AGENT_PORT:-8443}"
SUBNET="10.8.0"
REPO_RAW="${REPO_RAW:-https://raw.githubusercontent.com/dannykuanwei-oss/line-chat/main/net/agent}"

[ "$(id -u)" = 0 ] || { echo "請用 root 執行（前面加 sudo）"; exit 1; }

echo "==> 安裝 WireGuard、Node.js"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y wireguard iptables curl ca-certificates
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 18 ]; then
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
  apt-get install -y nodejs
fi

echo "==> 開啟轉送"
echo 'net.ipv4.ip_forward=1' > /etc/sysctl.d/99-net-agent.conf
sysctl -p /etc/sysctl.d/99-net-agent.conf

echo "==> 設定 WireGuard"
OUT_IF="$(ip route show default | awk '{print $5; exit}')"
mkdir -p /etc/wireguard && chmod 700 /etc/wireguard
if [ ! -f /etc/wireguard/wg0.conf ]; then
  PRIV="$(wg genkey)"
  cat > /etc/wireguard/wg0.conf <<CONF
[Interface]
Address = ${SUBNET}.1/24
ListenPort = ${WG_PORT}
PrivateKey = ${PRIV}
PostUp = iptables -t nat -A POSTROUTING -s ${SUBNET}.0/24 -o ${OUT_IF} -j MASQUERADE; iptables -I FORWARD 1 -i wg0 -j ACCEPT; iptables -I FORWARD 1 -o wg0 -m state --state RELATED,ESTABLISHED -j ACCEPT
PostDown = iptables -t nat -D POSTROUTING -s ${SUBNET}.0/24 -o ${OUT_IF} -j MASQUERADE; iptables -D FORWARD -i wg0 -j ACCEPT; iptables -D FORWARD -o wg0 -m state --state RELATED,ESTABLISHED -j ACCEPT
CONF
  chmod 600 /etc/wireguard/wg0.conf
fi
systemctl enable --now wg-quick@wg0

echo "==> 安裝節點小幫手"
mkdir -p /opt/net-agent /var/lib/net-agent
curl -fsSL "${REPO_RAW}/agent.js" -o /opt/net-agent/agent.js
if [ ! -f /opt/net-agent/secret ]; then
  head -c 24 /dev/urandom | base64 | tr -d '/+=' > /opt/net-agent/secret
  chmod 600 /opt/net-agent/secret
fi
SECRET="$(cat /opt/net-agent/secret)"
cat > /etc/systemd/system/net-agent.service <<UNIT
[Unit]
Description=Net node agent
After=network-online.target wg-quick@wg0.service
Wants=wg-quick@wg0.service

[Service]
Environment=PORT=${AGENT_PORT}
Environment=AGENT_SECRET=${SECRET}
Environment=WG_SUBNET=${SUBNET}
ExecStart=$(command -v node) /opt/net-agent/agent.js
Restart=always

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --now net-agent
systemctl restart net-agent

echo "==> 打開主機防火牆（Oracle 等雲端的 Ubuntu 預設會擋）"
if command -v ufw >/dev/null && ufw status | grep -q active; then
  ufw allow "${WG_PORT}/udp"
  ufw allow "${AGENT_PORT}/tcp"
  ufw route allow in on wg0
fi
iptables -C INPUT -p udp --dport "${WG_PORT}" -j ACCEPT 2>/dev/null || iptables -I INPUT 1 -p udp --dport "${WG_PORT}" -j ACCEPT
iptables -C INPUT -p tcp --dport "${AGENT_PORT}" -j ACCEPT 2>/dev/null || iptables -I INPUT 1 -p tcp --dport "${AGENT_PORT}" -j ACCEPT
if command -v netfilter-persistent >/dev/null; then netfilter-persistent save; fi

IP="$(curl -fsS -4 https://api.ipify.org || hostname -I | awk '{print $1}')"
cat <<DONE

============================================
 ✅ 節點裝好了！到平台的「管理 → 新增地區」填：
   連線位址：${IP}:${WG_PORT}
   小幫手網址：http://${IP}:${AGENT_PORT}
   小幫手密碼：${SECRET}
 （雲端主機的防火牆要開 UDP ${WG_PORT} 和 TCP ${AGENT_PORT}）
============================================
DONE
