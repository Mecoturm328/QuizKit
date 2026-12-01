#!/usr/bin/env sh
set -eu
# 脚本放在 deploy/ 里，但 compose.yaml 和 .env 在项目根目录。
cd "$(dirname "$0")/.."
if ! command -v docker >/dev/null 2>&1; then
  echo '请先安装 Docker Engine 或 Docker Desktop，再运行本脚本。' >&2
  exit 1
fi
docker compose version >/dev/null
docker info >/dev/null
if [ ! -f .env ]; then
  if ! command -v openssl >/dev/null 2>&1; then
    echo '请复制 .env.example 为 .env，设置 POSTGRES_PASSWORD 后再次运行。' >&2
    exit 1
  fi
  umask 077
  db_password=$(openssl rand -hex 24)
  { echo 'APP_PORT=8088'; echo 'BIND_ADDRESS=0.0.0.0'; echo "POSTGRES_PASSWORD=$db_password"; echo 'COOKIE_SECURE=false'; } > .env
  echo '已生成独立数据库密码，保存于 .env。AI 配置请在网站内填写。'
fi
app_port=$(docker compose config --environment | awk -F= '$1 == "APP_PORT" { print $2; found=1; exit } END { if (!found) print "8088" }')
existing_port=$(docker compose port web 3001 2>/dev/null || true)
case "$existing_port" in
  *:"$app_port") ;;
  *)
    occupied=false
    if command -v lsof >/dev/null 2>&1; then
      if lsof -nP -iTCP:"$app_port" -sTCP:LISTEN >/dev/null 2>&1; then occupied=true; fi
    elif command -v ss >/dev/null 2>&1; then
      if ss -ltnH | awk -v port=":$app_port" '$4 ~ (port "$") { found=1 } END { exit !found }'; then occupied=true; fi
    fi
    if [ "$occupied" = true ]; then
      echo "端口 $app_port 已被其他服务占用。请修改 .env 中的 APP_PORT 后重试；不要关闭不相关的服务。" >&2
      exit 1
    fi
    ;;
esac
docker compose up -d --build
actual_address=$(docker compose port web 3001)
actual_port=${actual_address##*:}
site_domain=$(awk 'index($0, "SITE_DOMAIN=") == 1 { v = substr($0, 13) } END { print v }' .env | tr -d '\r"'"'")
if [ -n "$site_domain" ] && docker compose ps -q caddy 2>/dev/null | grep -q .; then
  echo "QuizKit 地址：https://${site_domain}（服务器本机可用 http://localhost:${actual_port} 检查；首次启动请等待数据库健康检查通过）。"
else
  echo "QuizKit 地址：http://localhost:${actual_port}（首次启动请等待数据库健康检查通过）。"
  echo '在公网服务器上可运行 sh deploy/enable-https.sh 一键启用 HTTPS（自动证书，可安装成应用）。'
fi
