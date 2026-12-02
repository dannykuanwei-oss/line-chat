#!/usr/bin/env bash
# 《防詐守門員》建置：
# 1. 把共用的 risk.js 複製到網站
# 2. 產生「正式版」擴充功能 zip（移除 localhost 測試來源），放到網站給人下載 / 上傳商店
set -euo pipefail
cd "$(dirname "$0")"

mkdir -p website/js
cp extension/risk.js website/js/risk.js
cp extension/icons/icon128.png website/icon128.png

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
cp -r extension "$TMP/pkg"
node -e '
  const fs = require("fs"), f = process.argv[1];
  const m = JSON.parse(fs.readFileSync(f, "utf8"));
  const prod = (list) => list.filter((p) => !/^http:\/\/(localhost|127\.0\.0\.1)\//.test(p));
  m.externally_connectable.matches = prod(m.externally_connectable.matches);
  m.host_permissions = prod(m.host_permissions);
  m.content_scripts.forEach((cs) => { cs.matches = prod(cs.matches); });
  fs.writeFileSync(f, JSON.stringify(m, null, 2) + "\n");
' "$TMP/pkg/manifest.json"

rm -f website/password-gatekeeper-extension.zip
(cd "$TMP/pkg" && zip -qr -X "$OLDPWD/website/password-gatekeeper-extension.zip" . -x '.*')
base64 -w0 website/password-gatekeeper-extension.zip > website/password-gatekeeper-extension.zip.txt
echo "完成：website/js/risk.js、website/password-gatekeeper-extension.zip"
