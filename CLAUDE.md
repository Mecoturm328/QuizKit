# QuizKit 开发说明

面向改这个仓库的人。部署和功能说明在 [README.md](README.md)，这里只写架构、约定和容易踩的坑。

## 技术栈

React 19 + Vite 7 前端，Express 5 + PostgreSQL 18 后端，全部 ESM，无 ORM、无前端路由库、无状态管理库。校验统一用 zod 4。测试用 Node 内置 `node --test`。

## 运行

需要 Node 22.13+ 和 pnpm 11。

```sh
pnpm install
pnpm dev
```

`pnpm dev` 在没有 `DATABASE_URL` 时用 `embedded-postgres` 起一个真实的本地 PostgreSQL（`127.0.0.1:55432`，数据在 `.data/postgres`），再起 API（3001）和 Vite（5173）。Vite 把 `/api` 代理到 API。

```sh
pnpm test              # 单元测试，不需要数据库
pnpm test:integration  # 需要先 pnpm dev；打真实数据库
pnpm build             # 前端生产构建
pnpm format            # 格式化源码
pnpm format:check      # 只检查，不改文件
```

集成测试默认打 `http://127.0.0.1:3001`，可用 `TEST_ORIGIN` 指向别处。它会自建并清理独立的临时账号。

两个容易误判成回归的点：

- **连着跑几轮集成测试会撞上限流。** 注册接口是每 IP 15 分钟 30 次，一轮测试要注册十几个账号，跑第三轮就会全部收到 429，表现为所有用例在几十毫秒内一起失败。限流器是进程内存储，重启 API 进程即可清零。
- **`tests/migration.integration.mjs` 不能和其他集成测试一起跑。** 它会导出并恢复数据库，而 `node --test` 默认并行执行文件，混在一起会让别的用例连不上数据。所以 `test:integration` 和 `test:migration` 是分开的两个脚本，照着用就行。

## 单进程架构

生产只有一个 Express 进程，既提供 `/api/*`，也托管构建后的 `dist/`。`server/index.mjs` 启动时先 `loadMasterKey()` 再 `migrate()`，然后监听。

`server/app.mjs` 的中间件顺序是有意义的，改动时注意：

1. helmet 设 CSP。
2. `/api` 上的 CSRF 检查：非 GET/HEAD/OPTIONS 的请求必须带 `X-Requested-With: clarity`，否则 403。前端的 `src/api.js` 统一加这个头，绕过它发请求会被拒。
3. 注册、登录（带限流），这两个在鉴权之前。
4. 鉴权：Cookie `clarity_session` 的值做 SHA-256 后查 `sessions` 表，命中才放行并挂 `req.user`。
5. 业务路由。所有查询都带 `user_id` 条件做归属隔离。
6. `/api` 的 404，然后才是静态文件和 SPA fallback。

路由按领域拆在 `server/question-management.mjs`、`server/practice.mjs`、`server/ai-grading.mjs`，由 `app.mjs` 调 `registerXxx(app)` 注册。

## 几个要知道的约定

**`server/questions.mjs` 是前后端共用的。** 题型定义、题目 schema、判分规则和 `publicQuestion()`（隐去答案）都在这里，前端通过 `../server/questions.mjs` 直接 import，所以 Dockerfile 的构建阶段单独 `COPY server/questions.mjs`。改这个文件要同时考虑两端；加 Node 专用的依赖会打断前端构建。

**`server/rich-text.mjs` 同样是前后端共用的**，所以 Dockerfile 的构建阶段也单独 `COPY` 它。新增被 `src/` 引用的 `server/` 文件时要同步加 COPY——本机没有 Docker 测不出来，`tests/rich-text.test.mjs` 里有一条守卫会顺着 import 找出所有被前端用到的 `server/` 模块并逐个核对 Dockerfile。

**迁移就是重跑 `server/schema.sql`。** 每次启动都整份执行一遍，所以里面只能写幂等语句（`CREATE TABLE IF NOT EXISTS`、`ALTER TABLE ... ADD COLUMN IF NOT EXISTS`）。没有版本号，也没有回滚。

**不要随便加依赖。** Dockerfile 用 `pnpm install --frozen-lockfile`，package.json 和 pnpm-lock.yaml 不一致会直接让镜像构建失败。加依赖必须同时更新 lockfile。

**`master.key` 绝对不能提交。** 它在 `DATA_DIR`（默认 `.data/`）下，用 AES-256-GCM 加密每个用户存的 AI API Key。密钥丢了，所有已存的 Key 都解不开；密钥泄露，所有已存的 Key 都能被解开。`.gitignore` 已经挡了 `.data/`、`.qa-data/` 和 `master.key`。

**AI 服务地址要过 `validateEndpoint()`。** 它解析域名并把请求钉在解析出的 IP 上，同时保留原 hostname 以便 HTTPS 证书校验。自托管场景允许连环回地址和内网，所以这里不是 SSRF 防护，改动前先读 `server/ai-endpoint.mjs` 的注释。

## 数据模型

`server/schema.sql`。题目内容整体存在 `questions.body` 这个 JSONB 里，不拆列，题型差异由 zod schema 管。

| 表 | 作用 |
|---|---|
| `users` | 账号；偏好设置存在 `settings` JSONB |
| `sessions` | 登录会话，存 token 的 SHA-256 |
| `banks` | 题库，属于某个用户 |
| `questions` | 题目；`body` JSONB + `revision` 版本号 |
| `progress` | 每人每题的错题标记、连续答对次数、收藏、按题型重做时间 |
| `attempts` | 作答历史；主键由客户端生成，用于重试幂等 |
| `bank_practice_positions` | 每个题库的练习位置 |
| `ai_configs` | 每用户的 AI 配置，Key 加密存 |
| `ai_grading_jobs` | 进行中的 AI 评分请求，防重复计分 |
| `ai_conversations` | 每用户每题库一段 AI 答疑对话 |

题目改版会 `revision + 1`，作答记录里存当时的 revision，所以恢复练习时能认出"这条作答是旧版的"。

## 更新已部署的实例

`deploy/deploy.py` + `deploy/deploy.config.json`，取代了原来的 `update.sh`/`update.ps1` 和后来的 `update.py`/`update.config.json`。拷这两个文件到服务器就能跑：有部署就更新，没有就初次部署。

**`deploy.py` 是用户在多个项目间共用的统一部署脚本**（另一份在 HR 培训看板项目里），不是 QuizKit 专属代码：里面不能出现 QuizKit 的名字，项目相关的一切放进 `deploy.config.json`。改它要保持通用，并告诉用户同步回共用的那份。这三处修正已同步回共用的那份（`T 统一部署脚本【需集成】.zip`，README 的「更新记录」一节）：`unfinished_first_deploy()` 只在本部署确实有一次没做完的初次部署时才接着做——单凭「没有容器在运行」会把 `docker compose stop` 过、或少了 `--project` 的已有部署当成初次部署去跑 `start.sh`，项目名不对时会建出一个空数据库。「确实没做完」以 `deploy/.first-deploy-pending` 标记为准（`deploy_fresh` 写下，初次部署完成或任何一次更新成功时删掉）。运行记录停在 `deploying`/`awaiting_review` 只在这次是从项目外面运行时才作数（兼容旧版本开始、没有标记的初次部署）：运行记录在 `$HOME` 下，换成 sudo 重跑（HOME=/root）就读不到，反过来 sudo 做完的初次部署也清不掉用户那份——单凭它，服务停掉后从项目里运行会把早已部署好的项目再当成初次部署（`tests/deploy-tool.test.mjs` 有这条用例）。这时连不上 docker 要直接报错，不能掉进更新流程——那会重新克隆、报一个误导人的「未找到 .env」并覆盖运行记录；仓库换主机或改成 SSH 时 `source.username` 和令牌一起丢掉。

旧名字仍然认：`LEGACY_SCRIPT_NAMES`/`LEGACY_CONFIG_NAMES`。脚本同目录没有 `deploy.config.json` 时先读同目录的 `update.config.json`（把新 `deploy.py` 直接放到旧脚本旁边就能用），再找项目根目录和上一级；成功后 `tidy` 删掉各处旧名字的副本，包括 `deploy/` 里的。配置 `firstDeploy` 刻意不设 `envFile`/`envTemplate`：`deploy/start.sh` 自己生成带随机密码的 `.env`，从 `.env.example` 复制会装上占位密码，而 `start.sh` 不拦它。

所有运维脚本都在 `deploy/`（还有 `start.sh`/`start.ps1`、`enable-https.sh`、`compose.https.yaml`、`Caddyfile`），`compose.yaml`、`Dockerfile`、`.env` 留在项目根目录——Compose 默认在那里找它们，现有部署的 `.env` 和命令都依赖这一点。`deploy/` 里的脚本一律先切到上一级再干活（`cd "$(dirname "$0")/.."`、`Split-Path -Parent $PSScriptRoot`）；叠加层里的相对路径按项目根目录（第一个 compose 文件所在目录）解析，所以挂载写 `./deploy/Caddyfile`。

**归位与迁移**（`resolve_target`、`adopt_legacy_source`、`place_self`、`tidy`）：
- 脚本在 `deploy/` 里运行时，项目根目录是它的上一级（`target.toolsDirectory`，默认 `deploy`）；初次部署时脚本在项目所在的目录，项目建在 `target.directory`。
- 部署里的配置（`deploy/deploy.config.json`）**无论配置怎么写都受保护**（`protected()` 里固定加上），因为仓库自带的是空白模板。路径保护按相对路径匹配，单段名字仍按旧规则（快照里任何深度都跳过）。
- 归位时写的是「新版本的模板 + 操作者的 `source` 和 `target.directory`」（`placed_config`）：配置受保护、合并永远不会更新它，原样写回就会让其余设置永远停在首次安装的版本。模板缺 `source`/`require`/`update` 时退回操作者的整份配置。
- `deploy/` 里只有空白模板时，`adopt_legacy_source` 从项目根目录或上一级的旧配置里沿用 `source`——服务器上旧脚本把新版本合并进来之后正是这个状态，不沿用就要重新填令牌。
- `tidy` 只在成功（`finish` 或初次部署完成）后运行，删除 `deploy/` 之外的副本：项目根目录和上一级的 `deploy.py`/`deploy.config.json` 及旧名字 `update.py`/`update.config.json`、配置 `relocate.files`（`deploy/` 里有对应文件才删）和 `relocate.obsolete`。三条安全线：脚本要带 `SIGNATURE`；上一级的配置必须描述这个项目（`target.directory` 相同），上一级的脚本只在旁边的配置属于这个项目、或它就是这次运行的那份时才删——`~` 下可能放着别的部署的同一个脚本；`.env` 里还以根目录路径引用 `relocate` 里任何文件时（V4.3 启用过 HTTPS），这些项目文件一个都不删，否则 Caddy 的 `./Caddyfile` 挂载会在下次重建时变成一个空目录。被删的脚本都在 `.old` 快照里；配置刻意不进快照（带令牌，见下一条），项目外的副本也没有快照，它们的 `source` 已经写进 `deploy/deploy.config.json`。
- 覆盖更新包不带任何 `deploy.config.json`/`update.config.json`：手动合并会盖掉部署里填好的那份。配置的 `protect` 还写了根目录的旧名字，免得 V4.3 布局根目录那份带令牌的配置被复制进 `.old` 快照。

脚本本身不认识 QuizKit：仓库地址、要检查什么、备份什么、重建哪些服务、初次部署执行什么命令，全在配置里。随包发布的配置里 `source.url` 是空的，所以第一次运行会先进入设置问仓库地址和分支（`--configure` 可随时重设），存完接着执行本次更新——不要为了省事把真实地址写进仓库里的那份配置。没有终端可问时（cron）刻意报错而不是发问，否则会静默挂死。`--dry-run` 在没配置时也刻意拒绝而不是发问——问完就要落盘，那就违背了它「不改动任何文件」的承诺；`--configure --dry-run` 同理直接拒绝。这两条拦截必须排在 `isatty()` 检查之前，否则非终端场景下又会漏过去。

HTTPS 令牌存在 `source.token` 而不是拼进 `url`：`authenticated()` 在克隆前一刻才注入，同时 `runner.hide()` 把它登记为要遮掉的值。这是因为 git 会把地址原样写进自己的报错里，光靠 `redact()` 遮 `url` 挡不住。遮蔽用的是字面值替换而不是正则猜测——猜不中就是泄露。同理，提示输入令牌时不能把旧值当默认值回显出来。已经存过令牌时回车表示保留原值，所以留空不能同时表示「清除」——清除要用一个真实令牌不会长成的答案（`-`），否则提示语就是在许诺做不到的事。仓库地址换到另一台主机（`repository_host()` 比较，含端口、忽略大小写）时旧令牌直接丢掉，否则一路回车就会把一台服务器发的令牌交给另一台。

新版本用 `git clone --depth 1` 取，而不是对接某个 forge 的 API——Gitea、GitLab、GitHub、裸 SSH 远端都一样能用，认证就用服务器已有的 SSH key 或带 token 的地址。URL 里的凭据在所有输出里都会被 `redact()` 遮掉。

**交互界面**（`deploy.py` 里「Interactive terminal UI」一节）照 Claude Code 的样子画在光标下方、原地重绘，不占满整屏，后面的更新日志和它留在同一段滚动记录里。只用标准库：`termios` 读按键、ANSI 转义画图，所以只在 POSIX 真终端上启用；Windows、管道、`TERM=dumb` 退回 `configure_lines` / `confirm_lines` 的逐行提问，问题和选项一一对应。每次启动的「是否需要修改配置」只在 stdin 和 stdout 都是终端、且没有 `--yes`/`--dry-run` 时出现——cron 和管道没人回答，问了就会挂住，`tests/deploy-tool.test.mjs` 里所有走管道的用例都在替这一点作证。

画界面有三个容易踩的点：每一行都要先按显示宽度截断再输出（全角字符占两列），否则一行折行，重绘时「上移 N 行」就会少移、旧画面残留；令牌输入框只画 `•`，屏幕和滚动记录里都不能出现令牌；`RawInput` 退出时必须恢复终端设置（Ctrl+C 也一样），否则用户的 shell 会处在不回显的状态。测试用伪终端驱动（`TUI_DRIVER`，等到某段文字出现再按键），`TERM` 由测试显式指定，不依赖跑测试的环境。

**不变量写死在代码里，配置改不动**：不执行 SQL、不动数据库服务、不删卷、不调用 `compose down`、不覆盖 `.env`/`backups/`/本地数据目录、不删除任何一份 `.old` 快照，备份缺失或大小不对就停。

更新时整个项目会先完整复制成同级的 `<名字>.old`；已有的那份改名成 `.old.<时间戳>` 保留而不是删掉。合并是叠加覆盖、从不删文件，和原来手工合并更新包的效果一致。回滚时把 `.old` 叠回去，再把切换前打好标记的旧镜像标记回 compose 用的名字。

进度日志写在部署目录**之外**（`$XDG_STATE_HOME/compose-update/<路径哈希>/`），因为更新会重写部署目录。只有 `complete`、`deployed`、`rolled_back`、`prepared`、`failed_before_stop`、`awaiting_review` 算终态；`fetching`、`deploying`、`recreating`、`rollback_failed` 刻意不是终态。`deploying` 停在那里正是「初次部署没做完」的标志，下一次运行据此接着部署。改这个集合前先想清楚：把一个半切换的状态标成终态，等于告诉下一次运行「无需恢复」。

构建失败不重启容器（旧的根本没被碰过），只还原文件；只有真正开始 `compose up` 之后失败才连镜像一起回滚。

`tests/deploy-tool.test.mjs` 用伪造的 `git` 和 `docker` 驱动整个脚本，所以本机没有 Docker 也能测命令序列、`.old` 快照、保护路径、归位、回滚和各种拒绝条件。改 `deploy.py` 时它会告诉你有没有破坏这些不变量。伪造的 `docker compose ps -q`（不带服务名）默认列出两个容器；设了 `FAKE_RUNNING_FLAG` 时，在 `deploy/start.sh` 建出那个文件之前一律返回空，用来模拟「什么都没在运行」。迁移用例里有几条会用 `git show` 取出 V4.3/V4.4 的真实旧脚本先跑一遍，没有 git 历史（例如在发布包里）时自动跳过。

## 字号

全站 `font-size` 一律用 rem，唯一的根字号在 `src/styles.css` 的 `html` 规则里：`calc(100% * var(--font-scale, 1))`。`100%` 相对浏览器默认字号解析，所以 scale=1 就是「跟随系统」，手动档位是在系统字号之上的倍数而不是替换它——写成固定 px 会把用户的系统设置覆盖掉。

`--font-scale` 由 `src/main.jsx` 从 `user.settings.fontScale` 写到 documentElement 上。服务端的默认值在 `userView`（不是 schema.sql）：`CREATE TABLE IF NOT EXISTS` 不会更新既有表的列默认值，老账号的 `settings` 里没有这个键，靠 `userView` 补齐，和 `showPracticeProgress` 同一套做法。

**新增样式不要写 `font-size: Npx`，也不要写 `font: 12px/1.8 ...` 这种简写**——简写同样设定字号，而且更容易漏掉：`.json-editor` 当初就是因为用了简写而没被换算，放大字号时整个 JSON 编辑器纹丝不动。`tests/font-scale.test.mjs` 两种写法都会拦截，并校验每个 rem 值还原后仍是原设计的像素刻度。

跟字号绑在一起的**行高和行距**也要用 rem。连线题是个例子：`.match-column button` 的高度、`.match-column` 的 `gap` 和 `.matching-lines` 的 `height:calc(100% + 0.75rem)` 必须保持 52:12 的比例，因为连线 SVG（`src/Practice.jsx` 的 `matching-lines`）用 `viewBox="0 0 100 n*64"` 加 `preserveAspectRatio="none"` 按这个比例定位端点。只放大文字会让选项文字溢出按钮，只放大按钮会让连线错位。

## 代码框

题干、参考解析、AI 解析、AI 答疑里的 ``` 代码块按 JetBrains 配色高亮。三层：`server/rich-text.mjs` 切出代码块（前后端共用），`src/code-highlight.mjs` 手写词法着色（Docker 用 `--frozen-lockfile`，不能加 highlight.js/Prism），`src/RichText.jsx` 渲染，配色在 `src/code.css`。

**两种严格程度，按文本来源选**，改之前先读 `server/rich-text.mjs` 开头的说明：

- 题库内容（`RichText` 默认、`promptParts`、服务端【图N】校验、删图重编号）用 strict：只认反引号围栏、信息串必须像语言名、必须闭合，**不解析行内反引号**。题库是从 Word 和粘贴文本来的，编程题里成对的反引号本身就是代码（模板字符串、命令替换、MySQL 标识符），当成行内代码会把反引号吞掉、改变题意——这是对抗式审查里唯一判为阻断级的问题。
- AI 回复（`source="ai"`）按 CommonMark，并解析 `行内代码`；没闭合的围栏延续到末尾，被截断的回复仍显示成代码。

【图N】标记在三处必须用同一套「是否在代码块里」的判定：页面渲染（`promptParts`）、服务端保存校验（`server/questions.mjs`）、删除图片时的重编号（`removePromptImage`，用 `mapOutsideFences` 保证代码逐字节不变）。

`highlight()` 的不变量：**所有 token 拼回来逐字等于输入**，且不把一个代理对拆进两个 token（拆开会在两个 span 里各显示成替换符）。着色可以判断错，代码不能显示错——学生是读着这段代码答题的。`tests/code-highlight.test.mjs` 对每种语言跑三万多条随机输入验证这两点。另外几条硬约束：

- 不能有平方级的正则。`guessLanguage` 的多行正则里行首缩进只能写 `[ \t]*`，不能写 `\s*`（`\s` 吃换行，大量空行时每个行首都要把后面整段重扫一遍，2 万个换行会卡几秒）；猜语言只看前 4000 字符；超过 `LIMIT` 直接不着色，而且要在猜语言之前判断。
- 插值（JS 模板的 `${…}`、Shell 的 `"$(…)"`）递归着色，`MAX_DEPTH` 限制深度，`findClose` 用显式栈而不是递归，恶意构造的深嵌套不能爆栈。
- 一个没闭合的字符串只能吞到行尾（多行字符串语法除外）。Shell 的单引号、heredoc 正文、`\'` 都单独处理过：任何一个撇号都不该把后面整段代码染成字符串色。

代码框标签栏右侧是一键复制（`CopyButton`，复制传入的原始 `code`，不是着色后的节点）。`navigator.clipboard` 只在安全上下文存在，部署大多是 `http://IP:端口`，所以退回隐藏 textarea + `execCommand('copy')`，并恢复复制前的选区。

界面上两点：全站隐藏滚动条的规则（`styles.css` 的 `*:not(.question-type-groups)`）对 `.code-block pre` 例外，长行被截断时要看得出右边还有内容；代码框只有真能横向滚动时才 `tabIndex=0`，`usePracticeNavigation` 也只在这种情况下把左右方向键交给它，否则点一下代码就会让回车提交和方向键切题失灵。

## 练习进度布局

桌面侧栏和手机答题卡共用 `Practice.jsx` 里同一份 `progressPanel`。格子外面包了一层 `.practice-progress-body`，它在桌面上是 `display:contents`——不生成盒子，格子区仍是侧栏 flex 布局的直接子项，`practice-sidebar.css` 照旧生效。手机答题卡里它变成左右两栏（左统计卡片、右格子），是否显示卡片用容器查询按答题卡实际宽度判断，阈值写成 rem 以便跟着字号走。桌面侧栏也是查询容器：窄侧栏配特大字号时三位数题号比格子还宽，退回每行 4 个。`tests/progress-grid.test.mjs` 守着这些规则，尺寸是在浏览器里按多种宽度和三档字号实测定下的。

## 动效

页面切换只能经由 `main.jsx` 的 `setPage`：它用 `document.startViewTransition` 包住状态更新做交叉淡化，不支持的浏览器由 `.content` 按页面重挂载后淡入，`prefers-reduced-motion` 时直接切换。直接调用 `setPageState` 会让那次切换没有渐变，`tests/practice-ai.test.mjs` 守着这一点。

按条件渲染的弹出层要播退场动画，用 `ui.jsx` 的 `usePresence(open, ms)`：关闭后先保留 `ms` 毫秒、带上 `closing` 类并设为 `inert`，再卸载。所有动画都在 `prefers-reduced-motion: reduce` 下关闭（`tests/ui-motion.test.mjs` 逐项核对）。

手机上的「拉伸展开」（`styles.css` 末尾）：
- 首页导航抽屉 `.app-shell>.sidebar` 从左上角菜单按钮处缩放展开、收回。它前面那条桌面浮动导航栏的 `.sidebar { transition: width …, background … }` 会把手机上的 `transform` 过渡整个盖掉（之前抽屉就是这样直接跳出来的），所以拉伸规则必须写在它之后、选择器更具体。遮罩 `.nav-backdrop` 常驻、靠 `visible` 类淡入淡出，关闭时 `pointer-events:none`。
- 练习页底部弹层（`PracticeSheet` 非 `resizeKey` 的）打开时 `sheet-stretch`；从弹层里关（×、Esc/返回、点空白）走 `requestClose`：先加 `closing` 类播 `sheet-collapse`，`SHEET_CLOSE_MS` 后再 `onClose`。父组件直接卸载（比如点答题卡里的题号跳题）就直接消失，不播收回。
- 底部悬浮栏进入时 `bar-stretch`（clip-path 从中间向两边展开，不会把文字压扁）；中间按钮包在 `.mobile-bar-action` 里、以 `barMode` 为 key，换状态时重新挂载、再展开一次。

## PWA

`public/manifest.webmanifest` 和 `public/sw.js` 是静态文件，Vite 原样复制到 `dist/`，由 `express.static` 提供；SPA fallback 在它之后注册，不会抢走它们。

Service Worker 的取舍写在 `sw.js` 开头，改之前先读：**`/api/**` 一律不拦截**（作答、进度、AI 回复必须实时），导航走网络优先、离线回退到缓存的外壳，只有 Vite 指纹化的 `/assets/*` 走缓存优先。它只在生产构建里注册（`import.meta.env.PROD`），否则会挡住 Vite 的热更新。

manifest 里的快捷方式打开 `/?view=<page>`。项目没有路由，这个参数由 `src/main.jsx` 的 `readStartPage()` 在启动时读一次并随即清掉 query；新增快捷方式时要同步 `SHORTCUT_PAGES`，否则点进去只会停在首页。

`tests/service-worker.test.mjs` 用 `node:vm` 加载 `sw.js` 并注入假的 `self`/`caches`/`fetch` 来验证这些路由决策，改 `sw.js` 要同步看这个测试。

浏览器只在安全上下文（HTTPS 或 localhost）注册 Service Worker，所以内网 HTTP 部署不会出现安装入口——这是浏览器的限制，不是配置问题。

## HTTPS（deploy/enable-https.sh）

`deploy/compose.https.yaml`（Caddy + web 的 `COOKIE_SECURE`/`TRUST_PROXY`）和 `deploy/Caddyfile` 是可选叠加层，由 `deploy/enable-https.sh` 写进 `.env` 的 `COMPOSE_FILE`（`compose.yaml:deploy/compose.https.yaml`）生效。V4.3 写的是根目录的 `compose.https.yaml`，脚本两种都认，重跑时改成新路径。几个刻意的选择，改之前先想清楚：

- **单独的文件而不是 compose.yaml 里的 profile。** 手动覆盖更新包刻意不带 `compose.yaml`（不能覆盖用户的部署配置），放在 profile 里的话，手动更新的用户永远拿不到 Caddy 的定义。叠加层是新文件，三种分发包都带（`tests/https.test.mjs` 守着）。
- **web 的端口靠 `.env` 的 `BIND_ADDRESS` 收回，不在叠加层里改。** Compose 合并 `ports` 是追加，叠加层删不掉 compose.yaml 里的端口（`!reset` 要 Compose 2.24+）。
- **`TRUST_PROXY=1` 必须和 `BIND_ADDRESS=127.0.0.1` 一起出现。** 信任一跳后 `req.ip` 取自 `X-Forwarded-For`；如果 web 端口还对外开着，任何人直连就能伪造来源、绕过登录限流。Caddy 默认丢弃客户端自带的 `X-Forwarded-For`，所以经它进来的值可信。`TRUST_PROXY=true` 会让 Express 报 `invalid IP address` 拒绝启动，这是故意的（express-rate-limit 也会拒绝这种配置）。
- **两步切换。** 先只 `up --no-deps caddy`，用 `curl --resolve 域名:443:127.0.0.1` 确认证书签发且能代理到 web，再不带 `--resolve` 从公网访问一次——证书签发**不能**证明 443 通：Caddy 的 HTTP-01 只用 80，安全组只放行 80 时证书照样签发，这时把 8088 收回就谁也打不开了。公网检查失败时（也可能只是网络不支持回环）只在有终端时请用户用手机确认，`-y` 时按失败处理。然后才改 web。第一步失败只需删 Caddy、还原 `.env`，web 从头到尾没被碰过；第二步失败把 web 按原 `.env` 重建。所有 compose 调用都带 `--no-deps`，不会顺带重建数据库。
- **「已启用」以 `BIND_ADDRESS_BEFORE_HTTPS` 为准，不看 `COMPOSE_FILE`。** 它只在第 2 步写入。`COMPOSE_FILE` 有叠加层却没有它，是上次被强行打断的半截状态：web 端口还对外开着，此后任何 `compose up web`（包括 deploy.py、start.sh）都会让 web 带着 `TRUST_PROXY=1` 暴露在公网。所以重跑（启用或 `--off`）先 `repair_half`：删 Caddy、摘叠加层、按不含 HTTPS 的配置重建 web。Ctrl+C / HUP / TERM 由 `trap on_interrupt` 撤销，正常不会走到半截状态。
- **HTTPS 下会话 Cookie 叫 `__Host-clarity_session`**（`server/app.mjs` 的 `SESSION_COOKIE`）。`sslip.io` 不在公共后缀列表里，别的 `x.sslip.io` 能种 `Domain=sslip.io` 的同名 Cookie，路径更长时排在前面，cookie-parser 取第一个，于是会话被固定成攻击者的。`__Host-` 前缀的 Cookie 浏览器只接受 Secure、Path=/、无 Domain 的，别的子域种不进来。清除时也要带 `secure`，否则浏览器不接受删除。同理 SameSite 在这里挡不住别的 sslip.io 子域（它们算同站），CSRF 靠的是 `X-Requested-With` 头。
- `compose.yaml` 也把 `TRUST_PROXY` 传给 web（默认空），给自己配反向代理的人用；叠加层里的 `"1"` 优先。
- `.env` 写回用 `cat > .env` 而不是 `mv`：保留属主和权限（用 sudo 运行时不会变成 root 的文件）。
- 设了 `COMPOSE_FILE` 后 Compose 不再自动发现 `compose.override.*`，所以启用时把已存在的那个写进列表；`--off` 时如果剩下的只是默认文件名就删掉整行，回到自动发现。
- Shell 里变量后面紧跟中文时必须写成 `${var}`：macOS 的 bash 3.2 在 UTF-8 环境下会把多字节字符当成变量名的一部分，`set -u` 时直接报 unbound variable。`deploy/start.sh` 原来就有这个问题。

## AI 答疑

`server/ai-chat.mjs`，按 `(user_id, bank_id)` 存一段对话。每次请求重新组装上下文：题库概况（`bankOverview`：总题数、各题型数量、标签）+ 开头几题（`OUTLINE_HEAD_BUDGET`）+ 当前题目的完整内容和答案 + 最近若干轮对话；其余题目由模型通过工具查询（`search_questions`、`get_questions`、`list_questions`）。工具、对话循环、退回和记忆都在 `server/ai-tools.mjs`，是纯函数，可脱离数据库测试（`tests/ai-tools.test.mjs`）。以前是把整个题库的索引按 6000 字截断后塞进提示词，大题库后面的题模型根本看不到——不要改回去。

预算常量都要留着：`HISTORY_TURNS` 限制带上的历史轮次；`OUTLINE_HEAD_BUDGET` 是提示词里的索引开头；`MAX_TOOL_ROUNDS`/`MAX_CALLS_PER_ROUND`/`TOOL_RESULT_LIMIT`/`TOOL_BUDGET`/`DETAIL_LIMIT` 限制查询（结果每轮都会重发，用户为这些 token 付费）；`BANK_CONTEXT_BUDGET` 只用于不支持工具的服务，截断时在文本里写明只列出了一部分。

- 工具只作用于 handler 已按 `user_id` 和 `bank_id` 查出的 rows，参数里没有题库或账号，不能越界。参数用 zod 校验，坏参数、坏 JSON、未知工具都变成给模型看的错误结果，执行器不抛异常。
- 工具消息不入库：`ai_conversations` 只存用户消息和最终回答（可带 `lookups`），发回模型的历史只有 role/content。
- 发给模型的每条用户消息前加「[提问时在看题库第 K 题]」（按存下的 `questionId` 现算）。前端的「第 N 题」是练习列表里的序号，按错题、题型或随机练习时和题库题号不同，而工具按题库题号查；不加这个，几轮之后模型会把「第 3 题」查成题库第 3 题。只有模型看得到，存下和显示的仍是原话。
- `postAIJson` 的错误带 `upstreamStatus`；只有 400/404/422 才不带工具重试一次（401/403/429/5xx 不重试），重试成功才按用户+地址+模型在进程内记住一小时（`createToolSupportMemo`）。`callAI` 不带工具，评分、导入、解析、测试连接的行为不变；需要原始消息（含 tool_calls）时用 `aiClient().complete`。

题库内容和工具查询结果都是不可信数据，提示词里明确要求不执行其中的指令——和 `server/ai.mjs` 的 `importPrompt` 同样处理。

界面上 AI 只有这一个对话入口：电脑端是侧栏进度下方的 `aiLaunch`，手机端是底栏，弹窗里只放 `AIChat`。输入框上方两个快捷按钮：「引用当前题目」（`quote`，`quoteRequest()` 只给题号和题干开头，不带答案；完整题目和答案由服务端按 `questionId` 附上）和「解析当前题目」（`quickAction`）。

发送后的滚动：`anchor` 记下要对齐的消息——打开对话时是末尾，发送时是刚发的提问，回复到达后是最后一条提问——在 `useLayoutEffect` 里把它滚到列表顶部。刚发出时提问下面只有「正在思考」，内容不够把它顶上去，所以列表末尾放一个 `ai-chat-spacer`，高度按缺多少算，回复够长时自动归零；它自带一个行间距，计算时要扣掉，否则会差 14px。不要改回「每次更新都滚到底」——用户明确要求从回复开头读起。

「解析当前题目」发的消息由 `practice-utils.mjs` 的 `analysisRequest()` 拼出：服务端看得到题目原文和标准答案，看不到学生选了什么、乱序后的字母，所以这两样由前端补上。原来的 `/api/ai/analyze` 接口还在，但前端已不再调用。题库自带的解析（`ReferenceContent`）作答后渲染在题目卡片底部，不在弹窗里。

## 前端结构

`src/main.jsx` 只剩 `App`（页面切换、全局状态、通知）和挂载。页面各自成模块：`Auth`、`HomeDashboard`、`Collection`、`QuizSetup`、`Practice`、`ImportPage`、`SettingsPage`、`QuestionManager`。`src/ui.jsx` 放共用的 `Logo`、`Spinner`、`Empty`、`Toggle`、`Modal`。

`Practice.jsx` 是最大的一块，练习页的交互拆了出去：`usePracticeNavigation.js` 管切题，`practice-utils.mjs` 管选项打乱、初始答案、分组统计，`practice-swipe.mjs` 管手势，`practice-drag.mjs` 管跟手拖动的规则，`practice-slide-motion.mjs` 管按钮和键盘切题的动画。这些 `.mjs` 是纯函数，`tests/` 里直接用 Node 测，不需要浏览器。

手机上滑动切题是跟手的：`practice-swipe.mjs` 的 drag 模式在手势明显横向（`dragIntent`）后每次移动都回调 `drag.move(dx)`，松手时 `dragRelease` 决定切题还是弹回（过 1/4 宽或同向快甩）。`usePracticeNavigation` 把位移写进 `.practice-layout` 的 `--drag`（不触发 React 渲染），当前卡片和 `QuestionPeek`（上一题、下一题的只读预览，`inert`）一起按它平移；松手后加 `swipe-settling` 过渡到终点，切题时在新题渲染的同一次提交里复位（`useLayoutEffect` 盯着 `questionId`），预览卡片就被真卡片无缝替换。`DRAG_GAP` 要和样式里的 16px 一致（测试核对）。减少动态效果时不传 drag，退回松手才切题的老行为；按钮和键盘切题仍走 `practice-slide-motion`。

所有请求走 `src/api.js` 的 `api()`，它负责加 CSRF 头和把非 2xx 转成带 `status` 的 Error。

## 格式化

源码原本写成超长单行（`src/styles.css` 整个文件一行 23847 字符，`src/main.jsx` 最长一行 6310 字符），现在由 `scripts/format.mjs` 统一排版，提交前跑 `pnpm format`。

这个脚本不是 Prettier——Docker 用 `--frozen-lockfile`，加不了新依赖，所以它复用已装好的 Babel（通过 `@vitejs/plugin-react` 的依赖链解析）：

- JS/JSX 用 `@babel/parser` 解析、`@babel/generator` 重新打印，再重新解析，两边 AST 必须一致。
- Babel 会把 JSX 元素和它所有子元素打印在一行，所以脚本额外给过宽的元素插入"只含缩进的 JSX 文本"来折行——这种文本会被 JSX 转换丢弃，所以是零语义变更。**含有真实文字的元素不折**，因为那里换行会改变渲染结果。AST 比对会按 Babel 的规则归一化 JSX 文本，所以这个改写是被校验过的，不是靠假设。
- CSS 用脚本里的小词法分析器重排，再把前后都归约成一个与空白无关的 token 串做比对。

想换成 Prettier 的话，等能联网时装上即可，代价是会再产生一次全量重排。
