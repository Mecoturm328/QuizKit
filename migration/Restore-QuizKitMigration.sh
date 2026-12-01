#!/usr/bin/env sh
# Restore only into a new AWS Compose deployment. Existing application data is never cleared.
set -eu
umask 077
quizkit_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
cd "$quizkit_root"
fail() { printf '%s\n' "$*" >&2; exit 1; }
quizkit_resume=0
if [ "$#" -eq 2 ] && [ "$1" = --resume ]; then quizkit_resume=1; shift; fi
[ "$#" -eq 1 ] || fail '用法：sh migration/Restore-QuizKitMigration.sh --prepare 或 [--resume] 已解压的数据备份目录'
if [ "$quizkit_resume" = 1 ] && [ "$1" = --prepare ]; then fail '--resume 必须指定原备份目录。'; fi
[ -f compose.yaml ] && [ -f server/migration-audit.mjs ] || fail '请在迁移工具包中的 aws/QuizKit 完整目录运行。'
command -v docker >/dev/null 2>&1 || fail '请先安装并启动 Docker。'
docker compose version >/dev/null || fail '需要 Docker Compose v2（docker compose）。'
docker info >/dev/null || fail '当前用户无法访问 Docker，请按服务器原有方式使用 sudo 或 Docker 权限。'
quizkit_project=${QUIZKIT_AWS_PROJECT:-quizkitaws}
case "$quizkit_project" in ''|[!a-z0-9]*|*[!a-z0-9_-]*) fail 'QUIZKIT_AWS_PROJECT 只能使用小写字母、数字、下划线和连字符。';; esac

# New infrastructure credentials; user passwords and encrypted AI keys come from the backup.
if [ "$quizkit_resume" = 1 ] && [ ! -f .env ]; then fail '继续恢复需要上次迁移生成的 .env，不能新建目标配置。'; fi
if [ ! -f .env ]; then
 quizkit_password=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')
 [ "${#quizkit_password}" -eq 64 ] || fail '无法生成目标数据库密码。'
 (set -C; printf 'APP_PORT=8088\nBIND_ADDRESS=127.0.0.1\nPOSTGRES_PASSWORD=%s\nCOOKIE_SECURE=false\nCOMPOSE_PROJECT_NAME=%s\n' "$quizkit_password" "$quizkit_project" > .env) || fail '无法创建目标 .env，请检查是否有并发迁移。'
 unset quizkit_password
 chmod 600 .env
fi
compose() { docker compose --project-directory "$quizkit_root" --env-file "$quizkit_root/.env" -p "$quizkit_project" -f "$quizkit_root/compose.yaml" "$@"; }
compose config --quiet || fail '目标部署配置无效。'
[ -z "$(compose ps -aq web)" ] || fail '目标项目已经有 web 容器。为避免覆盖已有系统，停止恢复；请换一个全新的目录和 Compose 项目名。'
if [ "$quizkit_resume" = 1 ]; then
 [ -n "$(compose ps -q db)" ] || fail '继续恢复需要原目标数据库容器正在运行；不会新建数据库。'
 printf '%s\n' '继续上次中断的恢复：保留已有数据库，先重新核对备份和原表记录数。'
else
 printf '%s\n' '准备 AWS 上运行的程序镜像和 PostgreSQL 镜像。此阶段不会启动网站。'
 compose pull db
 compose build web
fi
if [ "$1" = --prepare ]; then
 printf '%s\n' '准备完成。现在可以去 Windows 导出最终备份，再上传到 AWS 进行恢复。'
 exit 0
fi
quizkit_backup=$(CDPATH= cd -- "$1" && pwd -P) || fail '找不到解压后的备份目录。'
[ -f "$quizkit_backup/manifest.json" ] && [ -f "$quizkit_backup/database.dump" ] || fail '备份目录根部应包含 manifest.json、database.dump 和 app-data。'
case "$quizkit_backup" in *:*) fail '备份目录路径不能含冒号。';; esac

# These one-off processes do not publish ports or start the application server.
compose run --rm --no-deps -T --user root -v "$quizkit_backup:/migration:ro" web node server/migration-audit.mjs check-backup /migration
compose run --rm --no-deps -T --user root web node -e 'const fs=require("node:fs");const p=process.env.DATA_DIR;if(fs.existsSync(p)&&fs.readdirSync(p).length){console.error("目标 app_data 已有文件，停止恢复，未覆盖任何文件。");process.exit(1);}'
if [ "$quizkit_resume" = 0 ]; then compose up -d db; fi
quizkit_db=$(compose ps -q db)
[ -n "$quizkit_db" ] || fail '目标数据库没有启动。'
quizkit_ready=0
quizkit_wait=0
while [ "$quizkit_wait" -lt 60 ]; do
 if [ "$(docker inspect --format '{{.State.Health.Status}}' "$quizkit_db")" = healthy ] && docker exec "$quizkit_db" pg_isready -U clarity -d clarity >/dev/null 2>&1; then quizkit_ready=1; break; fi
 quizkit_wait=$((quizkit_wait + 1))
 sleep 2
done
[ "$quizkit_ready" -eq 1 ] || fail '数据库启动超时，网站尚未启动，请检查 Docker 日志。'
if [ "$quizkit_resume" = 1 ]; then
 # Read-only verification before copying files or running any schema migration.
 # Only supports an interrupted restore before web creation, with app_data still empty.
 compose run --rm --no-deps -T --user root -v "$quizkit_backup:/migration:ro" web node --input-type=module -e '
import {readFile} from "node:fs/promises";
import pg from "pg";
import {checkBackup,verifyDatabase} from "./server/migration-audit.mjs";
const manifest=await checkBackup("/migration");
const pool=new pg.Pool({connectionString:process.env.DATABASE_URL,connectionTimeoutMillis:8000});
try {
 await verifyDatabase(pool,manifest,await readFile("/migration/app-data/master.key"));
 console.log("已核对原表记录数和 AI 密钥，继续恢复；不重复导入数据库。");
} finally { await pool.end(); }
'
else
 quizkit_objects=$(docker exec "$quizkit_db" psql -X -qAt -v ON_ERROR_STOP=1 -U clarity -d clarity -c "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','S');")
 [ "$quizkit_objects" = 0 ] || fail '目标数据库不是空库，停止恢复。脚本不会删除或覆盖已有数据库。'
fi
quizkit_tmp="/tmp/quizkit-migration-$$.dump"
quizkit_copy=0
quizkit_started=0
quizkit_complete=0
cleanup() {
 if [ "$quizkit_copy" = 1 ]; then docker exec "$quizkit_db" rm -f "$quizkit_tmp" >/dev/null 2>&1 || true; fi
 if [ "$quizkit_started" = 1 ] && [ "$quizkit_complete" != 1 ]; then
  compose stop web >/dev/null 2>&1 || true
  printf '%s\n' '网站健康检查未通过，已停止新网站；恢复的数据保留，请检查日志。' >&2
 fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' HUP TERM
if [ "$quizkit_resume" = 0 ]; then
 printf '%s\n' '恢复数据库，整个恢复在单个事务中执行；失败时回滚。'
 quizkit_copy=1
 docker cp "$quizkit_backup/database.dump" "$quizkit_db:$quizkit_tmp"
 docker exec "$quizkit_db" pg_restore --list "$quizkit_tmp" >/dev/null
 docker exec "$quizkit_db" pg_restore -U clarity -d clarity --no-owner --no-privileges --exit-on-error --single-transaction "$quizkit_tmp"
fi

# `create` has no --no-deps option. Keep the existing database container unchanged.
compose create --no-recreate web
quizkit_web=$(compose ps -aq web)
[ -n "$quizkit_web" ] || fail '无法准备目标 web 容器，数据库已恢复且保留。'
docker cp "$quizkit_backup/app-data/." "$quizkit_web:/app/data/"
compose run --rm --no-deps -T --user root web sh -c 'chown -R node:node /app/data && chmod -R go-rwx /app/data && chmod 700 /app/data && chmod 600 /app/data/master.key'
printf '%s\n' '核对每张原数据表的记录数，并验证全部已保存 AI 密钥能用原主密钥解密。'
compose run --rm --no-deps -T --user root -v "$quizkit_backup:/migration:ro" web node server/migration-audit.mjs verify /migration
# Also check the production node user can read the restored key.
compose run --rm --no-deps -T web node -e 'const fs=require("node:fs");if(fs.readFileSync(process.env.DATA_DIR+"/master.key").length!==32)process.exit(1);'
quizkit_started=1
compose up -d --no-deps web
quizkit_wait=0
while [ "$quizkit_wait" -lt 30 ]; do
 if compose exec -T web node -e 'fetch("http://127.0.0.1:3001/api/health").then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))' >/dev/null 2>&1; then
  quizkit_complete=1
  break
 fi
 quizkit_wait=$((quizkit_wait + 1))
 sleep 2
done
[ "$quizkit_complete" = 1 ] || fail '恢复已完成，但网站未通过健康检查。请检查 web 日志；不要删除数据卷。'
printf '%s\n' '迁移恢复成功，网站已启动。默认只监听 AWS 本机 127.0.0.1:8088，可先通过 SSH 转发验收。' \
 '请用原账号登录，核对题库、错题、作答、图片和 AI 配置，再按指南切换域名。原 Windows 网站继续保持停止。' \
 "当前 Compose 项目名：${quizkit_project}。后续请在这个目录使用 docker compose -p $quizkit_project 管理。"
