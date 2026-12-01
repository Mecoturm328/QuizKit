#!/usr/bin/env sh
# 给已部署的 QuizKit 启用 HTTPS：在 web 前面加一个 Caddy，自动申请并续期证书。
# 只能在 Linux/macOS 服务器上运行，并且服务器要有公网 IP，TCP 80 和 443 要对公网放行。
#
#   sh deploy/enable-https.sh                    自动查询本机公网 IP，网址用 <IP>.sslip.io
#   sh deploy/enable-https.sh 203.0.113.5        指定公网 IP，网址是 203.0.113.5.sslip.io
#   sh deploy/enable-https.sh quiz.example.com   用自己的域名（要先解析到这台服务器）
#   sh deploy/enable-https.sh --off              关闭 HTTPS，恢复原来的 http://IP:端口
#   选项：-y 不询问直接执行；-p 名字  原部署用了 docker compose -p 名字
#
# 分两步切换，中途失败不会让网站打不开：
#   1. 先只启动 Caddy 申请证书，web 不动，原来的 HTTP 地址照常可用；
#      规定时间内拿不到证书就撤掉 Caddy、还原 .env，网站保持原样。
#   2. 证书拿到后，才把 web 改成 Secure Cookie 并把它的端口收回到 127.0.0.1。
# 只改 .env 里的 COMPOSE_FILE、SITE_DOMAIN、BIND_ADDRESS、BIND_ADDRESS_BEFORE_HTTPS（改前备份到
# backups/），只重建 web 和 caddy；不碰数据库容器，不删任何卷。
set -eu
# 脚本放在 deploy/ 里；compose.yaml 和 .env 在上一级的项目根目录，所有操作都在那里做。
cd "$(dirname "$0")/.."

say() { printf '%s\n' "$*"; }
fail() { printf '%s\n' "$*" >&2; exit 1; }
usage() {
  cat <<'USAGE'
用法：
  sh deploy/enable-https.sh [-y] [-p 项目名] [公网IP或域名]
  sh deploy/enable-https.sh --off [-y] [-p 项目名]

不写 IP 或域名时自动查询本机公网 IP，网址用 <IP>.sslip.io（免费，无需注册）。
运行前请在 AWS 安全组或服务器防火墙放行 TCP 80 和 443 入站（来源 0.0.0.0/0）。
USAGE
}

assume_yes=false
mode=on
target=
project=
while [ $# -gt 0 ]; do
  case "$1" in
    -y|--yes) assume_yes=true ;;
    -p|--project)
      [ $# -ge 2 ] || fail '-p 后面要写 Compose 项目名。'
      project=$2
      shift ;;
    --off) mode=off ;;
    -h|--help) usage; exit 0 ;;
    -*) fail "不认识的选项：$1（sh deploy/enable-https.sh --help 查看用法）" ;;
    *)
      [ -z "$target" ] || fail '只能指定一个 IP 或域名。'
      target=$1 ;;
  esac
  shift
done
if [ -n "$project" ]; then
  case "$project" in *[!a-z0-9_-]*|[!a-z0-9]*) fail 'Compose 项目名只能使用小写字母、数字、下划线和连字符。' ;; esac
fi

compose() {
  if [ -n "$project" ]; then docker compose -p "$project" "$@"; else docker compose "$@"; fi
}

command -v docker >/dev/null 2>&1 || fail '找不到 docker。请在 QuizKit 的部署服务器上运行本脚本。'
command -v curl >/dev/null 2>&1 || fail '需要 curl：用它查询公网 IP，并确认证书已经签发。请先安装 curl。'
[ -f .env ] || fail '未找到 .env。请先用 sh deploy/start.sh 完成部署，再启用 HTTPS。'
for f in compose.yaml deploy/compose.https.yaml deploy/Caddyfile; do
  [ -f "$f" ] || fail "缺少 ${f}。请先把 QuizKit 更新到最新版本（python3 deploy/update.py），再运行本脚本。"
done

# ---- .env 读写：保留其它行、文件属主和权限（写回用 cat 而不是 mv） ----
env_get() {
  awk -v k="$1" 'index($0, k "=") == 1 { v = substr($0, length(k) + 2) } END { print v }' .env |
    tr -d '\r' | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'\$/\1/"
}
edit_tmp=
cleanup() { [ -z "$edit_tmp" ] || rm -f "$edit_tmp"; }
trap cleanup EXIT
# env_edit KEY VALUE set|unset
env_edit() {
  edit_tmp=$(mktemp ./.env-edit.XXXXXX)
  awk -v k="$1" -v v="$2" -v op="$3" '
    index($0, k "=") == 1 { if (op == "set" && !done) { print k "=" v; done = 1 } next }
    { print }
    END { if (op == "set" && !done) print k "=" v }' .env > "$edit_tmp"
  cat "$edit_tmp" > .env
  rm -f "$edit_tmp"
  edit_tmp=
}
backup=
backup_env() {
  if [ ! -d backups ]; then (umask 077; mkdir backups); fi
  backup="backups/env-before-https-$1-$(date +%Y%m%d-%H%M%S)"
  (umask 077; cp .env "$backup")
}
restore_env() { cat "$backup" > .env; }

# ---- 地址判断 ----
is_ipv4() {
  case "$1" in ''|*[!0-9.]*|.*|*.|*..*) return 1 ;; esac
  old_ifs=$IFS; IFS=.; set -- $1; IFS=$old_ifs
  [ $# -eq 4 ] || return 1
  for octet; do
    case "$octet" in 0?*) return 1 ;; esac
    [ "$octet" -le 255 ] || return 1
  done
}
# 内网、环回、CGNAT、链路本地、组播和保留段：证书机构从公网访问不到。
unreachable_ipv4() {
  old_ifs=$IFS; IFS=.; set -- $1; IFS=$old_ifs
  [ "$1" -eq 0 ] || [ "$1" -eq 10 ] || [ "$1" -eq 127 ] || [ "$1" -ge 224 ] ||
    { [ "$1" -eq 100 ] && [ "$2" -ge 64 ] && [ "$2" -le 127 ]; } ||
    { [ "$1" -eq 169 ] && [ "$2" -eq 254 ]; } ||
    { [ "$1" -eq 172 ] && [ "$2" -ge 16 ] && [ "$2" -le 31 ]; } ||
    { [ "$1" -eq 192 ] && [ "$2" -eq 168 ]; }
}
valid_domain() {
  case "$1" in ''|*[!a-z0-9.-]*|.*|*.|-*|*-|*..*|*.-*|*-.*) return 1 ;; *.*) ;; *) return 1 ;; esac
  case "${1##*.}" in [0-9]*) return 1 ;; esac
  [ ${#1} -le 253 ]
}
detect_ip() {
  for url in https://checkip.amazonaws.com https://api.ipify.org; do
    found=$(curl -fsS --max-time 8 "$url" 2>/dev/null | tr -d ' \r\n') || found=
    if is_ipv4 "$found"; then printf '%s\n' "$found"; return 0; fi
  done
  return 1
}

port_in_use() {
  if command -v ss >/dev/null 2>&1; then
    ss -ltnH 2>/dev/null | awk -v port=":$1" '{ n = length($4) - length(port) } n >= 0 && substr($4, n + 1) == port { found = 1 } END { exit !found }'
  elif command -v lsof >/dev/null 2>&1; then
    lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1
  else
    return 1
  fi
}

confirm() {
  $assume_yes && return 0
  [ -t 0 ] || fail '没有终端可以确认。核对无误后加 -y 重新运行。'
  printf '%s [y/N] ' "$1"
  read -r answer || answer=
  case "$answer" in
    y|Y|yes|YES) ;;
    *) say '已取消，没有做任何修改。'; exit 1 ;;
  esac
}

# 等证书的上限（秒）。测试里设为 0，只检查一次。
case "${HTTPS_WAIT_SECONDS:-}" in ''|*[!0-9]*) wait_limit=180 ;; *) wait_limit=$HTTPS_WAIT_SECONDS ;; esac
pause() { [ "$wait_limit" -eq 0 ] || sleep 5; }
# 直连本机的 443 并带上域名做 TLS 校验：确认证书已签发、Caddy 能代理到 web。
# 不依赖公网回环，所以只能说明本机这一侧没问题，公网能否访问另由 public_ok 检查。
https_ok() {
  curl -fsS --max-time 10 -o /dev/null --resolve "$domain:443:127.0.0.1" "https://$domain/api/health" >/dev/null 2>&1
}
wait_https() {
  waited=0
  while :; do
    https_ok && return 0
    [ "$waited" -lt "$wait_limit" ] || return 1
    pause
    waited=$((waited + 5))
  done
}
# 走公网访问自己的域名。证书签发只说明 80 或 443 之一能从公网访问（Caddy 两种验证方式都会试），
# 安全组只放行了 80 时证书照样能拿到，这时把 8088 收回就谁也打不开了，所以切换前必须单独确认 443。
public_ok() {
  curl -fsS --max-time 10 -o /dev/null "https://$domain/api/health" >/dev/null 2>&1
}
check_public() {
  tries=0
  while :; do
    public_ok && return 0
    tries=$((tries + 1))
    [ "$tries" -lt 3 ] || break
    pause
  done
  # 服务器访问自己的公网地址失败：可能是 443 没放行，也可能是所在网络不支持回环（常见于家用路由器）。
  # 只有用户亲眼确认过才继续；没人可问时按失败处理。
  if $assume_yes || [ ! -t 0 ]; then return 1; fi
  say ''
  say "从服务器访问不到 https://${domain}。可能是 TCP 443 没放行，也可能是服务器所在网络不支持从内部访问自己的公网 IP。"
  say "请用手机流量（不要连同一个 Wi-Fi）打开 https://$domain ，能看到 QuizKit 的登录页再继续。"
  printf '能打开吗？[y/N] '
  read -r answer || answer=
  case "$answer" in y|Y|yes|YES) return 0 ;; *) return 1 ;; esac
}

app_port=$(env_get APP_PORT)
app_port=${app_port:-8088}
current_files=$(env_get COMPOSE_FILE)
OVERLAY=deploy/compose.https.yaml
# V4.3 把叠加层放在项目根目录，COMPOSE_FILE 里写的是 compose.https.yaml；两种写法都认。
is_overlay() { case "$1" in compose.https.yaml|./compose.https.yaml|deploy/compose.https.yaml|./deploy/compose.https.yaml) return 0 ;; *) return 1 ;; esac; }
listed=false
legacy_listed=false
for entry in $(printf '%s\n' "$current_files" | tr ':' ' '); do
  if is_overlay "$entry"; then
    listed=true
    case "$entry" in compose.https.yaml|./compose.https.yaml) legacy_listed=true ;; esac
  fi
done
# 只有第 2 步走完才会写 BIND_ADDRESS_BEFORE_HTTPS。COMPOSE_FILE 里有 HTTPS 却没有它，说明上次启用中途被
# 打断（比如 SSH 断线）：web 的端口还对外开着，这时决不能让 web 带着 TRUST_PROXY 重建，要先恢复原状。
if $listed && [ -n "$(env_get BIND_ADDRESS_BEFORE_HTTPS)" ]; then enabled=true; else enabled=false; fi
if $listed && ! $enabled; then half=true; else half=false; fi

# 从 COMPOSE_FILE 里摘掉 HTTPS 叠加层；剩下的只是默认文件名时删掉整行，回到 compose 的自动发现。
drop_overlay() {
  remaining=$(printf '%s\n' "$current_files" | tr ':' '\n' | grep -v -e '^\(\./\)\{0,1\}\(deploy/\)\{0,1\}compose\.https\.yaml$' | paste -sd: - || true)
  only_defaults=true
  for entry in $(printf '%s\n' "$remaining" | tr ':' ' '); do
    case "$entry" in compose.yaml|./compose.yaml|compose.override.yaml|./compose.override.yaml|compose.override.yml|./compose.override.yml) ;; *) only_defaults=false ;; esac
  done
  if $only_defaults; then env_edit COMPOSE_FILE '' unset; else env_edit COMPOSE_FILE "$remaining" set; fi
  env_edit SITE_DOMAIN '' unset
  current_files=$(env_get COMPOSE_FILE)
}
# 收拾中途被打断的那次启用：删掉 Caddy，摘掉叠加层，web 按不含 HTTPS 的配置重建（BIND_ADDRESS 从没改过）。
repair_half() {
  backup_env repair
  compose rm -s -f caddy || fail '停止上次留下的 caddy 失败，没有修改 .env。'
  drop_overlay
  compose up -d --no-deps web || fail "web 重建失败（.env 备份：${backup}），请运行 docker compose up -d --no-deps web 重试。"
}

# ---------------------------------------------------------------- 关闭
if [ "$mode" = off ]; then
  [ -z "$target" ] || fail '--off 不需要写 IP 或域名。'
  if ! $listed; then say '当前没有启用 HTTPS，无需关闭。'; exit 0; fi
  if $half; then
    say '上次启用 HTTPS 没有完成（中途被打断）。将删除留下的 caddy 容器，把 .env 和 web 恢复成启用前的样子。'
    confirm '继续吗？'
    repair_half
    say "已恢复。网站和启用之前一样：http://服务器IP:${app_port}（BIND_ADDRESS=$(env_get BIND_ADDRESS)）。"
    exit 0
  fi
  restore_bind=$(env_get BIND_ADDRESS_BEFORE_HTTPS)
  say '将关闭 HTTPS：'
  say '  · 停止并删除 caddy 容器（证书保存在 caddy_data 卷里，不删除）'
  if [ "$restore_bind" = 127.0.0.1 ]; then
    say '  · BIND_ADDRESS 恢复为 127.0.0.1：和启用前一样，网站只对服务器本机开放（SSH 端口转发访问）'
  else
    say "  · 网站改回 http://服务器IP:${app_port}（BIND_ADDRESS 恢复为 ${restore_bind}）"
    say "  · 如果之前删掉了安全组里 TCP ${app_port} 的入站规则，需要加回来"
  fi
  confirm '继续吗？'
  backup_env off
  compose rm -s -f caddy || fail '停止 caddy 失败，没有修改 .env。'
  drop_overlay
  env_edit BIND_ADDRESS_BEFORE_HTTPS '' unset
  env_edit BIND_ADDRESS "$restore_bind" set
  if ! compose config --quiet; then
    restore_env
    fail "关闭后的配置校验失败，已还原 .env（备份：${backup}）。caddy 已停止，请运行 sh deploy/enable-https.sh 重新启用，或检查 docker compose config。"
  fi
  compose up -d --no-deps web || fail "web 重建失败。.env 已改回 HTTP（备份：${backup}），请运行 docker compose up -d --no-deps web 重试。"
  if [ "$restore_bind" = 127.0.0.1 ]; then
    say "已关闭 HTTPS。网站只对服务器本机开放：http://127.0.0.1:${app_port}。"
  else
    say "已关闭 HTTPS。网站地址：http://服务器IP:${app_port}（安全组需放行 TCP ${app_port}）。"
  fi
  say '浏览器若仍自动跳到 HTTPS 域名，是之前记住了 HSTS，直接用 IP 地址访问即可。'
  exit 0
fi

# ---------------------------------------------------------------- 启用
by_ip=false
# 已启用、不带参数重跑（例如把 V4.3 的旧路径改成新路径）：自己的域名照旧沿用；
# sslip.io 的网址绑定 IP，IP 可能变了，所以照常重新查。
current_domain=$(env_get SITE_DOMAIN)
if [ -z "$target" ] && $listed && [ -n "$current_domain" ]; then
  case "$current_domain" in
    *.sslip.io) ;;
    *) target=$current_domain; say "沿用当前的域名 ${current_domain}。" ;;
  esac
fi
if [ -z "$target" ]; then
  say '正在查询本机公网 IP（checkip.amazonaws.com，查不到时用 api.ipify.org）…'
  target=$(detect_ip) || fail '查不到本机公网 IP。请直接指定：sh deploy/enable-https.sh 你的公网IP'
fi
target=$(printf '%s' "$target" | tr 'A-Z' 'a-z')
target=${target#http://}
target=${target#https://}
target=${target%%/*}
if is_ipv4 "$target"; then
  if unreachable_ipv4 "$target"; then
    fail "$target 是内网或保留地址，证书机构从公网访问不到。请改用服务器的公网 IP（AWS 控制台里的「公有 IPv4 地址」），或已解析到它的域名。"
  fi
  domain="$target.sslip.io"
  by_ip=true
elif valid_domain "$target"; then
  domain=$target
else
  fail "“${target}”既不是 IPv4 地址，也不是有效的域名。"
fi

if [ -z "$(compose ps -q caddy 2>/dev/null || true)" ]; then
  for port in 80 443; do
    if port_in_use "$port"; then
      fail "端口 $port 已被其他程序占用（例如已有的 nginx、Apache）。自带的 HTTPS 需要独占 80 和 443；已有反向代理时，请在它那里配置证书并转发到 127.0.0.1:${app_port}，并在 .env 设置 COOKIE_SECURE=true、TRUST_PROXY=1、BIND_ADDRESS=127.0.0.1，不要运行本脚本。"
    fi
  done
fi

say '将为 QuizKit 启用 HTTPS：'
say "  · 网址：https://$domain"
say '  · 需要放行：TCP 80 和 443 入站，来源 0.0.0.0/0（AWS 安全组 / 服务器防火墙）。'
say '    证书机构要从公网访问它们验证域名；访问者走 443，只放行 80 不够。'
if $by_ip; then
  say "  · 这个网址绑定 IP ${target}。EC2 自动分配的公网 IP 在实例停止再启动后会变，"
  say '    请先在 EC2 控制台给实例关联一个弹性 IP（Elastic IP）；IP 变了就要重新运行本脚本，网址也会跟着变。'
fi
if $half; then
  say '  · 上次启用没有完成（中途被打断），先把它留下的 caddy 和 .env 改动恢复原状。'
fi
if $enabled && $legacy_listed; then
  say "  · .env 里 HTTPS 配置的路径从 compose.https.yaml 改为 ${OVERLAY}（文件已移到 deploy/），之后更新时会清掉根目录的旧副本。"
fi
say "  · 先启动 Caddy 申请证书并从公网检查 443，期间网站照常用原地址访问；最多等 ${wait_limit} 秒，不行就自动撤销。"
say "  · 都通过后，http://服务器IP:${app_port} 改为只对服务器本机开放，大家改用上面的 HTTPS 网址。"
say '  · 修改 .env 的 COMPOSE_FILE、SITE_DOMAIN、BIND_ADDRESS（先备份到 backups/）；数据库不动。'
confirm '继续吗？'

if $half; then
  repair_half
fi
backup_env on
previous_bind=$(env_get BIND_ADDRESS)

if $enabled; then
  # 已启用：保持原列表，只把 V4.3 的旧路径换成 deploy/ 下的新路径。
  new_files=$(printf '%s\n' "$current_files" | tr ':' '\n' | sed -e 's#^\(\./\)\{0,1\}compose\.https\.yaml$#'"$OVERLAY"'#' | paste -sd: -)
elif [ -n "$current_files" ]; then
  new_files="$current_files:$OVERLAY"
else
  # 设了 COMPOSE_FILE 之后 compose 不再自动读 compose.override.*，所以把现有的一并写进去。
  new_files=compose.yaml
  for f in compose.override.yaml compose.override.yml; do
    if [ -f "$f" ]; then new_files="$new_files:$f"; break; fi
  done
  new_files="$new_files:$OVERLAY"
fi

# 撤销：还原 .env；原来没有 Caddy 就删掉它，原来有（换域名）就按原配置重建。第 2 步之后 web 也按原配置重建。
undo() {
  if $enabled; then
    restore_env
    compose up -d --no-deps caddy web >/dev/null 2>&1 || true
  else
    compose rm -s -f caddy >/dev/null 2>&1 || true
    restore_env
    if [ "${1:-}" = web ]; then compose up -d --no-deps web >/dev/null 2>&1 || true; fi
  fi
}
# Ctrl+C、SSH 断线（HUP）、kill 都要撤销，否则 .env 会停在半路：叠加层已写进去、web 端口还对外开着。
phase=
on_interrupt() {
  trap - HUP INT TERM
  undo "$phase"
  { say ''; say "已中断，撤销了本次改动，网站保持原来的访问方式（.env 备份：${backup}）。"; } 2>/dev/null || true
  exit 130
}
trap on_interrupt HUP INT TERM

show_hints() {
  say '请检查：'
  say '  1. AWS 安全组 / 服务器防火墙是否放行了 TCP 80 和 443 入站，来源 0.0.0.0/0（证书机构的地址不固定）。'
  say '  2. 用自己的域名时，它是否已经解析到这台服务器的公网 IP。'
  say '  3. 下面是最近的日志，证书申请失败的原因一般写在这里：'
}

env_edit COMPOSE_FILE "$new_files" set
env_edit SITE_DOMAIN "$domain" set
if ! compose config --quiet; then
  trap - HUP INT TERM
  restore_env
  fail "docker compose 配置校验失败，已还原 .env（备份：${backup}）。"
fi

say "第 1 步：启动 Caddy，为 $domain 申请证书…"
if ! compose up -d --no-deps caddy; then
  trap - HUP INT TERM
  undo
  fail "Caddy 启动失败，已撤销本次改动（.env 备份：${backup}）。"
fi
if ! wait_https; then
  trap - HUP INT TERM
  say ''
  say "等了 ${wait_limit} 秒，证书仍未签发。已撤销本次改动，网站继续用原来的地址访问。"
  show_hints
  compose logs --tail 30 caddy 2>&1 || true
  undo
  exit 1
fi
say '证书已签发。正在从公网检查 443…'
if ! check_public; then
  trap - HUP INT TERM
  say ''
  say "证书已签发，但从公网访问不到 https://${domain}。已撤销本次改动，网站继续用原来的地址访问。"
  say '多半是安全组只放行了 TCP 80：证书可以经 80 端口验证签发，访问者却要走 443。放行 TCP 443（来源 0.0.0.0/0）后重新运行即可。'
  if $assume_yes || [ ! -t 0 ]; then
    say '如果确认 443 已放行，只是服务器所在网络不支持访问自己的公网 IP，请不加 -y 在终端里重新运行，脚本会请你用手机确认。'
  fi
  undo
  exit 1
fi

say '第 2 步：web 改用 Secure Cookie，端口收回到 127.0.0.1…'
phase=web
if [ -z "$(env_get BIND_ADDRESS_BEFORE_HTTPS)" ]; then
  env_edit BIND_ADDRESS_BEFORE_HTTPS "${previous_bind:-0.0.0.0}" set
fi
env_edit BIND_ADDRESS 127.0.0.1 set
if ! compose up -d --no-deps web || ! wait_https; then
  trap - HUP INT TERM
  say ''
  say "web 切换后无法通过 https://$domain 访问。已撤销本次改动，网站继续用原来的地址访问。"
  show_hints
  compose logs --tail 30 web caddy 2>&1 || true
  undo web
  exit 1
fi
trap - HUP INT TERM

say ''
say "HTTPS 已启用：https://$domain"
say '  · 换了网址需要重新登录一次；在「偏好设置 → 安装到设备」现在可以安装成应用。'
say "  · http://服务器IP:${app_port} 只对服务器本机开放，安全组里原来的 ${app_port} 入站规则可以删掉。"
say '  · 证书由 Caddy 自动续期。以后 update.py、start.sh、docker compose 会自动带上 HTTPS 配置。'
if $by_ip; then
  say "  · 公网 IP 变了（没有弹性 IP 的实例停机再启动）网址就会失效：重新运行 sh deploy/enable-https.sh 换成新网址。"
fi
say "  · 撤销：sh deploy/enable-https.sh --off（.env 备份：${backup}）"
