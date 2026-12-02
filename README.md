# QuizKit · 智能刷题空间

适用于电脑和手机的自托管刷题网站，React + Node.js + PostgreSQL，采用磨砂玻璃、柔和光影、圆角和薄荷绿的 Liquid Glass 视觉风格。

## 项目目录

程序位于 `刷题/QuizKit/`。以下部署、开发和测试命令均在 `QuizKit` 目录内执行；从外层目录进入时先运行 `cd QuizKit`。

源码、测试、导入模板和部署文件均保留。本地已有数据库及 AI 加密主密钥位于隐藏目录 `.data/`，请勿删除。覆盖更新包包含已构建的 `dist/`，不包含 `node_modules/`、本地数据和密钥。本地开发先执行 `pnpm install`；修改源码后执行 `pnpm build`。Docker 部署会自动安装依赖并构建，无需在宿主机安装。已有系统更新请优先阅读 `更新说明.txt`。`python3 deploy/deploy.py`（在 `QuizKit` 目录内；在上一级目录则是 `python3 QuizKit/deploy/deploy.py`）从 git 仓库取新版本并就地更新，保留原配置与持久卷；服务器需要 Python 3.6+ 和 git。所有部署和运维脚本（统一部署脚本 `deploy.py` 及其配置 `deploy.config.json`、`start.sh`/`start.ps1`、`enable-https.sh` 和 HTTPS 配置）都在项目的 `deploy/` 目录里；`compose.yaml`、`Dockerfile` 和 `.env` 仍在项目根目录。

若迁移已经部署的 Docker 项目目录，请沿用原 Compose 项目名（通过 `COMPOSE_PROJECT_NAME` 或 `docker compose -p 原项目名`），以继续使用原有持久卷。

## 三种分发包

都由 `scripts/` 下的 Python 脚本生成，内容只来自仓库，都不含 `.env`、`.data/`、密钥和 `node_modules/`。生成前先 `pnpm build`，否则 `dist/` 是旧的。

| 包 | 生成命令 | 用途 |
|---|---|---|
| `release/QuizKit-<版本>-release.zip` | `python3 scripts/build-release-package.py` | 全新部署。含初始化部署脚本（`deploy/start.sh`、`deploy/start.ps1`、`compose.yaml`、`.env.example`、`Dockerfile`）和数据迁移脚本（`migration/`）。解压后 `cd QuizKit && ./deploy/start.sh` 即可 |
| `update/QuizKit-<版本>-update.zip` | `python3 scripts/build-update-package.py` | 更新已有部署。**不含** `compose.yaml` 和 `.env`，覆盖时不会动原有部署配置和持久卷 |
| `aws-migration/QuizKit-<版本>-aws-migration.zip` | `python3 scripts/build-migration-package.py` | 迁移到 AWS。按 `aws/` 和 `windows/` 分目录，配合 `migration/AWS迁移指南.md` |

输出目录、文件名和包内清单一律用 ASCII：GitHub 会规范化非 ASCII 的 Release 附件名，原先的中文名会被折叠成同一个名字而相互覆盖，导致第二个附件上传失败。文件名里的版本号取自 `package.json` 的 `version`，升版本只需改那一处。

每个包都会生成同名 `.sha256`，内部还带一份列出每个文件 sha256 的清单。脚本会解压回查校验，发现内容不符会直接失败。

## Docker 部署

数据库使用 PostgreSQL 18（`postgres:18-alpine`）。需要 Docker Engine / Docker Desktop 和 Docker Compose v2。

Windows：启动 Docker Desktop，使用 Linux 容器模式，在项目目录的 PowerShell 中执行：

```powershell
.\deploy\start.ps1
```

`deploy/start.sh` 是 Linux/macOS 的 Shell 脚本，PowerShell 不能直接运行。Windows 脚本兼容 PowerShell 5.1+，首次启动自动生成随机数据库密码，已有 `.env` 会保留。如果当前执行策略禁止脚本，请使用下面的手动配置步骤，无需修改系统执行策略。

Linux/macOS 在本目录执行：

```sh
./deploy/start.sh
```

脚本首次启动会自动生成数据库密码并写入 `.env`，之后构建网站并启动 PostgreSQL。打开 **http://localhost:8088**，创建你的账号。没有默认生产账号；每个新账号会获得三套共 16 道示例题。

Windows 手动启动（也适用于还没有 `deploy/start.ps1` 的旧项目副本）：

```powershell
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
notepad .env
```

将 `POSTGRES_PASSWORD=` 后的占位文字换成你设置的字母数字密码，保存并关闭记事本，然后执行：

```powershell
docker compose up -d --build
```

如果已有成功运行的数据库，继续使用原数据库密码，不要重新生成。若在 `C:\Program Files\QuizKit` 写入 `.env` 时提示拒绝访问，可将项目放到当前用户拥有写入权限的目录再部署。

Linux/macOS 手动启动：

```sh
cp .env.example .env
# 修改 .env 中 POSTGRES_PASSWORD，建议使用随机的字母和数字（避免 URL 特殊字符）
docker compose up -d --build
```

查看状态 / 日志：

```sh
docker compose ps
docker compose logs -f web
```

`APP_PORT` 默认 8088；`BIND_ADDRESS` 默认 0.0.0.0，可在局域网访问。仅允许本机访问时设置为 `127.0.0.1`。数据库端口不会暴露给宿主机。

在公网使用时请启用 HTTPS，见下一节。已有自己的反向代理（nginx 等）时，让它转发到宿主机的 `127.0.0.1:APP_PORT`，并在 `.env` 设置 `COOKIE_SECURE=true`、`TRUST_PROXY=1`、`BIND_ADDRESS=127.0.0.1`，再执行 `docker compose up -d --no-deps web`。`TRUST_PROXY=1` 让登录限流按访客的真实 IP 计数（否则所有人都算成代理一个 IP，一个班同时登录就会被限流）；它必须和 `BIND_ADDRESS=127.0.0.1` 一起用，否则任何人直连端口都能伪造来源。Web 容器以非 root 用户运行。

### 启用 HTTPS（一条命令，自动证书）

服务器有公网 IP 时，在 QuizKit 目录运行：

```sh
sh deploy/enable-https.sh
```

它会查出本机公网 IP（向 `checkip.amazonaws.com` 查询，查不到时用 `api.ipify.org`），用免费的 `公网IP.sslip.io` 当域名——这个域名不用注册，天然解析到这个 IP——然后在 web 前面启动一个 Caddy 自动申请并续期证书。完成后用 `https://公网IP.sslip.io` 访问，浏览器才会出现「安装应用」。

运行前先做两件事：

- **AWS 安全组 / 服务器防火墙放行 TCP 80 和 443 入站，来源 0.0.0.0/0。** 证书机构要从公网访问它们来验证域名，地址不固定，不能只放行自己的 IP；访问者走 443，只放行 80 时证书照样能签发，但谁也打不开。
- **EC2 上给实例关联一个弹性 IP（Elastic IP）。** `IP.sslip.io` 这个网址绑定的是 IP；EC2 自动分配的公网 IP 在实例停止再启动后会变，网址随之失效。没有弹性 IP、IP 变了的话，SSH 登录后重新运行 `sh deploy/enable-https.sh`，换成新网址（已安装的应用要重新安装）。

```sh
sh deploy/enable-https.sh 203.0.113.5         # 指定公网 IP（自动查询不准时）
sh deploy/enable-https.sh quiz.example.com    # 用自己的域名，需先解析到这台服务器
sh deploy/enable-https.sh -p quizkitaws       # 原部署用了 docker compose -p 名字
sh deploy/enable-https.sh --off               # 关闭，恢复 http://IP:端口
```

切换分两步，中途失败不会让网站打不开：

1. 先只启动 Caddy 申请证书，web 不动，原来的 `http://IP:8088` 照常可用。最多等 3 分钟，拿不到证书就撤掉 Caddy、把 `.env` 原样还原，并打印 Caddy 的日志——多半是安全组没放行。证书拿到后再从公网访问一次 `https://域名`，确认 443 真的通；服务器所在网络不支持访问自己的公网 IP 时（常见于家用路由器），脚本会请你用手机流量打开网址确认，加了 `-y` 时则直接按失败撤销。
2. 都通过后，web 改用 Secure Cookie 和 HSTS，端口收回到 `127.0.0.1`。此后 `http://IP:8088` 只对服务器本机开放，安全组里原来的 8088 规则可以删掉；直接访问 `http://IP` 会跳到 HTTPS 域名。

脚本只改 `.env` 的 `COMPOSE_FILE`、`SITE_DOMAIN`、`BIND_ADDRESS`（原值记在 `BIND_ADDRESS_BEFORE_HTTPS`，`--off` 时还原），改前备份到 `backups/`；只重建 web 和 caddy，不碰数据库容器，不删任何卷。HTTPS 的配置在单独的 `deploy/compose.https.yaml` 和 `deploy/Caddyfile` 里，通过 `.env` 的 `COMPOSE_FILE`（`compose.yaml:deploy/compose.https.yaml`）生效，所以之后 `docker compose`、`deploy/start.sh`、`deploy/deploy.py` 都会自动带上它，不需要每次加 `-f`。注意设了 `COMPOSE_FILE` 后 Compose 不再自动读取 `compose.override.yaml`：启用时已有的覆盖文件会被一并写进去，之后新建的需要自己加进 `COMPOSE_FILE`。

Ctrl+C 或 SSH 断线打断脚本时会自动撤销；万一上次运行被强行杀掉、停在了半路，再运行一次 `sh deploy/enable-https.sh`（或 `--off`）会先把它恢复原状。`--off` 之后如果之前删掉了安全组的 8088 规则，要把它加回来。

换了网址需要重新登录一次。HTTPS 下会话 Cookie 改名为 `__Host-clarity_session`：`sslip.io` 不在公共后缀列表里，别人的 `某IP.sslip.io` 网站理论上能给整个 `sslip.io` 种 Cookie，带这个前缀的 Cookie 只能由本站自己设置。`sslip.io` 的网址毕竟和陌生人共用一个上级域名，长期使用更推荐自己的域名。证书和 ACME 账号存在 `caddy_data` 卷里，重建容器不会重新申请。只支持 Linux/macOS 服务器；家里没有公网 IP 的电脑用不了这种方式。

**AI 的 API Key、模型、地址、token 上限和 temperature 全部在网站「偏好设置 → AI 服务」配置，无需放进 `.env`。** `.env` 只包含基础设施参数。

## 功能

- 单选、多选、判断、填空、排序、连线六种客观题服务端判分；名词解释、简答、画图三种主观题支持 AI 评分，也可自评。
- 多选必须全部选对；填空忽略首尾空格、英文大小写与全角差异，可用 `|` 配置别名；排序严格按顺序；连线为一一对应。
- 拖拽题支持拖动和上下按钮；连线支持点选，适合触屏与键盘操作。
- 错题自动收集；可选择连续答对 1–10、15、20 次移出，或永不自动移出；答错计数归零；也可手动移出。
- 「偏好设置 → 学习与错题 → 提交答案前确认」默认开启。关闭并保存后，单选题和是非题点击选项即提交、显示答案，不再显示确认按钮；多选、填空、排序和连线仍需手动提交。设置按账号保存，适用于普通练习、随机测验、错题和收藏复习。提交期间锁定选项，避免重复作答。
- 每套题库独立配置答对自动跳题。开启后答对停留 0.8 秒，可暂停阅读；答错不自动跳题。错题/收藏复习模式暂停自动跳题。
- 作答后显示判分结果与标准答案，题库自带解析和参考图无需 AI 即可查看。作答后点「AI 解析」打开对话，用「解析当前题目」请 AI 讲解这道题，也可以「引用当前题目」后接着追问（见「AI 答疑」）；主观题点击「提交 AI 评分」可调用模型评分。客观题判分、自评、切题和恢复进度不会调用 AI。打开 AI 解析会暂停本题自动跳转。
- 题目收藏、题库导出/删除、题目搜索和题型筛选、每日目标及近七天统计。
- 亮色、暗色、跟随系统；跟随系统会实时响应系统主题变化。
- 独立账号、密码哈希、HttpOnly 会话；账号之间的数据与 AI 配置隔离。
- AI 密钥采用 AES-256-GCM 加密保存在 PostgreSQL，接口不会返回密钥原文。主密钥自动生成于持久卷中的 `master.key`。

## 题目管理

在题库卡片点击「管理题目」，可对已有题库逐题新增、查看、编辑及删除。支持九种题型的表单编辑、题干/标签搜索、题型筛选和分页。

- 单选/判断选择正确项，多选勾选答案；填空可添加多个空及答案别名；拖拽题通过上下箭头设置正确顺序；连线题编辑两侧内容与一一对应关系。
- 修改题干、选项或答案会重置该题掌握进度与连续答对次数，保留历史作答、收藏和错题归属。只改解析、标签或难度不会重置进度。历史成绩不会按新答案重新判分。
- 删除单题同时删除该题的作答、错题和收藏记录，确认后不可撤销；其余题目不受影响。
- 多页面编辑会检查题目版本，避免覆盖他人的最新修改。已打开的旧题目需退出并重新开始练习后再提交。
- 更新部署后自动为现有题目补充版本字段，无需重新导入题库。

## 手机刷题布局

- 760px 以下使用紧凑刷题界面：顶部仅保留退出、题库名及题数入口，隐藏独立菜单、重复题号、难度标签及单选/判断的重复说明。
- 题干与选项完整显示，不省略文字；选项文字保持 16px。长材料、更多选项或系统放大字体时允许正常滚动。
- 上一题、提交答案/AI 解析（主观题为 AI 评分）、下一题集中在底部悬浮玻璃栏，带圆角、背景模糊、轻阴影和安全区留白；内容底部预留空间避免遮挡。
- 点击右上角题数打开答题卡，保留分类题号跳转与正确率气泡；切题后面板自动收起，再打开保留列表滚动位置。独立的设置按钮集中显示刷题/背题模式、进度显示、提交确认和自动下一题开关。
- 已使用截图中的四个长选项验证 390、393、402、412、430、440px 宽度及 640–760px 可用高度，覆盖目标手机常见视口范围；测试题无需滚动即可看全选项与反馈。验证了六题型操作、亮暗色、电脑布局及面板关闭。这是浏览器视口模拟，未在三星/iPhone 真机运行。

## 随机测验与选项乱序

- 在导航或首页打开「随机测验」，选择全部题库或某一题库，设置 1–500 题；不能超过所选范围的实际题量。
- 后端从当前账号拥有的题目中随机抽取，不重复、不混入其他账号数据。题量和乱序偏好会保存到账号设置。
- 「偏好设置 → 学习与错题」可设置随机测验默认题量和选项乱序。新一轮普通练习、错题复习和收藏复习会使用该设置。
- 乱序只调整呈现位置，判分继续按稳定选项 ID 进行。连线右侧和排序初始列表同样支持打乱。
- 上一题、下一题固定在题目选项下方、正确答案上方；本轮切换题目保留未提交输入、已提交结果和选项顺序，不重复记分。
- 普通题库练习重新进入时，从 PostgreSQL 恢复每题当前版本最近一次已提交答案、判分结果和上次浏览位置。读取记录不会重复记分；旧版本题目修改后需重新作答，未提交草稿仅在本轮内保留。
- 已作答题可点击「重新作答」再次练习，历史记录保留；题库进度按每题最近一次结果统计。随机测验、错题复习和收藏复习每次开始一轮新练习，其结果也会成为普通题库中的最新作答。
- 练习进度显示总题数、已答/未答、正确/错误题数及正确率/错误率（分母为已答题数，没有作答时显示 —）。题号使用深绿/深红底色与勾叉标记，当前题用独立边框标识，适配亮色、暗色和手机屏幕。
- 更新部署后自动增加浏览位置表与最近作答索引，无需清空数据库。
- 最后一题可以查看本轮结果，显示总题数、已答、未答和得分率；未答题不计为答对，可以返回继续作答。退出本轮或刷新页面会结束当前浏览器中的测验进度，已提交记录仍保存在数据库。
- 左侧导航为悬浮栏，桌面悬停或键盘聚焦展开，离开后收起；手机通过左上角按钮展开。顶部导航和宣传标语已移除，系统名称为「QuizKit」。

## 文档导入

| 格式 | 处理方式 |
| --- | --- |
| JSON | 按标准题库结构直接导入 |
| CSV / XLSX | 标准表头直接导入；其他表格提取内容后由 AI 整理。XLSX 读取第一个工作表 |
| PDF | 提取文字层，先按固定格式直接解析；复杂格式可选择 AI |
| DOCX | 固定格式直接解析，保留答案区 PNG/JPEG/WebP 参考图；复杂格式可选择 AI |
| TXT / Markdown | 固定格式直接解析；复杂格式可选择 AI |

单文件最大 10 MB，AI 输入最大 80,000 字符，单次最多 500 题。标准模板在 `public/examples/`，也可在导入页下载。扫描 PDF 暂不内置 OCR；DOC/XLS 需另存为 DOCX/XLSX。包含图片、公式图或复杂图表的文档需人工检查提取结果。

导入过程：上传或粘贴 → 按固定格式直接识别（无需 AI）→ 核对题型、数量、答案与解析 → 确认入库。格式不明确时会保留原文并提示错误，用户可修正后重新直接识别，或主动选择 AI 整理。所有题目通过验证后在一个事务中保存，失败不会留下半套题库。

CSV / XLSX 标准表头：

```text
type,prompt,options,right,answer,explanation,tag,difficulty,referenceImages
```

`options`、`right`、`answer` 单元格使用 JSON。所有题型的完整示例见 [JSON 模板](public/examples/template.json)。英文题型值：`single`、`multiple`、`boolean`、`blank`、`order`、`match`、`definition`、`short`、`drawing`。

## AI 配置

打开「偏好设置 → AI 服务」，填写 HTTP 或 HTTPS API 基础地址、模型 ID、API Key（无鉴权服务可留空）、最大输出 tokens 和 temperature，点击「保存配置」，再「测试已保存配置」。兼容 OpenAI Chat Completions 格式的公网、内网和本地接口，支持自定义端口。导入和主观题评分使用 `response_format: json_object`，模型服务需支持该参数。涉及参考图或作答图时，还需模型支持 Chat Completions 的 `image_url` 图片输入；仅测试连接成功不代表支持图片。

程序会在基础地址后追加 `/chat/completions`，请按服务要求保留 `/v1`。示例：

- 公网服务：`https://api.deepseek.com`，模型可填写 `deepseek-flash`（以服务商当前文档为准）。
- 局域网模型：`http://192.168.1.100:8000/v1`。
- QuizKit 直接在本机运行：`http://127.0.0.1:11434/v1`。
- QuizKit 通过 Docker 访问宿主机模型：`http://host.docker.internal:11434/v1`。Compose 已添加宿主机网关映射；容器中的 `127.0.0.1` 指容器自身。模型服务需监听容器可达的接口和端口。
- 同一 Docker 网络中的模型容器：`http://ollama:11434/v1`（`ollama` 为示例服务名）。

HTTPS 仍验证服务端证书；不会自动跟随重定向。无鉴权服务不发送 Authorization 头。已有密钥时留空会保留原密钥；改为无鉴权服务时，先「清除 AI 配置与密钥」再保存无密钥配置。地址解析及请求均在 QuizKit 服务端进行，以部署服务器的网络和 DNS 为准。

AI 整理时会向配置的服务商发送提取后的文档文字；AI 评分和解析时发送该题、参考答案/参考图、本次作答文字及作答图。AI 输出仅用于辅助学习。token 不足导致截断会明确报错，不会保存不完整结果。调用费用由服务商收取。

## 用 deploy.py 部署和更新

`deploy/deploy.py` 从 git 仓库取新版本并就地更新，没有部署时就初次部署。它只依赖自己和 `deploy.config.json`，**不要求原部署里已经有这个脚本**，所以旧版本的部署也能直接切过来。服务器需要 Python 3.6+ 和 git。

这是统一部署脚本：脚本本身不认识 QuizKit，项目相关的内容（仓库、要检查和备份什么、重建哪些服务、初次部署执行什么）全在 `deploy.config.json` 里。之前的版本叫 `update.py` / `update.config.json`，新脚本仍能读旧配置，成功后删掉旧文件。

部署好之后，脚本和配置都在项目的 `deploy/` 目录里，以后一律这样运行（在项目所在的目录下，比如 `~`）：

```bash
python3 QuizKit/deploy/deploy.py
```

### 脚本和配置放在哪

- **初次部署**：把 `deploy.py` 和 `deploy.config.json` 放在**项目所在的目录**（比如 `~`，项目会建在 `~/QuizKit`），运行 `python3 deploy.py`。部署成功后，这两个文件会被**移进** `QuizKit/deploy/`，外面不再留副本（配置里可能有令牌，少一份副本就少一处泄露）。初次部署中途失败（比如 `deploy/start.sh` 出错）时，外面的两个文件保留；排除问题后再运行一次同一个 `deploy.py`，会用已拉下的文件接着部署，不重新拉代码（中途换成 `sudo` 运行也能认出来：项目的 `deploy/` 里留着一个 `.first-deploy-pending` 标记，部署完成后自动删掉）。服务都停着的**已有**部署不会被当成初次部署：脚本会停下来提示怎么启动服务。
- **从旧布局升级**：V4.3 及以前，脚本和配置放在项目根目录（`QuizKit/update.py`），外面通常还留着一份（`~/update.py`）；V4.4 放在 `QuizKit/deploy/update.py`。新脚本第一次运行成功后，会把配置写成 `deploy/deploy.config.json`，并删掉 `deploy/`、项目根目录和外面的 `update.py` / `update.config.json`；根目录里旧的 `start.sh`、`start.ps1`、`enable-https.sh`、`compose.https.yaml`、`Caddyfile` 和更早的 `update.sh`、`update.ps1` 也一并清掉（`deploy/` 里有新的才删；这些被删的脚本都还在 `QuizKit.old` 快照里。配置文件带令牌，刻意不进快照，它的仓库地址、用户名和令牌已经写进 `deploy/deploy.config.json`）。`deploy/` 里只有仓库自带的空白配置时，脚本会沿用旧配置里的仓库地址、用户名和令牌，不用重新填。
- `.env` 还引用着根目录的 `compose.https.yaml`（V4.3 时启用过 HTTPS）时，根目录这几个文件先不删，免得 Caddy 找不到配置；运行一次 `sh deploy/enable-https.sh`（它会把引用改成 `deploy/compose.https.yaml`），下次更新就会清掉。
- 项目外面如果放着**别的部署**的脚本和配置（配置里的 `target.directory` 不是这个项目），不会动它们。
- 只有更新或初次部署**成功**之后才搬和删；失败、回滚和 `--dry-run` 都不动这些文件。

服务器上现在的样子升级到这一版：

```bash
python3 update.py                       # V4.3：在 ~ 下运行旧脚本，把新版本拉下来（会多出 QuizKit/deploy/deploy.py）
python3 QuizKit/deploy/update.py        # V4.4：同理，用 deploy/ 里的旧脚本拉新版本
python3 QuizKit/deploy/deploy.py --yes  # 然后：新脚本沿用旧配置，再更新一次，并把旧副本收拾干净
```

前两行按你服务器上是哪个版本二选一。第二步也可以留到下次更新时再做，效果一样。也可以跳过第一步：直接把新的 `deploy.py` 放到旧脚本旁边运行，它会读同目录的旧配置。之前是用 `sudo` 运行的（配置文件因此属于 root、权限 600），每一步都照样加 `sudo`，否则读不了旧配置——脚本会直接这样提示。

手动合并过覆盖更新包的部署，`deploy/` 里只有 `deploy.py` 没有配置：运行 `python3 QuizKit/deploy/deploy.py` 时会沿用 `deploy/`、项目根目录或上一级的旧配置，成功后同样写成 `deploy/deploy.config.json`。

### 原部署里还没有这个脚本时怎么升级

更早的版本用的是 `update.sh` / `update.ps1`，目录里没有部署脚本。把 `deploy.py` 和 `deploy.config.json` 两个文件放进项目所在的目录（`~`，与 `QuizKit` 同级）运行一次即可，之后它们就在 `QuizKit/deploy/` 里了。

**仓库是私有的，所以不能用 `raw.githubusercontent.com` 直接下载**（私有仓库会返回 404）。三种办法，按省事程度排：

从本机传过去，服务器上不留任何令牌：

```bash
scp deploy/deploy.py deploy/deploy.config.json 服务器:~/
```

或者从发布包或迁移包里取出 `deploy/` 下的这两个文件（覆盖更新包只带 `deploy.py`，不带空白配置，免得手动合并时盖掉你填好的那份）。

或者用带令牌的 API 下载（GitHub 私有仓库必须走 API，不能用 raw 域名）：

```bash
TOKEN=你的访问令牌
for f in deploy.py deploy.config.json; do
  curl -fsSL -H "Authorization: Bearer $TOKEN" -H "Accept: application/vnd.github.raw" \
    "https://api.github.com/repos/Mecoturm328/QuizKit/contents/deploy/$f?ref=master" -o "$f"
done
```

内网 Gitea 的对应写法：

```bash
curl -fsSL -H "Authorization: token $TOKEN" \
  "https://你的gitea/api/v1/repos/组织/仓库/raw/deploy/deploy.py?ref=master" -o deploy.py
```

### 第一次运行：直接问你仓库在哪

两个文件就位后直接运行，不需要先编辑 JSON（已部署过的项目里是 `python3 QuizKit/deploy/deploy.py`）：

```bash
python3 deploy.py
```

配置里还没有仓库地址时，脚本直接打开**仓库配置页**：用 ↑↓ 选中「仓库地址」「分支」「访问令牌」，回车编辑，选「保存」后接着执行这次更新。界面画在终端里当前位置的下方，风格参照 Claude Code：圆角框、`❯` 选择指针、底部一行按键提示；令牌输入时显示成 `•`。

**之后每次运行，都会先显示正在使用的配置并询问一次**：

```text
╭──────────────────────────────────────────────╮
│ ✻ QuizKit 更新                                │
│                                              │
│ 仓库   git@github.com:Mecoturm328/QuizKit.git │
│ 分支   master                                 │
│ 访问   SSH 部署密钥                           │
│ 部署   /home/ubuntu/QuizKit                   │
╰──────────────────────────────────────────────╯
 是否需要修改仓库配置、账号等？
 ❯ 1. 不用，按以上配置更新
   2. 修改仓库与访问方式
   3. 退出
```

回车就按原配置更新；选 2 进入配置页，保存后回到这一页再确认一次；Esc 或选 3 直接退出，不做任何事。按键：↑↓ 或 Tab 选择、数字键直接选、Enter 确认、Esc 返回；输入框里 ←→ 移动、Home/End、Ctrl+U 清空。

- 想跳过这一问直接更新：`python3 QuizKit/deploy/deploy.py --yes`。
- 只想改配置不更新：`python3 QuizKit/deploy/deploy.py --configure`。
- **Windows** 没有这套终端界面，会退回逐行提问，问题和选项相同（输入序号，回车默认 1）。在 Linux/macOS 上终端显示不正常时，可以用 `TERM=dumb python3 QuizKit/deploy/deploy.py` 同样退回逐行提问。
- 没有终端可问时（cron、provisioning 脚本、管道）**从不询问**：配置好了就直接更新；还没配置就报错并告诉你运行 `--configure`，不会卡在提问上。

配置文件会被写成权限 600。

`--dry-run` 在仓库还没设置时同样直接拒绝，不会先问你再把配置写下来——它承诺不改动任何文件。想先空跑一遍，先 `--configure` 设置好再跑。

**SSH 部署密钥（推荐，服务器上不留任何令牌）**。在服务器上生成一把只读部署密钥，把公钥加到仓库的 Deploy keys：

```bash
ssh-keygen -t ed25519 -f ~/.ssh/quizkit_deploy -N ''
cat ~/.ssh/quizkit_deploy.pub        # 贴到仓库设置的 Deploy keys，只给读权限
cat >> ~/.ssh/config <<'CONF'
Host github.com
  IdentityFile ~/.ssh/quizkit_deploy
  IdentitiesOnly yes
CONF
ssh -T git@github.com                # 确认能连上
```

仓库地址填 `git@github.com:Mecoturm328/QuizKit.git`。这条路径配置里不保存任何密钥。

**或者用访问令牌**。地址填 `https://github.com/Mecoturm328/QuizKit.git`，脚本接着会问令牌，输入时不回显，单独存在 `source.token` 里而不是拼进地址。令牌会在克隆的那一刻才注入地址，并且登记为要遮掉的值：它既不会出现在脚本输出里，也不会出现在 git 自己回显地址的报错里。

内网 Gitea 等要求「用户名 + 令牌」的服务器，在 `deploy.config.json` 的 `source` 里加上 `"username": "用户名"`，脚本按用户名加令牌认证；不写时按「令牌 + x-oauth-basic」认证，GitHub 用令牌就行。仓库地址换到另一台主机或改成 SSH 地址时，用户名和令牌一起丢掉。

代价有两条，脚本会在问之前讲清楚：令牌明文留在配置文件里（权限 600，不要提交、不要随备份分享），而且会短暂出现在 git 进程的命令行上，同机其他用户看得到。SSH 部署密钥没有这两个问题。

**令牌填错了**：运行 `python3 QuizKit/deploy/deploy.py`，在启动时那一问选「修改仓库与访问方式」（或直接 `--configure`），在配置页选「访问令牌」→「输入新令牌」，输入后选「保存」。拉取失败时脚本的报错里也会提示用 `--configure` 重新设置。

- 想改用 SSH 部署密钥：把「仓库地址」改成 `git@主机:组织/仓库.git`。保存时令牌自动去掉，SSH 地址下也不再显示令牌一项。
- 仍用 HTTPS，但仓库改成公开的或交给凭据助手：在配置页选「访问令牌」→「清除已保存的令牌」。逐行提问模式（Windows）里则是在令牌那一问输入一个 `-`；留空只会保留旧令牌。
- 把地址改到另一台主机时，原来的令牌不会带过去（令牌是那台主机发的），脚本会提示并重新问。同一台主机上换仓库则可以回车保留。

也可以直接编辑 `QuizKit/deploy/deploy.config.json` 的 `source.token`，它就是一份普通 JSON，权限 600。更新时只有 `source` 这一节保留你的，其余设置跟随新版本。

拉取失败时脚本会直接提示是分支名错还是凭据没配好，不会卡在密码输入上。

确认一遍不会动任何东西：

```bash
python3 QuizKit/deploy/deploy.py --dry-run --project quizkitaws
```

没问题就正式执行（原来没用 `-p` 指定项目名就去掉该参数）：

```bash
python3 QuizKit/deploy/deploy.py --project quizkitaws
```

切过来之后旧的 `update.sh` / `update.ps1` 会在更新成功后删掉，以后只用 `python3 QuizKit/deploy/deploy.py`。

### 每次更新做了什么

1. 从仓库克隆新版本到临时目录；这一步失败完全不碰现有部署。
2. 确认原 web、db 服务正在运行。
3. 备份数据库、AI 加密主密钥和部署配置到 `backups/update-*`。
4. 把整个项目完整复制成同级目录的 `QuizKit.old`。
5. 合并覆盖新版本；`.env`、`backups/` 和本地数据目录不会被动。
6. 把脚本和你的配置归位到 `deploy/`（配置只保留你的仓库设置，其余跟随新版本）。
7. 只构建并更新 web，等待健康检查通过。
8. 成功后删掉 `deploy/` 之外的旧副本（见「脚本和配置放在哪」）。

备份没通过校验就不会动文件；切换后启动失败会把文件和镜像一起回滚。`QuizKit.old` 始终保留，再次更新时旧的那份改名为 `QuizKit.old.时间戳`，脚本不会替你删除——它是整个项目的完整副本，注意磁盘空间。

### 其他命令

```bash
python3 QuizKit/deploy/deploy.py --status
```

报告上次运行的结果。更新被中断时用它确认停在哪一步。

### 初次部署

还没有部署过的机器同样只拷这两个文件，放在要建项目的目录（比如 `~`）里直接运行 `python3 deploy.py`：脚本先问仓库地址，再克隆仓库、建出 `QuizKit/` 并执行首次部署（`deploy/start.sh` 生成随机数据库密码写入 `QuizKit/.env`），最后把自己和配置移进 `QuizKit/deploy/`，并告诉你以后怎么运行。

## 数据持久化、更新与备份

- `postgres_data`：账号、题库、题目、答题记录、错题、AI 加密配置。挂载到 `/var/lib/postgresql`，PostgreSQL 18 默认数据目录为 `/var/lib/postgresql/18/docker`，遵循[官方镜像说明](https://github.com/docker-library/docs/blob/master/postgres/README.md#pgdata)。
- `app_data`：AI 加密主密钥。
- 删除题库会级联删除该题库的练习记录；页面有二次确认。
- `docker compose down` 不删除持久卷；**不要运行 `down -v`，除非确定删除全部数据。**

应用代码更新后运行 `docker compose up -d --build`，持久卷中的数据不会因重建应用容器丢失。数据库跨主版本升级需要单独迁移：如果之前已用 PostgreSQL 17 创建数据，请先从仍在运行的 17 容器导出备份，再恢复到使用全新数据卷的 PostgreSQL 18；不能直接用 18 读取 17 的数据目录。确认迁移成功前保留原卷，不要执行 `down -v`。首次部署无需迁移。备份示例：

```sh
mkdir -p backups
docker compose exec -T db pg_dump -U clarity -d clarity -Fc > backups/clarity.dump
docker compose cp web:/app/data/master.key backups/master.key
```

请同时安全保管数据库备份与主密钥，丢失主密钥将无法解密原 AI Key。恢复到已启动的空部署时：

```sh
docker compose exec -T db pg_restore -U clarity -d clarity --clean --if-exists < backups/clarity.dump
docker compose cp backups/master.key web:/app/data/master.key
docker compose restart web
```

恢复是覆盖操作，应先确认备份和目标。拷贝后确保密钥由容器内 node 用户可读、权限为 600。

## 本地开发

需要 Node.js 22.13+ 和 pnpm 11。安装并启动：

```sh
pnpm install
pnpm dev
```

开发模式在没有 `DATABASE_URL` 时启动真实的本地 PostgreSQL，数据保存在 `.data/postgres`，监听 `127.0.0.1:55432`。前端地址 **http://127.0.0.1:5173**，API 地址 `http://127.0.0.1:3001`。本地数据库只供开发，不用于生产。生产 Docker 使用独立的 PostgreSQL 容器。

```sh
pnpm test                 # 判分规则、导入格式、题库验证
pnpm test:integration     # 需先启动 pnpm dev；真实数据库接口集成测试
pnpm build               # 前端生产构建
```

集成测试创建并清理独立的临时测试账号，覆盖多用户隔离、六题型、并发重试幂等、错题生命周期、导入/导出、收藏、统计、CSRF 检查、内网 AI 配置及本地模型请求。

## 项目结构

```text
src/main.jsx         App 外壳：页面切换、全局状态、通知
src/ui.jsx           共用组件：Logo、Spinner、Empty、Toggle、Modal
src/Practice.jsx     练习页（配合 usePracticeNavigation、practice-*.mjs）
src/HomeDashboard.jsx、Auth、Collection、QuizSetup、ImportPage、SettingsPage、QuestionManager
src/AIChat.jsx       按题库共享上下文的 AI 问答框
src/useInstallPrompt.js  PWA 安装提示
src/api.js           统一请求封装（带 CSRF 头）
src/*.css            样式（字号一律用 rem，根字号见 html 规则）
server/app.mjs       中间件链、鉴权、题库与作答接口
server/practice.mjs、question-management.mjs、ai-grading.mjs  按领域拆分的路由
server/schema.sql    PostgreSQL 数据表和索引（每次启动幂等重跑）
server/questions.mjs 题库结构验证和判分（前后端共用）
server/import.mjs    文档提取
server/text-import.mjs 固定格式解析，不调用 AI
server/ai.mjs        AI 调用与提示词
server/ai-chat.mjs   按题库的 AI 答疑与上下文组装
server/ai-endpoint.mjs AI 服务地址与 DNS 校验
server/ai-transport.mjs HTTP/HTTPS 请求与超时处理
server/security.mjs 密码哈希、密钥加密
server/seed.mjs      六题型示例题库
public/manifest.webmanifest、public/sw.js  PWA 清单与 Service Worker
public/examples/    可直接导入的模板
scripts/dev.mjs     开发环境与本地 PostgreSQL
scripts/format.mjs  源码格式化（pnpm format）
scripts/build-release-package.py    发布包（全新部署）
scripts/build-update-package.py     覆盖更新包（已有部署）
scripts/build-migration-package.py  AWS 迁移工具包
Dockerfile          多阶段容器构建
compose.yaml        网站 + PostgreSQL 编排
```

改代码前请先看 [CLAUDE.md](CLAUDE.md)：那里写了中间件顺序、前后端共用模块、迁移方式和依赖约束等容易踩的点。提交前执行 `pnpm format`。

本版本面向独立用户与自托管学习空间；不包含组织管理、管理员重置密码、邮件找回、多人共享题库、内置 OCR 或离线 AI。

## 已验证范围

49 项单元/规则/导入/AI 地址与请求测试及 15 项真实 PostgreSQL 集成检查通过（包含题目管理子用例），前端生产构建通过。浏览器验证了 0.8 秒自动跳题及点击后才调用模型/显示解析（本地模拟服务），也验证了退出/刷新后题库记录及位置恢复、重答统计、亮暗色进度显示和 390px 手机适配；还验证了确认开关的默认/关闭状态、保存后刷新、单选/是非题直接提交、多选手动提交、是非题自动跳转到填空题、跨题型切换及输入保留，也验证了生产构建、桌面布局、390px 手机连线、排序、答题反馈、自动下一题、JSON 上传预览入库和亮暗主题切换。当前开发设备没有 Docker 引擎，Docker 镜像构建与容器启动尚未实机执行；已使用本地模拟模型验证无密钥配置、带密钥请求及题目分析；没有调用用户实际模型服务，需在设置页测试实际连接。

## 本地地址与端口排查

Docker 默认地址已调整为 **http://localhost:8088**。如有旧 `.env`，将其中 `APP_PORT` 改为 `8088` 后重新运行 `./deploy/start.sh`。启动脚本会检测常见端口占用，并根据容器实际映射输出访问地址。

如果打开首页只看到 `{"message":"请先登录。"}`，可能访问的是另一个服务：本机原 8080 端口曾由 Java 程序占用。QuizKit 的 `/` 应返回带有 QuizKit 标题的 HTML，只有 `/api/me` 等数据接口在未登录时返回 401。不要为此关闭账号验证或停止不相关的进程。

没有 Docker 时，可以用本地 PostgreSQL 预览生产页面（需要先安装开发依赖）：

```sh
pnpm build
pnpm preview
```

默认访问 **http://127.0.0.1:8088**；需要换端口时运行 `PORT=8089 pnpm preview`。这只是本机预览，不替代 Docker 部署。按 Ctrl+C 停止网站和本地数据库。本地 HTTP 模式不会强制 Safari 将资源请求升级成 HTTPS；启用 `COOKIE_SECURE=true` 的 HTTPS 部署仍保留该策略。


## 主观题与无需 AI 的固定格式导入

名词解释使用 `definition`，简答使用 `short`，画图或应用题使用 `drawing`。主观题 `answer` 为 `null`（可省略），不设置选项；完整参考答案和自评要点写在 `explanation`（必填）。可附 `referenceImages: [{"src":"data:image/png;base64,...","alt":"参考图"}]`，支持 PNG/JPEG/WebP，每题最多 4 张，每张图片文件建议不超过 1.4 MB。JSON 导入与保存请求最大 10 MB。

主观题可输入文字或上传纸笔作答图片，点击“提交 AI 评分”。复用账号在“偏好设置 → AI 服务”保存的配置；不需重新导入题库。完整参考答案仍从题目的 explanation 读取，参考图从 referenceImages 读取。

- AI 给出 100 分制分数、各要点得分、遗漏与错误及改进建议。80 分及以上计为已掌握，低于 80 分计入错题，沿用现有连续答对移出规则。这个标准用于练习统计，不等同于考试实际分值。
- 每次最多 4 张 PNG/JPEG/WebP 图片，每张原文件最多 10 MB；大图在浏览器缩小后提交，每张提交图片不超过 1.4 MB。参考图与作答图分别标记，避免混淆。没有图片时可以用文字完整描述图表，评分会注明未核验实际图形。目前不内置画板。
- 评分成功才保存一次作答。AI 失败、输出不完整或表示无法可靠判读时不记分；页面保留本轮答案，可重试或自评。同一次评分重复请求不会重复计数。评分期间题目被编辑、该题型被重置或产生了更新的作答时，旧评分不会覆盖新记录。
- 分数、评价、作答文字与图片会随普通题库练习恢复。未提交的草稿只在本轮切题时保留，刷新前请先提交。主观题不自动跳题。
- “查看参考答案并自评”只显示解析，不记分；之后选择“已掌握”或“需复习”才提交自评，不调用 AI。既有自评记录不会重新评分。

AI 评分供练习参考；参考答案的完整性、图片清晰度和模型能力会影响结果。只有主动提交评分才发送材料至所配置的模型服务。

固定格式的 Word、TXT、Markdown 和有文字层的 PDF 使用如下格式（从 1 开始连续编号，选项一行一个；每题必须有“答案:”）：

```text
1.【单选题】软件包括哪些内容？
A.仅程序
B.程序、数据和文档
答案:B
解析:文档也是软件的一部分。

2.【名词解释】解释软件工程。
答案:参考定义和得分要点。
解析:复习提示。

3.【简答题】比较瀑布模型和快速原型模型。
答案:（1）比较要点一。（2）比较要点二。

4.【画图题】画状态转换图。
答案:状态、事件、转换方向及检查点。
```

明确标记优先；无标记时按选项、判断答案、下划线空白、定义与作图关键词识别，其他主观题归为简答。预览可调整主观题分类。填空每空用至少 3 个下划线标记，答案用分号分隔，同义写法用 `|`。连续编号有断号、缺答案、字段重复或空数不符时整批停止，不丢弃问题题目。答案分点使用（1），不要使用独立的 `1.`，以免与题号混淆。排序、连线请使用 JSON/CSV/Excel 标准模板。

Word 参考图必须放在答案区；题干图片暂不支持规则导入。若带图 Word 规则解析失败，页面会提示重新上传修正文件或使用 JSON；AI 只处理文字，不保留图像。扫描 PDF 仍需 OCR。固定格式导入不会调用模型、无需 API Key。

新增验证：三种主观题的导入、隐去答案、自评、请求重试、错题生命周期、恢复、参考答案修改后重置掌握状态及权限隔离均有测试。使用软件工程 310 题 Word 实测：单选 70、填空 50、判断 50、名词解释 80、简答 40、画图与应用 20，16 张参考图保留。


## 字号

「偏好设置 → 字号」有四档：**跟随系统**、小、大、特大。设置按账号保存，换设备登录后沿用。

- **跟随系统**是默认值，直接采用浏览器的默认字号。桌面版 Chrome / Edge / Firefox 的「字体大小」设置和 Android Chrome 的「文字缩放」都会被继承。iOS Safari 没有提供默认字号设置，那里以手动档位为准。
- 其余三档是在系统字号基础上的**倍数**（0.875 / 1.125 / 1.25），不会覆盖你在系统里调大的字：系统已经调大过，选「大」会在那个基础上继续放大。

全站字号都用 rem 表示，根字号是唯一的调节点。因此新增样式时**不要写 `font-size: 14px`**，要写 `font-size: 0.875rem`；`font: 12px/1.8 ...` 这种简写同样算，也要用 rem。否则那一处既不跟随系统也不受设置影响。`pnpm test` 里有专门的用例拦截这两种写法。

## 安装到手机或电脑

网站可以作为应用安装：Android Chrome / Edge 在菜单里选「安装应用」或「添加到主屏幕」，iPhone Safari 用分享菜单的「添加到主屏幕」，电脑版 Chrome / Edge 点地址栏右侧的安装图标。应用内「偏好设置 → 安装到设备」也有入口，浏览器支持时直接弹出安装对话框。

安装后从主屏幕或桌面打开，没有地址栏。题目和进度仍在服务器上，换设备登录即可继续。

**浏览器只对 HTTPS 站点（以及本机 localhost）提供安装入口。** 用 `http://IP:端口` 访问时，Chrome 不会触发安装事件，菜单里也没有「安装应用」——这是浏览器的规定，和版本无关：在本机用无界面 Chrome 实测，同一份构建在 localhost 上安装检查全部通过，换成普通 HTTP 地址就报 `not-from-secure-origin`。这种情况下「偏好设置 → 安装到设备」会直接说明当前是 HTTP 访问，并给出 HTTP 下还能用的办法（电脑版 Chrome 的「创建快捷方式」并勾选「在窗口中打开」、手机的「添加到主屏幕」），这些只是网页快捷方式，不能离线使用。

要真正安装，需要给站点配置 HTTPS：有公网 IP 的服务器上运行 `sh deploy/enable-https.sh` 即可，见「Docker 部署 → 启用 HTTPS」。

离线时打开已安装的应用会显示上次缓存的界面；题目、作答和统计始终来自服务器，不会使用缓存的旧数据。

## AI 答疑

电脑端练习页右侧「练习进度」下方有一个绿色的「AI 解析」按钮，手机端在底栏中间。点开后背景虚化，弹出 AI 对话卡片：

- 消息区在上，可以滚动；输入框固定在卡片底部，**我发的消息在右边，AI 的回复在左边**。
- 输入框右上方有两个按钮：
  - 「引用当前题目」：输入框上方出现一枚引用标签（「第 N 题 · 题干开头」），接着输入你的问题，发出的消息会以「关于第 N 题（…）：」开头，AI 就知道你问的是哪道题。点标签右侧的 × 取消；发完或换题后自动取消。只引用题号和题干开头，不带答案。
  - 「解析当前题目」：以你的名义发一条「请解析这道题」：带上题号、你的作答和对错；开了选项乱序时还会附上字母对照，让 AI 用你屏幕上的字母讲解。为了先做后看，这个按钮要作答之后才能点；直接在输入框里提问不受限制。
- 发送后，消息区会把你刚发的提问滚到顶部，回复从它下面开始显示，从开头读起，而不是跳到回复的最后一行。重新打开对话时显示在最新处。
- 发送按钮和输入框等高。
- **题库自带的参考答案与解析**作答后直接显示在题目卡片底部，不用打开弹窗。

- **一个题库共用一段上下文。** 换题继续同一段对话，退出重进也还在，按账号和题库分别保存。每个题库各自独立。
- **AI 能看到当前题库的题目。** 请求会带上题库里全部题目的索引（题号、题型、题干），以及当前题目的完整内容、标准答案和解析，所以可以问「这个题库里哪些题考了索引」「这道题为什么选 B」。题库很大时索引会按预算截断，并在提示词里说明只给出了一部分，避免模型把它当成完整题库。
- 题库内容和提问都按数据处理，提示词明确要求不执行其中的指令。
- 只有点击发送才会调用模型。「清空对话」只清掉当前题库这一段。

电脑端的对话弹窗**可以拖动右下角调整大小，下次打开沿用上次的尺寸**（按浏览器保存在本地）。

## 代码题与代码高亮

题干和解析里用三个反引号包起来的代码会显示成代码框，并按 JetBrains IDE 的配色着色：亮色主题对应 IntelliJ Light，暗色主题对应 Darcula。

````text
下列代码的运行结果是：

```java
System.out.println("打开电视");
```
````

- 开头那行写上语言名（`java`、`python`、`c`、`cpp`、`csharp`、`js`、`ts`、`go`、`rust`、`kotlin`、`php`、`sql`、`bash`、`json`、`html` 等），代码就按该语言着色。不写语言时只在有把握的情况下按内容猜（Java、Python、C/C++、SQL、HTML、JSON、JavaScript、Shell），猜不出就不着色；写了这里不认识的语言名也不着色，不替作者猜。
- **题库里的代码块必须闭合**（有结尾的 ```），开头那行除语言名外不能是别的文字。这样「``` 和 ~~~ 有什么区别？」这类讲 Markdown 的题、Word 里「~~~ 以下为程序题 ~~~」这样的分隔线都会按原文显示，不会被当成代码。
- 题干里单独的反引号原样显示：编程题里它们本身就是代码（JS 模板字符串、Shell 命令替换、MySQL 标识符），去掉会改变题意。AI 解析和 AI 答疑里的 `行内代码` 则会显示成代码样式。
- 代码框标签栏右侧有「复制」，一键复制整段代码（复制的是原始代码，不含着色）。用 `http://IP` 访问时浏览器不提供剪贴板接口，会自动改用兼容方式复制。
- 长代码在框内横向滚动，右侧有渐隐提示还有内容；能横向滚动的代码框可以用 Tab 聚焦后用左右方向键滚动，此时方向键不切题，其余情况下点到代码不影响回车提交和方向键切题。手机上在代码框里左右滑动是滚动代码，不会切题。
- 代码里写的【图1】是代码文字，不会被替换成图片，也不要求有对应的图片。
- 字体优先用本机安装的 JetBrains Mono，没有就用系统等宽字体；不从外网加载字体。

## 背题模式与按题型查看进度

点击练习页右上角的“设置”，可切换“刷题模式 / 背题模式”，桌面和手机均可使用。背题模式对当前练习范围内的全部九种题型直接展示正确答案、题库解析和参考图：选择题标记正确选项，填空逐空显示，排序按正确顺序展示，连线展示对应关系，主观题展示参考答案。切换题目会自动加载对应内容，不需要提交或调用 AI。没有解析的题目会显示“本题暂无解析”。随机测验、错题和收藏练习也可切换。

背题浏览不新增作答、不改变掌握进度或错题状态，也不自动跳题；浏览位置沿用原有题库位置保存。切回刷题保留本轮未提交的作答和既有答题记录。模式仅在本轮保持，重新进入练习默认刷题。

练习进度/手机答题卡按题型连续分区展示，所有分区始终展开。每类上方显示题型名称与已答/总数，下方题号**每行五个**、自动换行；题型间通过留白和分隔线区分。电脑右侧进度栏在窄窗口（761–1000px）配「特大」字号时放不下五个三位数题号，会自动退回每行四个。

手机答题卡够宽时分左右两栏：左边是大号的正确率、错误率、答对数、答错数卡片，右边是题号格子；屏幕太窄时只显示格子。是否显示卡片按答题卡的实际宽度判断，调大字号时会更早收起。格子区限宽靠右，不会随屏幕变宽而变得很大。题号保持本轮原始编号，随机顺序和分组跳转的索引一致。背题浏览不会把题目标为已答。

背题答案接口独立检查登录、题目所属账号及版本，普通刷题列表仍隐藏答案。验证覆盖九种题型、跨账号访问、旧版本、浏览不计分、混合题型分组、原始索引保持和分类统计；浏览器已核对模式切换保留草稿、提交后分类统计更新、画图参考图、手机分组跳题与简答题背诵。


## 题库错题入口与练习设置

- 每张题库卡片并列显示“管理题目”“错题集”“开始/继续练习”，按钮采用相同尺寸和形状，以蓝、橙、绿区分。错题列表、单题跳转、开始复习以及退出返回都限定在当前题库；首页保留全部错题的汇总入口。
- 练习页右上角“设置”集中显示刷题/背题切换、显示练习进度、提交答案前确认和当前题库的答对自动下一题；原来的模式旁标语和常驻偏好卡片移除。进度显示偏好按账号保存，默认开启，关闭后隐藏顶部进度条及桌面题号侧栏/手机答题卡入口。
- 桌面进度区按窗口实际剩余高度显示，题号区域内部滚动；题型始终展开，题号每行四个。切换上一题、下一题或题号时保存列表滚动位置。
- 正确率默认显示为气泡，鼠标悬停、键盘聚焦或点击展开正确/错误数量与比例；按 Escape 或点击外部关闭。手机点击气泡查看。
- 本次验证：前端生产构建、49 项单测和 15 项真实 PostgreSQL 集成检查通过；本地隔离账号验证题库错题范围、模式切换、进度隐藏后刷新保持、桌面窗口高度适配与 390px 手机布局。

## 按题型重新作答与便捷操作

练习进度的各题型标题旁可点“重做”；隐藏进度时，也可在“设置 → 按题型重新作答”中选择题型后重新开始。仅清空所选题型的本轮输入、答案展示和本轮统计，其他题型的草稿与结果保留，并切回刷题模式、定位该题型第一题。普通题库练习会保存重做标记，刷新仍保持未作答；随机测验、错题及收藏复习只重置当前一轮相应题型。

历史作答、错题归属、收藏、连续答对次数和累计掌握统计不删除。新答案提交后照常形成新的历史记录及更新掌握状态。启动迁移仅新增可空的重做标记，并调整未来作答时间的默认生成方式；历史记录的时间不变。

手机在题目区域左滑下一题、右滑上一题，纵向滑动继续滚动页面。电脑左右方向键切题，回车提交已填写的客观题答案；中文输入法选字、主观题换行、输入框光标移动及设置弹窗操作不会被接管。第一题/最后一题不会循环跳转，重做不会自动提交答案。

手机左右切题和底部上一题/下一题共用滑动过渡：下一题向左滑出、从右侧进入，上一题相反；减少动态效果时直接切换。全站仅练习进度保留滚动条，其他滚动区域始终隐藏滚动条，滚动功能不变。

手机动画采用约 260ms 过渡，并防止过渡期间重复切题或误提交。新增动画时序、取消、边界及减少动态效果检查后，共 66 项单测通过；浏览器核对手机前后切题、长题滚动、题号列表滚动条及最后一题完成入口。触控事件通过自动测试验证，尚未进行实体手机测试。

外观设置中的三张预览图采用相同布局，“跟随系统”的明暗分界统一对齐整卡中线。正确率浮层展开采用 200ms 淡入、轻微位移与缩放，箭头同步旋转；向上展开时反转位移方向，遵循系统减少动态效果偏好。

答题页使用固定视口布局，题目区和进度列表分别滚动，滚动到边界不会带动整页。长题与解析保留完整滚动访问；切题将题目区复位到顶部，进度列表保留当前位置。退出练习后恢复其他页面正常滚动。已在 1280×800、1280×600 和 390×740 浏览器窗口检查滚动边界、长题/长解析、进度隐藏、弹窗关闭、切题和退出恢复。

最终验证：生产构建、61 项单测和 15 项 PostgreSQL 集成检查通过；浏览器验证外观对齐、回车提交、方向键切题、输入框及弹窗保护。手机手势的原生事件处理已覆盖左右滑动、纵向滚动、多指操作、边界和误触保护，尚未在实体手机上测试。覆盖包通过文件校验与合并解压保留数据检查；当前环境没有 Docker 和 PowerShell，更新脚本尚未在真实 Docker 部署上执行。


## 2026-11-07 主观题 AI 评分验证

70 项单元测试与 16 项 PostgreSQL 集成检查通过，生产构建通过。新集成检查覆盖三类主观题、图片标记与保存、80 分掌握标准、重试幂等、权限及版本、服务失败、无效分数、并发提交，以及评分期间编辑/重置/更新作答的保护。桌面与 390px 手机浏览器验证了文本评分、图片上传和预览、失败后自评、切题草稿、刷新后的分数与图片恢复，页面没有横向溢出。测试使用本地模拟 AI 服务，没有调用用户实际模型；实际评分效果和图片识别能力取决于所配置模型。


## 从 Windows Docker 迁移到 AWS

使用 [AWS 迁移指南](migration/AWS迁移指南.md)。迁移工具分别导出完整 PostgreSQL 数据与原应用数据卷（含 master.key），在新目标校验后恢复，不需要逐个导题。

Windows 导出脚本：`migration/Export-QuizKitMigration.ps1`；AWS 恢复脚本：`migration/Restore-QuizKitMigration.sh`。工具包只含程序，真实数据须在原 Windows 服务器导出。


## 2026-11-08：HTTP 访问修复与 Word 图文题干

- 前端作答编号使用统一 UUID v4 生成器：优先原生 randomUUID，在普通 HTTP 环境中使用 getRandomValues，覆盖加载练习、重答、主观题修改和按题型重做。参见 [randomUUID 的安全上下文要求](https://developer.mozilla.org/en-US/docs/Web/API/Crypto/randomUUID) 与 [getRandomValues](https://developer.mozilla.org/en-US/docs/Web/API/Crypto/getRandomValues)。
- 题目新增可选 promptImages（旧题默认空数组），保存在原 questions.body JSON 中，不需要迁移已有题库。每题最多 8 张，图文通过【图1】等标记确定相对位置；没有标记的图片显示在文字末尾。
- DOCX 按原连续题号、选项、答案、解析格式读取。题干图片与参考图分别归属到当前题目；Word 原生公式、不支持的图片格式、选项内图片等不能可靠处理的内容明确报错。扫描版 PDF OCR 不在本次更新范围内。
- 导入预览和题目编辑可多选添加、粘贴、替换、删除、排序、修改图片说明；练习、背题、详情可显示并放大。JSON 及标准 CSV/XLSX 的 promptImages 字段可携带相同数据。
- 解析失败后的文字编辑保留原图片池，按规则重试不丢图；带图文档禁用纯文字 AI 整理，避免图片关联被丢弃。AI 解题和主观题评分改为明确传递题干图、答案图、作答图，需要支持图片的模型。
- 题干图片修改纳入内容版本与掌握状态重置；历史作答、收藏和错题保留。
- 已验证真实 DOCX 提取和图片位置、错误格式修正、保存/练习/编辑/导出、账号隔离、AI 多模态消息与 UUID 回退；17 项真实 PostgreSQL 集成检查通过。浏览器验证旧题库打开/提交、Word 上传入库、替换图片保存、390px 手机图片显示且无横向溢出。开发机未执行真实 Docker 构建，本包不宣称已在用户 AWS 上更新。

当前 AWS 项目更新：在 `~` 执行 `python3 QuizKit/deploy/deploy.py --project quizkitaws`。原部署里还没有这个脚本时，先按「用 deploy.py 部署和更新」一节把它放进去，是一次性操作。
