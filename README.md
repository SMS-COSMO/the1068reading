# COSMO 读书月 · 把书读成一片星空

2026 校园读书月活动站。主题是 **「纸上星光」**：底色是米白纸、字是墨色、光是台灯的暖光，星图只作为纸上的墨点与淡彩；内容上 **一本书是一颗行星，书籍分类是一个星系，推荐语是行星的轨道**。

纯静态站点——没有构建步骤、没有运行时依赖、没有打包，把整个目录丢到任意静态服务器（GitHub Pages / OSS / CDN）就能跑。

> **仓库与线上**：仓库已转到组织 <https://github.com/SMS-COSMO/the1068reading>（原 `yykkxx/reading-month`），
> 线上是 GitHub Pages <https://sms-cosmo.github.io/the1068reading/>。数据依赖校园后端
> `readers.the1068.pictures`（<https://github.com/SMS-COSMO/the1068readers>），后端不可达时页面会显示
> 明确的错误空态与「重试」，不会回退到任何本地兜底数据。

---

## 页面

| 页面 | 说明 |
| --- | --- |
| `index.html` | 第一章 · 台灯下的书桌：可拖动、可翻开的 3D 书，图书馆索引卡数据条，目录（五个入口），卷首语，书架上的六本书（奖品），四步流程，阅读报告入口。底部固定一条**灯下音乐**播放条（全站每页都有，默认不播放） |
| `explore.html` | 第二章 · 星图：流星信息流（摊开的观察本）、星系（书架上的一格）、行星带（搜索 / 排序 / 筛选 / 加载更多）、星榜（藏书票） |
| `submit.html` | 第三章 · 发射台：稿纸表单、借阅卡式的「我的投稿」、审核状态印章、星榜名次 |
| `quiz.html` | 第四章 · 趣味问答：Emoji 猜书名 + 金句填空两种玩法，**每轮 15 题、题库 84 + 84 随机抽**，纯前端，成绩存本机 |
| `book.html` | 第五章 · 查书：书名 / 作者 / ISBN 都能查。先看**百度百科**词条摘要（经后端 `GET /api/book?q=` 代理，三级兜底），站里收录过的同时列出同学的书评 |
| `report.html` | 第六章 · 我的阅读报告：总阅读时长、连续天数、**7 枚荣耀勋章**（本机真实数据判定）、读过的书；一键生成 750×1334 朋友圈分享图 |
| `post.html` | 行星详情：一整页书（首字下沉、大引号、图书卡、页边批注、评论）。动态详情页，链接形如 `post.html?id=<pid>`，不进 sitemap |
| `404.html` | 「这一页被撕掉了」 |

> 审核台是**内部页**（`review.html`）：站内没有任何入口（导航、页脚、首页舱门、账号卡都没有链接），
> 也不进 sitemap，只能由审核人直接访问固定地址。`robots.txt` 不写这个地址，索引屏蔽靠页面自带的
> `noindex` meta 与历史 `_headers`（后者只对已拆除的 Cloudflare Pages 实例生效）。

## 快速开始

```bash
npm run serve
# 打开 http://127.0.0.1:4173/index.html
```

`npm run serve`（`tools/serve.mjs`）是**支持 HTTP Range** 的静态服务器：收录曲 mp3 的进度条能拖到任意位置。
`python3 -m http.server` 不支持 Range，拖进度会退回开头，测播放器时别用它。

站点不内置任何本地数据：后端连不上时会显示错误空态、说明与「重试」按钮，不会假装有内容。
所以本地开发要么连校园后端，要么按下一节用 `?api=` 指向本机参考后端。

## 数据

**只有一条数据通道**：`api_from_backend.md`（仓库上一级目录）记录的校园后端。
接口地址在 `js/config.js` 的 `API_BASE`（默认 `https://readers.the1068.pictures`），
所有请求都从 `js/api.js` 这一个出口走（页面脚本不允许自己 `fetch`）：

- `GET /api/post/latest?page=N`、`GET /api/post/trending?page=N`：列表，每页 10 条，`page` 上限 5（`config.js` 的 `MAX_PAGE` / `PAGE_SIZE`）
- `GET /api/post/{pid}`：书评详情
- `GET /api/user/{uid}`、`GET /api/user/{uid}/contents?page=N`：用户详情与用户发布内容
- `POST /api/post/publish`：发布书评，请求体 `{ title, category, book, content }`
- `POST /api/post/{pid}/comment`：发布评论，请求体 `{ content }`
- `GET /api/post/{pid}/like`、`GET /api/comment/{cid}/like`：点赞
- `GET /api/me`：当前账号的数字 UID、昵称与权限（展示站用来读「我的投稿」、判定审核身份）
- `GET /api/book?q=关键词`：百度百科只读检索代理（书名 / 作者 / ISBN 都走这里）
- `GET /api/review/queue`、`GET /api/review/stats`、`POST /api/review/{pid}`：审核台的待审队列、统计与通过 / 驳回（需要 `review` 权限）

**登录与令牌**：未登录时页面引导到 `{API_BASE}/login?redirect=<当前页>`；登录完成后后端回跳
`<当前页>?token=<token>`，前端把 token 存进 `localStorage`（`rm-token`）、清掉地址栏里的 token，
后续请求按 `config.js` 的 `AUTH.mode` 带凭证。展示站与后端跨站部署，跨站 Cookie 会被部分浏览器
按第三方 Cookie 拦掉，所以默认走 `AUTH.mode: 'bearer'`（`Authorization: Bearer <token>`）——
后端 `getApiViewer` 同时接受 Cookie 与 Bearer，两种都通。

**跨域前提**：站点在 GitHub Pages（`https://sms-cosmo.github.io`），后端必须允许这个来源跨域，否则浏览器会拦掉请求、
页面进入错误空态。后端 `server/middleware/cors.ts` 会按 `constants/index.ts` 的 `apiAllowedOrigins` 回显
`Access-Control-Allow-Origin`（带凭证时不能是 `*`）、`Access-Control-Allow-Credentials: true`、
`Access-Control-Allow-Methods: GET, POST, OPTIONS`、`Access-Control-Allow-Headers: Content-Type, Authorization`，
并对所有 `/api/` 响应加 `Vary: Origin`、正确响应 `OPTIONS` 预检。

**错误处理**：后端返回的 `message` 字段会完整展示给用户；HTTP 400 / 401 / 403 / 404 / 5xx 有对应的中文文案；
401 引导登录，网络失败 / 超时给「重试」，页面进入错误空态而不是空白页。
响应形状严格按契约的 `{ ok, data, message }` 解析。

本机联调参考后端（可选）：

```bash
# 起一个端点齐全的本机后端（另开项目或脚本，不改本仓库）
# 打开页面时用 ?api= 换地址，例如：
#   http://127.0.0.1:4173/explore.html?api=http://127.0.0.1:4180
```

`?api=<http(s) 地址>` 只覆盖后端根地址（记进 `sessionStorage`，同标签页内站内跳转不丢），
不是另一套数据，请求的仍然是同一份契约。审核接口不在契约里，由 `review.html` 页内注入
`window.RM.REVIEW_API`；`enabled=false` 时审核台显示「接口未接入」的说明，不会报未捕获错误。

趣味问答不依赖上面这套接口：题库是 `data/quiz.json`，成绩存 `localStorage`（`rm-quiz-v2`），
断网也能玩；从旧版 `rm-quiz-v1` 自动迁移。

## 开发与测试

```bash
npm run serve     # 静态服务器（支持 Range），默认 4173
npm run test      # 静态契约测试：零依赖、零网络，A–F 全绿才算通过
node tools/smoke.mjs --runtime   # 可选 G 组：起 serve.mjs + playwright-core，6 个主页面 × 360/390 溢出与 pageerror
npm run render    # 截图 + facts.json：8 个页面 × 360/768/1440，横向溢出 / 控制台错误 / 小触点 / 文档高度
```

`npm run test`（`tools/smoke.mjs`）覆盖：

- **A 文件完整性**：9 个页面都在；已删除的页面 / 脚本 / 目录不再出现
- **B 禁用词表清零**：全站 html / css / js / xml / md / functions 中旧功能相关词表命中数为 0（注释也算）
- **C 无本地快照残留**：html / js / css / package.json 不再出现本地快照与旧数据通道词表
- **D 契约一致**：解析 `api_from_backend.md`，在无网络沙箱里演练 `js/api.js`，核对端点、方法、请求体、分页上限
- **E 页面接线**：本地链接存在、导航 星图/投稿、页脚、章节号、sitemap / robots / `_headers`
- **F 前端约定**：脚本顺序、无写死数据、无外链资源、无内联兜底数据、题库 / 音乐 / 署名
- **G 运行时可选项**：6 个主页面在 360 / 390 宽度零横向溢出、无 pageerror（后端不可用导致的网络错误已过滤）

`render.mjs` 需要 `playwright-core`（devDependency）与 Chromium：

```bash
npx playwright-core install chromium-headless-shell
# 本机参考后端联调时给页面 URL 追加 query：
SHOT_QUERY='?api=http://127.0.0.1:4180' npm run render
```

## 目录

```
.
├── index.html  explore.html  submit.html  quiz.html
│   book.html  report.html  post.html  review.html  404.html
├── sitemap.xml  robots.txt  _headers
├── css/
│   ├── tokens.css        设计令牌（纸面 / 墨色 / 表面 / 墨线 / 字体 / 间距 / 动效）
│   ├── base.css          重置、排版、纸感背景、布局、移动端与 WebView 兼容
│   ├── components.css    按钮 / 徽章 / 面板 / 行星 / 卡片 / 星榜 / 表单 / 弹层…
│   ├── books.css         读书元素：摊开的书 / 书脊 / 书架 / 纸页 / 书签 / 印章 / 藏书票 / 目录 / 页码
│   ├── page-home.css  page-explore.css  page-form.css  page-quiz.css  page-post.css
│   │   page-book.css  page-report.css  music.css
│   ├── page-tour.css     游客导览（纸签条 + 纸卡弹层 + 右下角「?」）
│   ├── page-clock.css    阅读时钟（右下角小钟 + 纸面板 + 7 日柱状图）
│   └── fx-extra.css      第 3 层细节动效（纸页轻翻 / 墨点淡入 / 按压感 / 光池呼吸）
├── js/
│   ├── config.js         唯一配置入口（后端地址、登录参数、分页、活动周期、星系预设）
│   ├── api.js            唯一数据出口（契约请求 + 归一化 + message 通道）
│   ├── auth.js           登录态（跳转后端登录 / 回跳 token / Cookie / 401 引导）
│   ├── ui.js             模板与组件（转义、行星、卡片、toast、modal、顶栏）
│   ├── fx.js             视效（墨点星野 / 进场揭示 / 轨迹 / 数字滚动）
│   ├── shell.js          常驻播放器外壳（跨页连播不中断）
│   ├── music.js          全站底栏播放条 + 播放详情
│   ├── book.js           查书页（同源百科代理 + 站内书目匹配）
│   ├── report.js         阅读报告页（7 枚勋章 + canvas 750×1334 分享图）
│   ├── tour.js           游客导览（首次进站纸签 + 纸卡分步）
│   ├── clock.js          阅读时钟（本机计时 + 7 日柱状图，写 rm-reading-time）
│   ├── powered.js        全站底部署名
│   ├── book3d.js         首页 3D 书交互
│   └── home.js  explore.js  submit.js  quiz.js  post.js  review.js
├── data/quiz.json        趣味问答题库（emoji 84 条 + 金句填空 84 条）
├── assets/music/         12 首收录曲 mp3 + 6 秒分段（seg/）
├── fonts/                宋体 / 黑体子集（woff）
├── assets/og-cover.png
└── tools/                serve.mjs  smoke.mjs  render.mjs
```

## 模块说明

### 音乐与跨页面连播

- 全站底部固定一条迷你播放条（脚本注入，页面不用写标记），点开是播放详情：大唱片、曲名、进度条、
  上一首 / 播放 / 下一首、播放模式、音量、曲目单。默认不播放，静音启动。
- **20 支曲子**：12 首站内 mp3（整首 + 6 秒分段，Safari 回退整首）+ 8 支 Web Audio 现场合成。
- 四种播放模式：列表循环 / 随机 / 单曲循环 / 自定义歌单；音量、模式、歌单存 `localStorage`。
- 跨页面连播靠 `js/shell.js`：顶层窗口只保留播放器与播放详情，正文放进同源 iframe，
  站内链接交给顶层用 `history.pushState` 记账；`file://`、`?noshell=1`、被外部 iframe 嵌入时自动降级为普通多页。

### 游客导览、阅读时钟与阅读报告

- **游客导览**（`js/tour.js` + `css/page-tour.css`）：第一次进站且未登录时，在音乐条上方给一条纸签；
  点「开始」才展开 4 步纸卡，按当前页讲这一章能做什么。走完写 `localStorage['rm-tour-v1']`，右下角留「?」可重看。
- **阅读时钟**（`js/clock.js` + `css/page-clock.css`）：右下角纸面小钟，点开是当前时间、阅读计时
  （自由或 25/45/60 分钟）、今天累计与总时长、最近 7 天柱状图；数据全在本机
  `localStorage['rm-reading-time']`。
- **我的阅读报告**（`report.html` + `js/report.js`）：把本机数据汇总成总时长、连续天数、**7 枚勋章**、
  读过的书；一键生成 750×1334 竖版分享图（canvas 画，保存 / 复制文案 / 系统分享）。勋章口径全部按真实数据算，不造假。

### 查书（`book.html` + `js/book.js` + 后端 `server/api/book.get.ts`）

- 搜索框接受书名 / 作者 / ISBN；经**后端 `GET /api/book?q=`** 查百度百科，浏览器不直连（避免 CORS 与反爬）
- 后端三级兜底：`api/openapi/BaikeLemmaCardApi` → `/item/` HTML（桌面 UA）→ `wapbaike`（移动 UA），
  6 秒总预算、10 分钟 isolate 缓存、q 去控制字符限 60 字、摘要 180 字、最多 6 条、**零密钥**
- 同时在本机匹配站内书目：命中就显示「站内已有 N 篇书评」并给可点的书评；未收录也照常展示百科结果
- 查不到或被反爬拦下时给明确的说明与「重试」，不会编造词条

## 设计

- **纸上星光**：米白纸底 + 墨色字 + 台灯暖光 + 星系深墨彩；行星是纯 CSS 画的（渐变 + 纹理 + 光环 + 纸面接触阴影），不加图片、不加请求
- **读书元素即组件**：`css/books.css` 提供 20 个造型组件（`.obook` `.book-spine` `.bookshelf` `.sheet` `.ribbon` `.stamp` `.exlibris` `.toc` `.pagenum` `.chap` `.quote-lead` `.rule-orn` `.marginalia` `.dropcap` `.lamp-pool` `.index-card`…）
- **动效**：墨点星野、流星墨痕、书签丝带、行星漂浮、进场揭示，全部尊重 `prefers-reduced-motion`
- **移动端优先**：360px 起可用，触屏目标 ≥40px，输入框 16px，毛玻璃有实底降级，`100svh` 有 `100vh` 回落

## 部署

线上只有 **GitHub Pages**：<https://sms-cosmo.github.io/the1068reading/>（`main` 分支根目录，push 后 30–90 秒重建）。
Cloudflare Pages 实例已拆除，仓库里的 `_headers` 仅作历史保留（GitHub Pages 不读它）。

- 站内 canonical / og:url / og:image、`sitemap.xml`、`robots.txt` 全部指向 GitHub Pages；
  换域名时要同步改这些位置。
- 审核台在 GitHub Pages 上是 `/reading-month/review.html`（没有无扩展名重写）；靠「站内无链接 +
  页面 `noindex` meta」屏蔽索引，`robots.txt` 故意不写这个地址。
- 页面只发跨域后端请求（列表 / 详情 / 投稿 / 登录 / 百科代理 / 审核）；后端需要配好 CORS 与登录回跳白名单
  （`constants/index.ts` 的 `apiAllowedOrigins` 里要有 `https://sms-cosmo.github.io`）。
- 查书的百科代理在后端 `server/api/book.get.ts`（`server/utils/baike.ts`），GitHub Pages 上不再需要 Pages Functions。
- 审核台的审核人身份来自 `/api/me` 返回的 `role` / `permissions`（含 `review` 即审核人）；
  后端没部署这些端点时，页面会停在「接口未接入 / 当前账号没有审核权限」，属于预期降级。

## 许可

内容（推荐语、数据）为活动用虚构内容；代码供校内活动使用。
12 首收录曲来自游戏 / 动画 OST，仅用于校内活动展示；如需长期公开托管，请确认版权或换成可商用素材。
