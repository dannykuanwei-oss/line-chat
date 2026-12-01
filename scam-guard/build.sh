#!/usr/bin/env bash
# 把擴充功能打包成 zip，放到網站資料夾給人下載（也可以拿這個 zip 上傳到 Chrome 線上應用程式商店）。
set -euo pipefail
cd "$(dirname "$0")"
rm -f website/scam-guard.zip
(cd extension && zip -qr ../website/scam-guard.zip . -x '.*')
cp extension/icons/icon128.png website/icon128.png
echo "完成：website/scam-guard.zip"
