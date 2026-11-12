#!/usr/bin/env sh
# Update only the existing QuizKit web service; preserve database and volumes.
set -eu
umask 077
cd "$(dirname "$0")"

fail() { printf '%s\n' "$*" >&2; exit 1; }
[ "$#" -le 1 ] || fail '用法：sh update.sh [原 Compose 项目名]'
quizkit_project=${1:-}
compose() {
  if [ -n "$quizkit_project" ]; then
    docker compose -p "$quizkit_project" "$@"
  else
    docker compose "$@"
  fi
}
[ -f compose.yaml ] || fail '未找到原 compose.yaml。请将更新包合并覆盖到原 QuizKit 目录，不要另建目录启动。'
[ -f .env ] || fail '未找到原 .env。请保留原配置文件，不要重新生成数据库密码。'
command -v docker >/dev/null 2>&1 || fail '未找到 Docker。此脚本仅用于已部署的 Docker 版本。'
docker compose version >/dev/null || fail '需要 Docker Compose v2。'
docker info >/dev/null || fail 'Docker 未运行，请先启动原有 Docker 服务。'
compose config --quiet || fail '原部署配置校验失败，请检查原 .env 和 compose.yaml。'

quizkit_web=$(compose ps -q web) || fail '无法查找原 web 服务。'
quizkit_db=$(compose ps -q db) || fail '无法查找原 db 服务。'
for quizkit_id in "$quizkit_web" "$quizkit_db"; do
  [ -n "$quizkit_id" ] || fail '当前项目没有正在运行的 web/db。请使用原目录和原项目名；若原来用 -p 部署，请运行 sh update.sh 原项目名。'
  case "$quizkit_id" in *[!a-fA-F0-9]*) fail '服务实例不唯一，停止更新。';; esac
  quizkit_running=$(docker inspect --format '{{.State.Running}}' "$quizkit_id") || fail '无法检查原容器状态。'
  [ "$quizkit_running" = true ] || fail '原 web/db 必须正在运行。此脚本不会创建新数据库实例。'
done
quizkit_db_user=$(docker exec "$quizkit_db" printenv POSTGRES_USER) || fail '无法读取原数据库用户名。'
quizkit_db_name=$(docker exec "$quizkit_db" printenv POSTGRES_DB) || fail '无法读取原数据库名称。'
[ -n "$quizkit_db_user" ] && [ -n "$quizkit_db_name" ] || fail '数据库参数不完整，停止更新。'
quizkit_stamp=$(date '+%Y%m%d-%H%M%S')-$$
quizkit_backup="backups/update-$quizkit_stamp"
quizkit_db_tmp="/tmp/quizkit-update-$quizkit_stamp.dump"
quizkit_dump_created=0
cleanup() {
  if [ "$quizkit_dump_created" = 1 ]; then
    docker exec "$quizkit_db" rm -f "$quizkit_db_tmp" >/dev/null 2>&1 || printf '%s\n' "提示：容器中的临时备份 $quizkit_db_tmp 未清理；正式备份已保留。" >&2
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' HUP TERM
mkdir -p backups
mkdir "$quizkit_backup"
printf '%s\n' '先备份原数据库、AI 加密主密钥和部署配置；备份成功后才更新程序。'
cp .env "$quizkit_backup/.env"
cp compose.yaml "$quizkit_backup/compose.yaml"
for quizkit_override in compose.override.yaml compose.override.yml; do
  if [ -f "$quizkit_override" ]; then cp "$quizkit_override" "$quizkit_backup/$quizkit_override"; fi
done
printf '%s\n' "Compose project argument: ${quizkit_project:-<use original directory/environment>}" "Original web: $quizkit_web" "Original db: $quizkit_db" > "$quizkit_backup/deployment.txt"
quizkit_dump_created=1
docker exec "$quizkit_db" pg_dump -U "$quizkit_db_user" -d "$quizkit_db_name" -Fc -f "$quizkit_db_tmp" || fail '数据库备份失败，未更新程序。'
docker exec "$quizkit_db" chmod 600 "$quizkit_db_tmp" || fail '无法设置临时备份权限，未更新程序。'
docker exec "$quizkit_db" pg_restore -l "$quizkit_db_tmp" > "$quizkit_backup/database-contents.txt" || fail '数据库备份格式校验失败，未更新程序。'
docker cp "$quizkit_db:$quizkit_db_tmp" "$quizkit_backup/database.dump" || fail '无法取出数据库备份，未更新程序。'
[ -s "$quizkit_backup/database.dump" ] || fail '数据库备份为空，未更新程序。'
docker cp "$quizkit_web:/app/data/master.key" "$quizkit_backup/master.key" || fail '无法备份原 AI 加密主密钥，未更新程序。'
quizkit_key_size=$(wc -c < "$quizkit_backup/master.key" | tr -d '[:space:]')
[ "$quizkit_key_size" = 32 ] || fail '原主密钥长度异常，未更新程序。'
chmod 600 "$quizkit_backup/.env" "$quizkit_backup/master.key" "$quizkit_backup/database.dump"
printf '%s\n' "备份完成：$quizkit_backup" '正在构建新版 web；此阶段原网站继续运行。'
compose build web || fail '构建失败，原容器仍保留；请检查上方输出后重试。'
compose up -d --no-deps web || fail "web 更新未完成。数据库未重建，备份在 ${quizkit_backup}；请检查 docker compose logs web。"
quizkit_db_after=$(compose ps -q db) || fail '更新后无法核对数据库实例。'
[ "$quizkit_db_after" = "$quizkit_db" ] || fail '数据库实例与更新前不同，请检查原项目配置；脚本未执行数据库重建。'
printf '%s\n' '程序更新完成，数据库容器保持原实例。' "备份保存在 ${quizkit_backup}，请妥善保管（含数据库和加密密钥）。" '等待网站启动后刷新页面；可运行 docker compose ps 和 docker compose logs --tail=50 web 检查。'
