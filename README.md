# COSMO 读书月 · 把书读成一片星空

2026 校园读书月活动站。主题是 **「纸上星光」**：底色是米白纸、字是墨色、光是台灯的暖光，星图只作为纸上的墨点与淡彩；内容上还是 **一本书是一颗行星，书籍分类是一个星系，推荐语是行星的轨道**。

读书的元素负责叙事：摊开的书、书架上的书脊、稿纸、书签丝带、藏书票、印章、目录行、页码。

纯静态站点——没有构建步骤、没有运行时依赖、没有打包，把整个目录丢到任意静态服务器（或 Cloudflare Pages / GitHub Pages / OSS / CDN）就能跑。

> **归档说明（2026-12-01）**：本仓库已归档为只读存档——Cloudflare Pages 项目与 Workers AI 后端实例已删除，
> `reading-month.pages.dev` / `/api/chat` 不再提供服务；下文「部署」「档案」两节保留为当时的记录。
> 备份站：https://yykkxx.github.io/reading-month/ —— GitHub Pages，同一份代码（问书页为演示模式）

---

## 页面

| 页面 | 说明 |
| --- | --- |
| `index.html` | 第一章 · 台灯下的书桌：标题右侧一本**可拖动、可翻开**的 3D 书、图书馆索引卡数据条、目录（六个入口）、卷首语、书架上的六本书（奖品）、四章流程、阅读报告入口。底部固定一条**灯下音乐**播放条（全站每一页都有，20 支曲子，**换页连播不中断**，默认不播放，点开是播放详情） |
| `explore.html` | 第二章 · 星图：流星信息流（摊开的观察本）、星系（书架上的一格）、行星带（目录检索：搜索/排序/筛选/加载更多）、星榜（藏书票） |
| `submit.html` | 第三章 · 发射台：稿纸表单、借阅卡式的「我的投稿」、状态印章、星榜名次 |
| `quiz.html` | 第四章 · 趣味问答：Emoji 猜书名 + 金句填空两种玩法，**每轮 15 题、题库 84 题随机抽**，纯前端，成绩存本机 |
| `ask.html` | 第五章 · 问书：AI 图书问答。**先显示思考链**（读懂问题 → 决定要不要查资料 → 检索 → 拿到资料再想想 → 开始回答，可折叠回看），支持**多轮检索**；回答下带站内书卡、可点的追问和来源小字。页面上可切**模型**与**思考强度**，对话卡下方显示**今日剩余导读额度**。未登录每天 5 次，登录不限 |
| `book.html` | 第六章 · 查书：书名 / 作者 / ISBN 都能查。先看**百度百科**词条摘要（经同源 `/api/book` 代理，三级兜底），站里收录过的同时列出同学的书评；没收录的、查不到的，页面下方的「AI 查询」一键带到问书页用 AI 查 |
| `report.html` | 第七章 · 我的阅读报告：总阅读时长、连续天数、荣耀勋章（8 枚，按本机真实数据点亮）、读过的书；**一键生成 750×1334 朋友圈分享图**（保存图片 / 复制文案 / 系统分享） |
| `post.html` | 行星详情：一整页书（首字下沉、大引号、图书卡、页边批注、评论） |
| `404.html` | 「这一页被撕掉了」 |

> 审核台是**内部页**，不提供任何站内入口（导航、页脚、首页舱门、账号卡里都没有链接），由审核人直接访问固定地址。

## 快速开始

```bash
npm run serve
# 打开 http://127.0.0.1:4173/index.html
```

`npm run serve`（`tools/serve.mjs`）是**支持 HTTP Range** 的静态服务器：收录曲 mp3 的进度条能拖到任意位置。
`python3 -m http.server` 不支持 Range，拖进度会退回开头，测播放器时别用它。

`file://` 直接双击也能看：读不到 `mock/api/feed.json` 时会自动降级为内置示例数据（不白屏）。

## 数据

**数据通道由 URL 决定**（`RM.dataMode()`，2026-11-30 起的口径）：

| URL | 通道 | 来源 |
| --- | --- | --- |
| 带 `?type=test` | `demo` | `mock/api/feed.json` 静态快照 + `localStorage` 覆盖，可离线完整演示 |
| 不带 `type`，或带其它任何值 | `remote` | `js/config.js` 里的 `API_BASE`（真实后端，契约见 `api_from_backend.md`） |
| 本机 `localhost` / `127.0.0.1` / `file://` 且没带 `type` | `demo` | 本地开发与截图验收的便利默认；想在本机联调真接口用 `?type=api` |

判断结果会记进 `sessionStorage`，所以站内点几次链接都不会丢模式；关掉标签页再进来就重新按 URL 判断。

- **真实后端连不上时是明确的错误空态**，不会偷偷换成示例数据：页面会提示「校园接口暂时连不上」并告诉你「地址后加 `?type=test` 可以先看示例数据」。这是刻意的——线上到底是哪条通道必须一眼能看出来。
- 本机联调真实接口：`node tools/mock-server.mjs`（默认 4180），然后访问 `?type=api&api=http://127.0.0.1:4180`（`?api=` 会覆盖 `API_BASE`，同样记在 sessionStorage）。
- demo 模式下**全部功能都能跑**：投稿、审核、点赞、评论、排名都存在本机 `localStorage`，刷新不丢。

趣味问答不依赖上面这套接口：题库是 `data/quiz.json`，成绩存 `localStorage` 的 `rm-quiz-v2`（最高分 / 最长连胜 / 最快一轮），断网也能玩；从旧版 `rm-quiz-v1` 自动迁移，10 分制最高分按比例折算成 15 分制。

重新生成演示数据（固定种子，可复现）：

```bash
node mock/gen-mock.mjs      # 覆盖写入 mock/api/feed.json
```

## 本地联调真实接口

```bash
node tools/mock-server.mjs          # 零依赖模拟后端，默认 4180（被占用自动 +1）
# 打开 http://127.0.0.1:4173/explore.html?type=api&api=http://127.0.0.1:4180
```

`?api=<base>` 会覆盖 `API_BASE`（记进 sessionStorage，站内跳转不丢），不用改文件就能在同一台机器上对比两条通道。
模拟后端实现了契约里的全部端点，外加登录、`/api/me` 与审核扩展端点（文件头有标注）。

## 测试

```bash
npm run test                        # 167 项契约测试（零依赖，自己起服务再杀）
node tools/render.mjs http://127.0.0.1:4173 .render
# 9 个页面 × 360/768/1440 截图 + facts.json（横向溢出 / 控制台错误 / 小触点 / 文档高度）
```

本地验收脚本在 `.render/`（不入库）：`final2.mjs`（9 页 × 8 宽零溢出零报错）、`chrome-check.mjs`（署名/时钟/导览/底栏全站）、`tour-check.mjs`、`report-check.mjs`、`book-check.mjs`、`ask-chain.mjs`、`ai-local-check.mjs`、`music-check.mjs`、`remote-check.mjs`（数据通道 A/B/C/D 四组）、`shell-check.mjs`。

`render.mjs` 需要 `playwright-core`（devDependency），浏览器：`npx playwright-core install chromium-headless-shell`。

## 目录

```
.
├── index.html  explore.html  submit.html  quiz.html  ask.html  book.html  report.html  post.html  review.html  404.html
├── css/
│   ├── tokens.css        设计令牌（纸面 / 墨色 / 表面 / 墨线 / 字体 / 间距 / 动效）
│   ├── base.css          重置、排版、纸感背景、布局、移动端与 WebView 兼容
│   ├── components.css    按钮 / 徽章 / 面板 / 行星 / 卡片 / 星榜 / 表单 / 弹层…
│   ├── books.css         读书元素：摊开的书 / 书脊 / 书架 / 纸页 / 书签 / 印章 / 藏书票 / 目录 / 页码
│   ├── page-home.css  page-explore.css  page-form.css  page-quiz.css  page-post.css
│   │   page-ask.css  page-book.css  page-report.css  music.css
│   ├── page-tour.css     游客导览（纸签条 + 纸卡弹层 + 右下角「?」）
│   ├── page-clock.css    阅读时钟（右下角小钟 + 纸面板 + 7 日柱状图）
│   ├── fx-extra.css      第 3 层细节动效（纸页轻翻 / 墨点淡入 / 按压感 / 光池呼吸）
├── js/
│   ├── config.js         唯一配置入口（数据源、后端地址、星系预设、活动周期）
│   ├── api.js            数据层（demo/remote 双通道 + 归一化 + 消息通道）
│   ├── auth.js           登录态（SSO 回跳 / demo 身份 / requireLogin）
│   ├── ui.js             模板与组件（转义、行星、卡片、toast、modal、顶栏）
│   ├── fx.js             视效（墨点星野 / 进场揭示 / 轨迹 / 数字滚动）
│   ├── shell.js        常驻播放器外壳（跨页连播不中断）
│   ├── music.js        全站底栏播放条 + 播放详情（自注入 DOM，20 支曲子）
│   ├── ai-local.js     浏览器侧 AI 引擎（本机反代可选、默认关闭 + 客户端 agent 循环 + 冷却）
│   ├── book.js         查书页（百科代理 + 站内书目匹配 + AI 查询入口）
│   ├── report.js       阅读报告页（勋章判定 + canvas 750×1334 分享图）
│   ├── tour.js         游客导览（首次进站纸签 + 4 步纸卡）
│   ├── clock.js        阅读时钟（本机计时 + 7 日柱状图，写 rm-reading-time）
│   ├── powered.js      全站底部署名（Powered by yykkxx/DeepSeek v4.1 flash 1017）
│   ├── home.js  explore.js  submit.js  review.js  quiz.js  post.js  ask.js
├── functions/api/        chat.js（转发给私有 Worker）· book.js（百度百科代理，三级兜底）
├── data/quiz.json        趣味问答题库（emoji 84 条 + 金句填空 84 条）
├── mock/                 gen-mock.mjs + api/feed.json
├── tools/                mock-server.mjs  smoke.mjs  render.mjs
├── fonts/                宋体/黑体子集（woff）
├── assets/og-cover.png
├── robots.txt  sitemap.xml  _headers
```

## AI 导读员（问书）

`ask.html` 的问答按优先级走：

1. **Worker（同源 `/api/chat`）**——主力。Cloudflare Pages Function 只做转发，真正的 AI 逻辑在一个**没有公网地址的 Worker** 里，上游四档：
   1. **OpenCode Zen 免费车道（服务端反代）**：Worker 自己带官方 CLI 指纹去 `opencode.ai/inference/openai/v1` 拿免费模型，不需要 Key、不需要登录，也不依赖访问者设备装任何东西。额度按**出口 IP** 算，用完回 429 → 整组冷却（Retry-After，夹在 10 分钟–6 小时）→ 换下一档。
   2. **自建反代（可选）**：`OPENCODE_FREE_PROXY`（免费车道）或 `OPENCODE_ZEN_*` / `KIRO_*`（自建反代）指向**公网可达**的 OpenAI 兼容地址；仓库里附了 `worker-ai/tools/local-proxy.mjs`（零依赖 Node，跑在本机或 VPS）。
   3. **Workers AI**：`@cf/meta/llama-3.3-70b-instruct-fp8-fast` → `@cf/meta/llama-4-scout-17b-16e-instruct` → `@cf/qwen/qwen3.8-27b`。
   4. **公共免密钥池**：Kilo / OVH / Pollinations / KeylessAI。
2. **浏览器直连本机反代（可选，默认关闭）**——`js/ai-local.js`。`js/config.js` 的 `AI.localGateways` 默认是空数组（用户明确说过「本机啥也没有」，所以不探测 `127.0.0.1`）；要启用得手动写 `localStorage['rm-ai-local'] = '["http://127.0.0.1:8899/v1"]'`（页面暂时没有设置 UI）。
3. **演示模式**——连 Worker 也不通（GitHub Pages / 本地静态服务器）：用站内书目做匹配回答并明确标注，思考链也照样演。

> 实测记录（2026-12-01）：`opencode.ai` 免费车道从 **Cloudflare 出口** 调 `/models` 是 200，但 `/chat/completions` 全是 `429 FreeUsageLimitError`（住宅 IP 同时段也被限流，`Retry-After: 5101`）。免费额度按出口 IP 算，数据中心 IP 基本常年被限，所以线上真正出字的通常是 Workers AI / Kilo / OVH。这不是代码问题，是上游策略；自建反代 / 浏览器直连才有机会吃到免费额度。

Pages Function 只做转发，Worker 内部长这样：

```
浏览器 → /api/chat（Pages Function，只转发） → reading-month-ai（Worker，无 route / workers.dev 关闭）
                                              ├─ 系统提示词 + 站内书目（60 本快照）
                                              ├─ 站内检索工具 site_search（本地快照，不联网）
                                              ├─ 智能预检索 + 模型可调用的 web_search 工具（具体书的事实才查网）
                                              ├─ 输入审核（注入 / 越权 / 违规词 / 300 字上限）
                                              ├─ 流式输出审核（网址 / 邮箱 / 手机号 / 代码块 / 900 字上限）
                                              ├─ 限流、并发与每日额度（单 IP 4/分、25/时，全局 800/天，并发 3 排队）
                                              └─ 上游轮换：免费车道(ocfree) → 自建反代(oczen/kiro) → Workers AI(cf) → Kilo/OVH/Pollinations/KeylessAI
                                                 429 / 402 / 5xx / 超时 / 空输出都会自动换下一个并冷却
```

- 系统提示词与审核词表**只存在于 Worker**，不会随静态站公开
- **思考链（v4）**：回答前先跑一个真正的 agent 循环——`think 读懂问题` → `decide 要不要查资料（带理由）` → `search 检索（最多 6 条，只给标题/域名/摘要）` → `think 拿到资料再核对` → 再决定要不要补查一轮（`low` 1 轮 / `medium` 2 轮 / `high` 3 轮）→ `delta` 逐字回答。界面上是一条**可折叠的时间线**（跑完收成「查了 1 轮资料 · 用时 3.9 秒」），点开能看到每轮搜了什么、读到几条。所有对外文案都 ≤24 字，**不发模型原始 reasoning token**；判定失败（429 / 输出解析不了）会降级成关键词启发式并标 `degraded`，绝不会因此放弃整条回答
- **访客额度**：不登录每浏览器每天 **5 次**（`localStorage['rm-ask-quota']`，跨天归零），登录后不限；5 次用完输入框禁用并给登录按钮。它与后端闸门（`今日导读额度剩余 N 次`）是两套数字，文案上分得很清楚
- **Agent 工作流**：站内书目、分类榜首、点赞 / 评论 / 浏览榜优先注入，站内数据可靠，不需要联网
- 每个回答会提取站内书做成**书卡**（书名 / 作者 / 分类 / 站内书评篇数 / 点赞，可点进书评），再给 2–3 条**可点追问**；下面一行小字显示实际模型、思考强度与是否联网
- 页面上可以选**模型**（默认「自动」）和**思考强度**（低 / 中 / 高，默认中）；强度决定回答长度、检索轮数与是否把 `reasoning` 传给上游
- 对话卡下方显示「今日导读额度剩余 N 次 · 本分钟还可问 M 次」（本站闸门，不代表上游额度）
- 回答由 AI 生成，可能出错，页面已标注「结论请以原书为准」；问题内容会发送到上述公开 AI 上游用于生成回答，不做其他留存
- GitHub Pages 备份站和本地（没有 Pages Functions）会自动进「演示模式」，用站内书目做匹配回答，并明确标注

## 跨页面连播（常驻外壳 `js/shell.js`）

多页静态站点点一个链接就会换掉整个 document，`<audio>` 和 `AudioContext` 也会跟着销毁。
`js/shell.js` 把播放器留在最外层：**顶层窗口只做一件事——管播放条与播放详情**，正文由一个
同源 iframe 承担，链接点击由 iframe 内的脚本交给顶层，用 `history.pushState` 记账、
`location.replace` 换内容。于是：

- **音乐跨页面不中断**：顶层 document 不换，`<audio>` / Web Audio 一直活着；
- 地址栏、前进 / 后退、刷新、深链（`?id=` / `#hash`）都还是普通页面行为，还能记住每页滚动位置；
- 页面脚本不用改：iframe 里就是一次正常整页加载，每页功能与单页时完全一致；
- 顶层只跑 `config/ui/auth/api/fx` 和 `music.js`，页面脚本在顶层主动让位，不会重复取数；
- 播放详情打开时 iframe 设为 `inert`，焦点和触控都留在对话框里；
- `file://`、`?noshell=1`、被外部 iframe 嵌入时自动降级为普通多页模式，页面照常可用。

## 灯下音乐（全站底部播放条）

**每一页底部**都固定一条迷你播放条（脚本自己注入，页面不用写标记），点它展开**播放详情**：
大唱片、曲名、进度条、上一首 / 播放 / 下一首、播放模式、音量、曲目单。默认不播放。

**20 支曲子**，分两类：

| 类型 | 曲子 | 怎么发声 |
| --- | --- | --- |
| 收录曲（12 首 mp3） | 生命流（3:16）、织于雾中的吟咏（2:15）、故乡、昔涟、远航星的告别、天球、花骨朵、浮舟、编织光流、原野追逐、琴弦啊，琴弦、连烦恼也融入天空 | `assets/music/*.mp3`（整首，46 MB，给 Safari 回退）+ `assets/music/seg/<id>/NNN.mp3`（每 6 秒一段，415 段，45 MB，给 MediaSource 流式播放）；两条路都接进 Web Audio 的音量/电平链路 |
| 现场合成（8 支） | 台灯下的第一页、雨落书脊、旧信纸、夜航星图、木桌与茶、翻页的风、月光落在索引卡上、闭馆前十分钟 | `js/music.js` 用振荡器实时合成：钢琴感主音（三角波 + 正弦泛音）、失谐锯齿弦乐垫、正弦低音、稀疏铃 + 脚本生成的 2.2 秒卷积混响，总线经压缩器到扬声器 |

- 默认**静音**：`AudioContext` 与 `<audio>` 都只在用户点「播放」时创建（浏览器要求手势），刷新后不会自动响
- **四种播放模式**（详情里的选择框）：
  - 列表循环 `repeat-all`：按顺序放，到头绕回
  - 随机播放 `shuffle`：shuffle bag，一轮不重复，听完再洗
  - 单曲循环 `repeat-one`：只影响「放完自动接」，手动上一首/下一首照样换曲
  - **自定义歌单 `custom`**：只放勾选过的曲子，内部还能选「顺序播放 / 随机播放」；**默认勾选的是全部 12 首收录曲**，勾选框在曲目单里，至少留一首
- **收录曲真流式播放**（2026-12-01）：能力探测 `MediaSource.isTypeSupported('audio/mpeg')` 后走 **MediaSource**——把整首切成 6 秒一段，按需顺序 append、`timestampOffset` 对齐真实曲内时间，缓冲区间就是真实时间轴：
  - **不用等整首**：预取只领先约 18 秒（3 段），点播放后第一段下完就出声；
  - **暂停真的停**：暂停/切歌立即 abort 正在跑的分段请求，已缓冲的保留，恢复不重下（实测 400 kbps 下暂停 6 秒下载 0 KB，旧版会继续拉 300 KB）；
  - **拖进度只取目标段**：Cloudflare Pages **不支持 HTTP Range** 也不影响——拖到 50%/85%/回拖 20% 实测都是 ~2.3 秒、只多取 93 KB（旧版要整首 4.4 MB 下完，慢网下 25 秒都跳不过去）；
  - Safari 不支持 MSE 音频时回退 `<audio src=整首>` 渐进播放；无 Range 时拖进度只 fetch 目标那一段做 blob，再按 2 段一块续上（换源约 100 ms 空隙）；
  - 合成曲拖进度还是「重排到那一拍」（旋律的随机状态一起追过去）
- 收录曲走独立增益（`fileGain` 0.26）：320kbps 母带比合成曲响一个数量级，不压一下切歌会突然变响
- 音频走 `_headers` 的 `Cache-Control: public, max-age=31536000, immutable`（整首与分段内容都不会变）：回拖听过的段落、重复访问都不再回源。**换歌/重新切段必须改文件名或目录名**，否则老缓存会一直生效（见 `assets/music/README.md`）
- 音量（默认 55%）、播放模式、自定义歌单与顺序都存 `localStorage`（`rm-music-vol` / `rm-music-mode` / `rm-music-picks` / `rm-music-order`），下次打开还是你的设置
- 问书页有对话时，底栏会收成右下角一颗 52px 悬浮唱片钮，给输入条让位：**位置不再写死**，`js/music.js` 的 `measureComposer()` 会把输入条实测高度写进 `--ask-composer-h`，`css/music.css` 用 `calc()` 跟着走，输入条怎么变都不会压住小球；`#music` 深链可直接展开详情（仍然不会自己播）
- 页面切到后台自动暂停；老浏览器不支持 Web Audio 时按钮禁用并给中文提示

> 12 首收录曲是用户提供的游戏 / 动画 OST（明日方舟、原神、崩坏星穹铁道、鸣潮、Ave Mujica、星际穿越等），仅用于校内活动演示；如果要长期公开托管，请确认版权或换成可商用素材。

## 设计

- **纸上星光**：米白纸底 + 墨色字 + 台灯暖光 + 星系深墨彩；`hsl(var(--hue) S% L%)` 的明度一律 ≤ 50（浅底才有对比度），阴影用暖褐不用纯黑
- **读书元素即组件**：`css/books.css` 提供 20 个造型组件（`.obook` `.book-spine` `.bookshelf` `.sheet` `.ribbon` `.stamp` `.exlibris` `.toc` `.pagenum` `.chap` `.quote-lead` `.rule-orn` `.marginalia` `.dropcap` `.lamp-pool` `.index-card`…），页面只负责摆放
- 行星是纯 CSS 画的（渐变 + 表面纹理 + 光环 + 纸面接触阴影），不加图片、不加请求
- 首页首屏标题右侧有一本纯 CSS 3D 的书（无 three.js、无模型文件）：可上下左右拖动旋转、点击翻开，闭合 / 摊开 / 翻页三态自动轮换；`prefers-reduced-motion` 下不自动播放
- 音乐走 `js/music.js`：八支**浏览器现场合成**（Web Audio，不加载文件、不联网）+ 十二首站内 mp3（6 秒分段 + MediaSource 流式，Safari 回退整首渐进）；全站底部播放条 + 播放详情，默认不播放，四种模式（含自定义歌单），音量/模式/歌单存本机
- 动效：墨点星野、流星墨痕、书签丝带、行星漂浮、进场揭示，全部尊重 `prefers-reduced-motion`
- 移动端优先：360px 起可用，触屏目标 ≥40px，输入框 16px，毛玻璃有实底降级，`100svh` 有 `100vh` 回落

## 部署

两个平台共用同一个仓库，推送到 `main` 后自动部署：

| 平台 | 地址 | 重建时间 |
| --- | --- | --- |
| Cloudflare Pages（主） | https://reading-month.pages.dev | 30–60 秒 |
| GitHub Pages（备） | https://yykkxx.github.io/reading-month/ | 30–90 秒 |

> 只有 Cloudflare Pages 上有 `/api/chat`（Pages Functions + 服务绑定）；GitHub Pages 是纯静态备份，问书页在那里是演示模式。

注意 Cloudflare Pages 会把 `/xxx.html` 308 重定向到 `/xxx`（站内链接不用改，浏览器会跟）。`_headers` 只对 Cloudflare Pages 生效。

也可以直接把这个目录同步到任意静态托管；注意 `remote` 模式下后端需要配好 CORS 与登录回跳。

## 许可

内容（推荐语、数据）为演示用虚构内容；代码供校内活动使用。

## 游客导览、阅读时钟与阅读报告

### 游客导览（`js/tour.js` + `css/page-tour.css`）

第一次进站、且没登录的游客，会在音乐条上方看到一条纸签：「第一次来？30 秒看懂这里」。
点「开始」才展开导览——4 步纸卡，按**当前这一页**讲：这里是哪一章、能做什么、下一步去哪，
顺带告诉你音乐在下面、阅读时钟在右下角。走完写 `localStorage['rm-tour-v1']='done'`，从此不再自动弹；
右下角留一个很小的「?」可以随时重看，「不再显示」会把「?」也收掉。已登录用户完全不打扰。

- 只在最外层跑（外壳 iframe 里不会来第二份），底边读 `--rm-dock-off`，**永远不会压住底部音乐条**
- `role="dialog" aria-modal` + 焦点陷阱 + Esc 可关 + 关掉后焦点归还；`prefers-reduced-motion` 下无动画

### 阅读时钟（`js/clock.js` + `css/page-clock.css`）

右下角一枚纸面小钟（46px，和音乐悬浮球错开）：点开是当前时间（大字 + 秒 + 今天几号周几）、
阅读计时（开始 / 暂停 / 继续 / 结束，自由或 25 / 45 / 60 分钟番茄）、今天累计与累计总时长、最近 7 天小柱状图。

- 计时用**时间戳差值**累计，不靠每秒 +1 的计数器，页面卡一下也不会少算
- 页面隐藏（`visibilitychange`）时自动暂停并立刻结算，回到前台**不会**自己接着走
- 数据全在本机：`localStorage['rm-reading-time'] = {days:{'YYYY-MM-DD':秒}, total:秒, sessions:n}`，
  顺带记 `rm-footprint-v1`（逛过哪几个星系、有没有夜读）给阅读报告的勋章用

### 我的阅读报告（`report.html` + `js/report.js`）

把本机真实数据汇总成一页：总阅读时长、连续阅读天数、8 枚荣耀勋章（已获得亮、未获得灰并给进度提示）、
读过的书与共鸣数。**一键生成 750×1334 竖版分享图**（canvas 画，纸面底 + 墨字 + 勋章印章感 + 站名），
可以「保存图片」（`a.download`）或「复制文案」；微信内置浏览器里提示「长按图片保存后发朋友圈」，
`navigator.share` 可用时优先走系统分享。不引第三方库、不用外链图片。

勋章口径（全部从真实数据算，不造假）：初次翻开（有任意阅读记录）、夜读人（22 点后读过）、
七日不辍（连续 7 天）、书评家（站内有通过的书评）、问道者（问过 3 次以上）、
星系漫游者（逛过 3 个不同星系）、十五题全对（趣味问答拿满分）、满页灯火（总时长 ≥ 5 小时）。

### 查书（`book.html` + `js/book.js` + `functions/api/book.js`）

- 搜索框接受书名 / 作者 / ISBN；先经**同源 `/api/book`** 查百度百科，浏览器不直连（避免 CORS 与反爬）
- Function 里三级兜底：`api/openapi/BaikeLemmaCardApi` → `/item/` HTML（桌面 UA）→ `wapbaike`（移动 UA），
  6 秒总预算、10 分钟 isolate 缓存、q 去控制字符限 60 字、摘要 180 字、最多 6 条、**零密钥**
- 同时在本机匹配站内 60 本书：命中就显示「站内已有 N 篇书评」并给可点的书评；未收录也照常展示百科结果
- 查不到或被反爬拦下时，页面下方「AI 查询」区把当前词带到 `ask.html?q=…`，由导读员联网回答
- `?type=test` 走本地示例数据并明确标注；站内书目取不到时安静降级，不报错不空屏

> 署名：全站底部一行小字 `Powered by yykkxx/DeepSeek v4.1 flash 1017`（`js/powered.js` 注入，有页脚进页脚、没页脚贴音乐条上方）。
