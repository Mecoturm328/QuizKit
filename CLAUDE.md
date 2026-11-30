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

## 字号

全站 `font-size` 一律用 rem，唯一的根字号在 `src/styles.css` 的 `html` 规则里：`calc(100% * var(--font-scale, 1))`。`100%` 相对浏览器默认字号解析，所以 scale=1 就是「跟随系统」，手动档位是在系统字号之上的倍数而不是替换它——写成固定 px 会把用户的系统设置覆盖掉。

`--font-scale` 由 `src/main.jsx` 从 `user.settings.fontScale` 写到 documentElement 上。服务端的默认值在 `userView`（不是 schema.sql）：`CREATE TABLE IF NOT EXISTS` 不会更新既有表的列默认值，老账号的 `settings` 里没有这个键，靠 `userView` 补齐，和 `showPracticeProgress` 同一套做法。

**新增样式不要写 `font-size: Npx`，也不要写 `font: 12px/1.8 ...` 这种简写**——简写同样设定字号，而且更容易漏掉：`.json-editor` 当初就是因为用了简写而没被换算，放大字号时整个 JSON 编辑器纹丝不动。`tests/font-scale.test.mjs` 两种写法都会拦截，并校验每个 rem 值还原后仍是原设计的像素刻度。

跟字号绑在一起的**行高和行距**也要用 rem。连线题是个例子：`.match-column button` 的高度、`.match-column` 的 `gap` 和 `.matching-lines` 的 `height:calc(100% + 0.75rem)` 必须保持 52:12 的比例，因为连线 SVG（`src/Practice.jsx` 的 `matching-lines`）用 `viewBox="0 0 100 n*64"` 加 `preserveAspectRatio="none"` 按这个比例定位端点。只放大文字会让选项文字溢出按钮，只放大按钮会让连线错位。

## PWA

`public/manifest.webmanifest` 和 `public/sw.js` 是静态文件，Vite 原样复制到 `dist/`，由 `express.static` 提供；SPA fallback 在它之后注册，不会抢走它们。

Service Worker 的取舍写在 `sw.js` 开头，改之前先读：**`/api/**` 一律不拦截**（作答、进度、AI 回复必须实时），导航走网络优先、离线回退到缓存的外壳，只有 Vite 指纹化的 `/assets/*` 走缓存优先。它只在生产构建里注册（`import.meta.env.PROD`），否则会挡住 Vite 的热更新。

manifest 里的快捷方式打开 `/?view=<page>`。项目没有路由，这个参数由 `src/main.jsx` 的 `readStartPage()` 在启动时读一次并随即清掉 query；新增快捷方式时要同步 `SHORTCUT_PAGES`，否则点进去只会停在首页。

`tests/service-worker.test.mjs` 用 `node:vm` 加载 `sw.js` 并注入假的 `self`/`caches`/`fetch` 来验证这些路由决策，改 `sw.js` 要同步看这个测试。

浏览器只在安全上下文（HTTPS 或 localhost）注册 Service Worker，所以内网 HTTP 部署不会出现安装入口——这是浏览器的限制，不是配置问题。

## AI 答疑

`server/ai-chat.mjs`，按 `(user_id, bank_id)` 存一段对话。每次请求重新组装上下文：题库全部题目的索引 + 当前题目的完整内容和答案 + 最近若干轮对话。

两个预算常量都要留着：`BANK_CONTEXT_BUDGET` 截断题库索引，`HISTORY_TURNS` 限制带上的历史轮次。整段上下文每轮都会重发，用户为这些 token 付费，500 题的题库不加约束会非常贵。索引被截断时会在文本里写明只列出了一部分，避免模型把它当成完整题库。

题库内容是不可信数据，提示词里明确要求不执行其中的指令——和 `server/ai.mjs` 的 `importPrompt` 同样处理。

## 前端结构

`src/main.jsx` 只剩 `App`（页面切换、全局状态、通知）和挂载。页面各自成模块：`Auth`、`HomeDashboard`、`Collection`、`QuizSetup`、`Practice`、`ImportPage`、`SettingsPage`、`QuestionManager`。`src/ui.jsx` 放共用的 `Logo`、`Spinner`、`Empty`、`Toggle`、`Modal`。

`Practice.jsx` 是最大的一块，练习页的交互拆了出去：`usePracticeNavigation.js` 管切题，`practice-utils.mjs` 管选项打乱、初始答案、分组统计，`practice-swipe.mjs` 管手势，`practice-slide-motion.mjs` 管切题动画。这些 `.mjs` 是纯函数，`tests/` 里直接用 Node 测，不需要浏览器。

所有请求走 `src/api.js` 的 `api()`，它负责加 CSRF 头和把非 2xx 转成带 `status` 的 Error。

## 格式化

源码原本写成超长单行（`src/styles.css` 整个文件一行 23847 字符，`src/main.jsx` 最长一行 6310 字符），现在由 `scripts/format.mjs` 统一排版，提交前跑 `pnpm format`。

这个脚本不是 Prettier——Docker 用 `--frozen-lockfile`，加不了新依赖，所以它复用已装好的 Babel（通过 `@vitejs/plugin-react` 的依赖链解析）：

- JS/JSX 用 `@babel/parser` 解析、`@babel/generator` 重新打印，再重新解析，两边 AST 必须一致。
- Babel 会把 JSX 元素和它所有子元素打印在一行，所以脚本额外给过宽的元素插入"只含缩进的 JSX 文本"来折行——这种文本会被 JSX 转换丢弃，所以是零语义变更。**含有真实文字的元素不折**，因为那里换行会改变渲染结果。AST 比对会按 Babel 的规则归一化 JSX 文本，所以这个改写是被校验过的，不是靠假设。
- CSS 用脚本里的小词法分析器重排，再把前后都归约成一个与空白无关的 token 串做比对。

想换成 Prettier 的话，等能联网时装上即可，代价是会再产生一次全量重排。
