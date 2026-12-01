# QuizKit：Windows Docker → AWS Docker，保留现有数据

适用于原 Windows Server 上使用本项目 `web`、`db` 两个 Compose 服务的部署。你自行操作服务器；工具包本身只有程序和迁移工具，**真实数据需要在原 Windows 服务器执行导出后才会生成**。AWS 使用 Linux 容器、Docker Compose v2，并能下载 Docker 镜像及项目依赖。

## Docker 能不能直接搬容器？

Docker 可以简化环境迁移，但 QuizKit 的重要数据存放在容器之外的数据卷中。`docker export` 不导出挂载卷；只搬容器或程序镜像不能迁走题库。[Docker 官方说明](https://docs.docker.com/reference/cli/docker/container/export/)

本工具保留 Docker 部署方式，把完整数据库导出和应用数据目录一起迁移。在 AWS 按本机架构构建程序镜像，恢复到新的 PostgreSQL 18 数据卷。数据库自定义格式备份可以跨机器架构恢复，适合 Windows Docker 到 AWS 的场景。[PostgreSQL 官方说明](https://www.postgresql.org/docs/current/app-pgdump.html)

| 需要保留的内容 | 所在位置 | 迁移方式 |
|---|---|---|
| 账号、密码哈希、题库、全部题目和参考图 | PostgreSQL 数据库 | 完整 `pg_dump` / `pg_restore` |
| 答题历史、AI 分数、作答图片、错题、收藏、练习位置、学习偏好 | PostgreSQL 数据库 | 同一份完整数据库备份 |
| AI 服务地址、模型和加密后的 API Key | PostgreSQL 数据库 | 同上 |
| 解密 API Key 所需的原始 `master.key`，以及应用数据目录内其他文件 | `app_data` 数据卷 | 完整复制并逐文件校验 |
| 原 `.env`、Compose 及默认覆盖配置 | Windows 项目目录 | 放入备份的 `source-config`，供查阅和回退 |

原服务器的域名解析、外部隧道、反向代理、HTTPS 证书及服务器防火墙不属于 QuizKit 数据库，需要在切换访问入口时沿用或调整。

## 工具包里有什么

```text
windows/
  Export-QuizKitMigration.ps1  Windows 导出脚本
  counts.sql                  导出脚本用的数据清单查询
aws/
  QuizKit/                    AWS 完整程序，包含这次 AI 评分更新
    migration/Restore-QuizKitMigration.sh
AWS迁移指南.md
```

迁移分为：**AWS 预先准备 → Windows 停站导出 → AWS 恢复核对 → 切换访问入口**。不要把 AWS 程序目录覆盖到 Windows 原项目；导出脚本通过参数读取原项目即可。

## 0. Amazon Linux 2023 缺少 Compose 时

如果 `docker version` 正常，但 `docker compose version` 提示不是 Docker 命令，说明缺少 Compose 插件。Amazon Linux 2023 不应直接套用 CentOS 软件源：其版本号会被代入 CentOS URL，导致仓库元数据 404。

对于 Linux x86_64 的 AWS 服务器，在工具包 `aws/QuizKit` 目录执行：

```sh
sh migration/Install-DockerPlugins-AL2023.sh
```

它会禁用误加的 `docker-ce-stable` 源，缺少 Compose 时安装官方 v2.40.3，并在 Buildx 缺失或低于 0.17.0 时补装 v0.29.1；下载后核对官方 SHA-256，再安装到所有用户都能使用的插件目录。不会重装 Docker、重启服务或修改应用数据。手动安装的插件后续需要手动更新。[Compose 安装说明](https://docs.docker.com/compose/install/linux/)、[Buildx 安装说明](https://github.com/docker/buildx/tree/v0.29.1#installing)

## 1. 先在 AWS 准备镜像，旧网站此时继续使用

把工具包上传到 AWS 并解压（需要 `unzip`）。进入工具包内的 `aws/QuizKit` 目录，执行：

```sh
sh migration/Restore-QuizKitMigration.sh --prepare
```

它只下载、构建镜像，生成目标服务器使用的基础配置；不会启动网站，也不需要源数据。首次构建可能需要几分钟。先准备成功再去 Windows 导出，可以缩短停机时间。

默认创建 `quizkitaws` Compose 项目，网站端口为 `127.0.0.1:8088`，数据库不公开端口。若 AWS 上已经有同名项目，请在**准备和恢复两次运行时**指定另一个新名字：

```sh
QUIZKIT_AWS_PROJECT=quizkitaws2 sh migration/Restore-QuizKitMigration.sh --prepare
```

下文命令默认使用 `quizkitaws`。如果当前用户没有 Docker 权限，按服务器原有方式使用 `sudo`，准备和恢复保持同样的操作方式。

## 2. 在原 Windows Server 导出真实数据

将工具包解压到 Windows 上任意目录，保持 `windows` 文件夹里的两个文件放在一起。打开 PowerShell 5.1 或更高版本，进入工具包解压目录，执行：

```powershell
.\windows\Export-QuizKitMigration.ps1 -ProjectDirectory "D:\QuizKit"
```

把 `D:\QuizKit` 换成**原来成功运行的项目目录**，其中应有原 `.env` 和 `compose.yaml`。如果过去启动服务时额外使用了 `docker compose -p 某名字`，这次也传同一个名字：

```powershell
.\windows\Export-QuizKitMigration.ps1 -ProjectDirectory "D:\QuizKit" -ProjectName "原项目名"
```

如果 PowerShell 提示脚本被下载标记阻止，确认是你下载的这份工具后，可在文件属性中解除锁定；不需要修改系统全局执行策略。

脚本会：

1. 核对正在运行的原 `web` 和 `db`，确认应用连接的是该数据库。
2. 停止原网站，最多等待 120 秒让进行中的请求结束；数据库继续运行。
3. 导出完整数据库，复制应用数据卷和原配置，生成每张数据表的记录数以及文件 SHA-256 校验清单。
4. 在原项目的 `backups\aws-migration-时间编号\` 下生成 `QuizKit-data-时间编号.zip`，并显示账号、题库、题目、答题记录数量。

**成功后原网站保持停止。** 这样导出后不会再产生未迁走的新答案。旧容器、数据卷、原文件全部保留；导出失败则尝试重新启动原网站。备份含私密数据与加密主密钥，请只传到自己的 AWS，不要上传公开网盘或贴到聊天中。

不要使用 PowerShell 5.1 的 `pg_dump ... > 文件` 来生成二进制备份；本脚本先在容器内生成备份，再通过 `docker cp` 取出。

## 3. 上传数据并在 AWS 恢复

使用 SFTP、SCP 或你现有的文件传输方式，将 Windows 输出的 `QuizKit-data-时间编号.zip` 上传到 AWS。解压到一个**新的空备份文件夹**，例如：

```sh
mkdir -m 700 ~/quizkit-backup
unzip /你上传的位置/QuizKit-data-时间编号.zip -d ~/quizkit-backup
```

此时 `~/quizkit-backup` 根部应直接包含 `database.dump`、`app-data`、`source-config`、`manifest.json`、`manifest.sha256`。

原 ZIP 请放在解压目录外；校验要求该目录只包含清单中的备份文件，额外放入 ZIP 也会被拒绝。

回到工具包内的 `aws/QuizKit` 目录，执行：

```sh
sh migration/Restore-QuizKitMigration.sh "$HOME/quizkit-backup"
```

恢复脚本会校验全部文件，确认目标数据库和应用数据卷为空，然后恢复数据库和原主密钥。数据库恢复放在单个事务内，出现错误时回滚；不会使用 `--clean` 清空现有数据。[PostgreSQL 恢复选项说明](https://www.postgresql.org/docs/current/app-pgrestore.html)

启动网站之前会核对**每张原数据表的记录数**，验证所有保存过的 AI API Key 能用原密钥解密，并检查网站账号能读取密钥。全部通过才启动网站并检查健康状态。没有调用实际 AI 服务，不产生模型调用费用。

目标数据库不是空库、目标应用卷已有文件，或目标已有 web 容器时，脚本会停止。不要为了重试删除一个不确定用途的数据卷。若一次恢复已写入目标数据但后续检查失败，请保留现场检查报错；源服务器和导出的备份仍可用于恢复。

源数据库最高支持 PostgreSQL 18；不会将更高版本的数据库强行恢复到 18。原 Windows 的数据库密码与 AWS 新数据库密码可以不同，**你的 QuizKit 登录账号、登录密码及 AI Key 不变**。源 `.env` 只作备份，不自动覆盖 AWS 的新配置。

### 已导入数据库，但提示 `unknown flag: --no-deps`

旧版脚本在数据库成功导入后，对 `docker compose create` 使用了该命令不支持的 `--no-deps` 参数。修订版改为 `create --no-recreate web`，创建网站容器时保留已有数据库容器。[Docker create 参数说明](https://docs.docker.com/reference/cli/docker/compose/create/)

这时不能再次执行普通恢复，因为目标数据库已非空。将修正版 `migration/Restore-QuizKitMigration.sh` 替换到原 AWS 程序目录，保留已有 `.env`、容器和数据卷，然后从这个中断位置继续。例如程序在 `~/QuizKit`，原备份在 `~/QuizKit-Backup`：

```sh
cd ~/QuizKit
sh migration/Restore-QuizKitMigration.sh --resume "$HOME/QuizKit-Backup"
```

`--resume` 只适用于**数据库已经导入、web 容器尚未创建、目标 app_data 仍为空**的中断状态。它要求原 `.env` 和正在运行的目标数据库存在，先重新校验完整备份，再只读核对每张原数据表的记录数及原 AI 密钥，然后复制应用文件、完成校验并启动网站；不会再次调用 `pg_restore`，也不会重建数据库。记录数或密钥不匹配、已有 web 容器或应用文件时会停止，请保留现场查看报错。

## 4. 登录验收，再切换域名

默认只监听 AWS 本机。可在你自己的电脑开启 SSH 转发，安全地验收：

```sh
ssh -L 18088:127.0.0.1:8088 AWS登录用户名@AWS公网IP
```

如果你的 SSH 使用私钥文件，按原连接方式添加 `-i 私钥路径`。保持窗口打开，在本机浏览器访问 `http://127.0.0.1:18088`，用原账号登录。换地址后需要重新登录属于正常现象。

确认以下内容与原系统相符：

- 题库及题目数量，题目解析和参考图。
- 错题、收藏、答题历史、继续练习的位置，以及已有 AI 分数和作答图片。
- 学习偏好，以及“偏好设置 → AI 服务”的地址和模型。

AI 配置会保留。如果原 AI 服务地址是 Windows 内网地址、`localhost` 或 `host.docker.internal`，迁到 AWS 后必须改成 AWS 实际能够访问的地址；这与密钥是否保留是两回事。

若你需要临时通过公网 IP 验收，可将 AWS 项目 `.env` 的 `BIND_ADDRESS` 改为 `0.0.0.0`，保留 `APP_PORT=8088`，并执行：

```sh
docker compose -p quizkitaws up -d --no-deps web
```

AWS 安全组的 TCP 8088 入站规则只允许你自己的公网 IP。正式使用时，将原域名/隧道/反向代理改为 AWS；没有域名时，先给实例关联弹性 IP（Elastic IP，否则停机再启动后公网 IP 会变、网址失效），在安全组放行 TCP 80 和 443 入站（来源 0.0.0.0/0），再在项目目录运行 `sh deploy/enable-https.sh`（`.env` 里已有 `COMPOSE_PROJECT_NAME`，不用加 `-p`），用免费的 `公网IP.sslip.io` 自动配好 HTTPS（证书拿到后才切换，网站端口回到 `127.0.0.1`，8088 规则即可删除；详见 README「启用 HTTPS」）。用自己的反向代理时设置 `COOKIE_SECURE=true` 并更新 web。数据库 5432 不需要对公网开放。[AWS 安全组说明](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ec2-security-groups.html)

验收后继续保留 Windows 原项目和最终数据备份，旧网站保持停止，避免两边分别产生答题记录。**如果 AWS 已经有新的作答，不要直接启动旧系统切回；需要先把 AWS 最新数据导回。**

## Windows 导出提示参数名称“e”具有二义性

这是旧版导出脚本把原生程序的 `-e` 参数交给 PowerShell 高级函数解析导致的冲突。修订版已将所有 Docker/Compose 参数作为显式字符串数组转发，`-e`、`-v`、`-f` 等参数不再参与 PowerShell 参数匹配。

替换 Windows 导出目录里的 `Export-QuizKitMigration.ps1`，保留旁边的 `counts.sql`，重新执行原命令即可。该错误发生在停站之前，尚未执行数据库导出。

## Windows 导出最后提示“迁移压缩包内容不完整”

旧版脚本使用 `ZipFile.CreateFromDirectory` 自动生成压缩包。在部分 Windows PowerShell / .NET Framework 环境中，它会把目录分隔符写成反斜杠，例如 `app-data\master.key`，而校验和 Linux 解压需要 `app-data/master.key`。这会导致旧脚本的最后一步校验失败；即使跳过该校验，上传到 Linux 后也可能无法正确还原目录。[Microsoft 路径兼容说明](https://learn.microsoft.com/en-us/dotnet/framework/migration-guide/mitigation-ziparchiveentry-fullname-path-separator)

修订版逐个指定使用 `/` 的 ZIP 文件路径，并在打包后核对每个文件的路径、大小和 SHA-256，包含隐藏配置、原加密密钥以及清单文件。没有放宽完整性检查，也不需要升级 PowerShell。

只需替换 Windows 导出目录里的 `Export-QuizKitMigration.ps1`，保留 `counts.sql`，重新运行原命令。若日志显示旧网站已经重新启动，意味着它可能继续接收作答，所以必须重新导出最新数据。保留失败时生成的备份目录，但不要把未完成的数据包用于 AWS 恢复；使用新一轮明确显示“导出完成”的压缩包。AWS 恢复脚本的备份格式不变。

## 常用命令

在 AWS 项目目录中：

```sh
docker compose -p quizkitaws ps
docker compose -p quizkitaws logs --tail=80 web
docker compose -p quizkitaws logs --tail=80 db
```

如果尚未在 AWS 产生新数据，决定取消迁移，在 Windows 的原项目目录恢复原网站：

```powershell
docker compose start web
# 原来用了 -p 的，仍然使用原项目名：
docker compose -p 原项目名 start web
```

不要执行 `docker compose down -v`、删除数据卷或删除原数据目录。数据卷独立于容器生命周期，重建程序容器可以继续使用这些卷。[Docker 数据卷说明](https://docs.docker.com/engine/storage/volumes/)

## 本工具的验证范围

已检查备份完整性、数据清单与密钥校验逻辑，并用隔离 PostgreSQL 验证数据库导出/恢复。导出脚本修订已使用 PowerShell 7.4 的 Legacy 原生命令参数模式验证，覆盖原 `-e` 冲突、`-v`/`-f` 转发、带空格路径、模拟完整导出及失败后重启旧站；该测试只替代了 Windows 专用的目录 ACL 和 Docker 服务。

ZIP 修订额外验证了 Windows 风格路径转为标准 ZIP 路径、中文与隐藏目录、二进制文件和隐藏配置的打包/解压完整性，并确认旧式反斜杠、缺失、重复或内容损坏会被拒绝，压缩包校验失败也会恢复旧网站。尚未在 Windows PowerShell 5.1、真实 Windows Docker 或 AWS Docker 上执行整套流程，实际运行结果以脚本校验及上面的登录验收为准。

继续恢复修订已用实际 Docker Compose v2.40.3 命令行验证新旧参数的接受/拒绝行为，并通过模拟 Docker 的流程测试，检查不重复导入、先核对再写入、不启动未校验网站等行为。继续恢复的实际只读核对代码已在隔离 PostgreSQL 上执行，验证正常备份通过、错误记录数和错误密钥被拒绝，所有原表内容保持一致。命令参数测试不等同于真实 Docker 容器迁移验收。
