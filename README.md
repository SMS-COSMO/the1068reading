# COSMO 读书月 · 把书读成一片星空

2026 校园读书月活动站。主题是 **「纸上星光」**：底色是米白纸、字是墨色、光是台灯的暖光，星图只作为纸上的墨点与淡彩；内容上还是 **一本书是一颗行星，书籍分类是一个星系，推荐语是行星的轨道**。

读书的元素负责叙事：摊开的书、书架上的书脊、稿纸、书签丝带、藏书票、印章、目录行、页码。

纯静态站点——没有构建步骤、没有运行时依赖、没有打包，把整个目录丢到任意静态服务器（或 Cloudflare Pages / GitHub Pages / OSS / CDN）就能跑。

> 线上（主）：https://reading-month.pages.dev —— Cloudflare Pages，push 到 `main` 自动部署
> 线上（备）：https://yykkxx.github.io/reading-month/ —— GitHub Pages，同一份代码

---

## 页面

| 页面 | 说明 |
| --- | --- |
| `index.html` | 第一章 · 台灯下的书桌：标题右侧一本**可拖动、可翻开**的 3D 书、图书馆索引卡数据条、目录（四个入口）、卷首语、书架上的六本书（奖品）、四章流程。底部固定一条**灯下音乐**播放条（全站每一页都有，10 支曲子，**换页连播不中断**，默认不播放，点开是播放详情） |
| `explore.html` | 第二章 · 星图：流星信息流（摊开的观察本）、星系（书架上的一格）、行星带（目录检索：搜索/排序/筛选/加载更多）、星榜（藏书票） |
| `submit.html` | 第三章 · 发射台：稿纸表单、借阅卡式的「我的投稿」、状态印章、星榜名次 |
| `quiz.html` | 第四章 · 趣味问答：Emoji 猜书名 + 金句填空两种玩法，**每轮 15 题、题库 84 题随机抽**，纯前端，成绩存本机 |
| `ask.html` | 第五章 · 问书：AI 图书问答。问「读什么」「怎么读」「书评怎么写」，导读员会**先翻站内 60 本书、需要时再联网核对**，逐字回答；回答下带站内书卡、可点的追问和来源小字。页面上可切**模型**与**思考强度**，对话卡下方显示**今日剩余导读额度** |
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

站点有两条数据通道，切换只改 `js/config.js` 的 `SOURCE`：

| 模式 | 来源 | 适用 |
| --- | --- | --- |
| `demo`（默认） | `mock/api/feed.json` 静态快照 + `localStorage` 覆盖 | 演示、断网演示、本地开发 |
| `remote` | `API_BASE` 上的真实后端（契约见本地的 `api_from_backend.md`） | 接入学校内容接口后 |

demo 模式下**全部功能都能跑**：投稿、审核、点赞、评论、排名都存在本机 `localStorage`，刷新不丢。

趣味问答不依赖上面这套接口：题库是 `data/quiz.json`，成绩存 `localStorage` 的 `rm-quiz-v2`（最高分 / 最长连胜 / 最快一轮），断网也能玩；从旧版 `rm-quiz-v1` 自动迁移，10 分制最高分按比例折算成 15 分制。

重新生成演示数据（固定种子，可复现）：

```bash
node mock/gen-mock.mjs      # 覆盖写入 mock/api/feed.json
```

## 本地联调真实接口

```bash
node tools/mock-server.mjs          # 零依赖模拟后端，默认 4180（被占用自动 +1）
# 把 js/config.js 的 SOURCE 改成 'remote'，API_BASE 改成 http://127.0.0.1:4180
```

模拟后端实现了契约里的全部端点，外加登录、`/api/me` 与审核扩展端点（文件头有标注）。

## 测试

```bash
npm run test                        # 136 项契约测试（零依赖，自己起服务再杀）
node tools/render.mjs http://127.0.0.1:4173 .render
# 7 个页面 × 360/768/1440 截图 + facts.json（横向溢出 / 控制台错误 / 小触点 / 文档高度）
```

`render.mjs` 需要 `playwright-core`（devDependency），浏览器：`npx playwright-core install chromium-headless-shell`。

## 目录

```
.
├── index.html  explore.html  submit.html  quiz.html  post.html  review.html  404.html
├── css/
│   ├── tokens.css        设计令牌（纸面 / 墨色 / 表面 / 墨线 / 字体 / 间距 / 动效）
│   ├── base.css          重置、排版、纸感背景、布局、移动端与 WebView 兼容
│   ├── components.css    按钮 / 徽章 / 面板 / 行星 / 卡片 / 星榜 / 表单 / 弹层…
│   ├── books.css         读书元素：摊开的书 / 书脊 / 书架 / 纸页 / 书签 / 印章 / 藏书票 / 目录 / 页码
│   ├── page-home.css  page-explore.css  page-form.css  page-quiz.css  page-post.css
├── js/
│   ├── config.js         唯一配置入口（数据源、后端地址、星系预设、活动周期）
│   ├── api.js            数据层（demo/remote 双通道 + 归一化 + 消息通道）
│   ├── auth.js           登录态（SSO 回跳 / demo 身份 / requireLogin）
│   ├── ui.js             模板与组件（转义、行星、卡片、toast、modal、顶栏）
│   ├── fx.js             视效（墨点星野 / 进场揭示 / 轨迹 / 数字滚动）
│   ├── shell.js        常驻播放器外壳（跨页连播不中断）
│   ├── home.js  explore.js  submit.js  review.js  quiz.js  post.js  ask.js
├── data/quiz.json        趣味问答题库（emoji 84 条 + 金句填空 84 条）
├── mock/                 gen-mock.mjs + api/feed.json
├── tools/                mock-server.mjs  smoke.mjs  render.mjs
├── fonts/                宋体/黑体子集（woff）
├── assets/og-cover.png
├── robots.txt  sitemap.xml  _headers
```

## AI 导读员（问书）

`ask.html` 的问答只请求**同源** `/api/chat`，由 Cloudflare Pages Function 原样转发给一个**没有公网地址的 Worker**（服务绑定），再由 Worker 调用四个**免密钥**的 OpenAI 兼容上游：

```
浏览器 → /api/chat（Pages Function，只转发） → reading-month-ai（Worker，无 route / workers.dev 关闭）
                                              ├─ 系统提示词 + 站内书目（60 本快照）
                                              ├─ 站内检索工具 site_search（本地快照，不联网）
                                              ├─ 智能预检索 + 模型可调用的 web_search 工具（具体书的事实才查网）
                                              ├─ 输入审核（注入 / 越权 / 违规词 / 300 字上限）
                                              ├─ 流式输出审核（网址 / 邮箱 / 手机号 / 代码块 / 900 字上限）
                                              ├─ 限流、并发与每日额度（单 IP 4/分、25/时，全局 800/天，并发 3 排队）
                                              └─ 上游轮换：Kilo 匿名层 → OVHcloud → Pollinations → KeylessAI
                                                 429 / 402 / 5xx / 空输出都会自动换下一个并冷却
```

- 系统提示词与审核词表**只存在于 Worker**，不会随静态站公开
- **Agent 工作流**：先判断「找书 / 聊书 / 写书评 / 核对事实」四类意图；站内书目、分类榜首、点赞 / 评论 / 浏览榜优先注入，站内数据可靠，不需要联网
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

十支曲子，分两类：

| 类型 | 曲子 | 怎么发声 |
| --- | --- | --- |
| 收录曲 | 生命流（3:16）、织于雾中的吟咏（2:15） | `assets/music/*.mp3`（共 13MB），`<audio>` 播放后接进 Web Audio 的音量/电平链路 |
| 现场合成 | 台灯下的第一页、雨落书脊、旧信纸、夜航星图、木桌与茶、翻页的风、月光落在索引卡上、闭馆前十分钟 | `js/music.js` 用振荡器实时合成：钢琴感主音（三角波 + 正弦泛音）、失谐锯齿弦乐垫、正弦低音、稀疏铃 + 脚本生成的 2.2 秒卷积混响，总线经压缩器到扬声器 |

- 默认**静音**：`AudioContext` 与 `<audio>` 都只在用户点「播放」时创建（浏览器要求手势），刷新后不会自动响
- **四种播放模式**（详情里的选择框）：
  - 列表循环 `repeat-all`：十支按顺序放，到头绕回
  - 随机播放 `shuffle`：shuffle bag，一轮不重复，听完再洗
  - 单曲循环 `repeat-one`：只影响「放完自动接」，手动上一首/下一首照样换曲
  - **自定义歌单 `custom`**：只放勾选过的曲子，内部还能选「顺序播放 / 随机播放」；**默认勾选的就是两首收录曲**，勾选框在曲目单里，至少留一首
- **进度条可拖**：收录曲改 `<audio>.currentTime`；合成曲重排到那一拍（旋律的随机状态一起追过去），拖完继续发声。服务器支持 HTTP Range 时是即时的；Cloudflare Pages 的静态资源不支持 Range，此时会先把整首下载成 blob（提示「稍等一下」），下完再拖就即时，且同一首会复用，不会再下载
- 收录曲走独立增益（`fileGain` 0.26）：320kbps 母带比合成曲响一个数量级，不压一下切歌会突然变响
- 音量（默认 55%）、播放模式、自定义歌单与顺序都存 `localStorage`（`rm-music-vol` / `rm-music-mode` / `rm-music-picks` / `rm-music-order`），下次打开还是你的设置
- 问书页有对话时，底栏会收成右下角一颗 52px 悬浮唱片钮，给输入条让位；`#music` 深链可直接展开详情（仍然不会自己播）
- 页面切到后台自动暂停；老浏览器不支持 Web Audio 时按钮禁用并给中文提示

> 两首收录曲是用户提供的游戏 OST（明日方舟 / 原神），仅用于校内活动演示；如果要长期公开托管，请确认版权或换成可商用素材。

## 设计

- **纸上星光**：米白纸底 + 墨色字 + 台灯暖光 + 星系深墨彩；`hsl(var(--hue) S% L%)` 的明度一律 ≤ 50（浅底才有对比度），阴影用暖褐不用纯黑
- **读书元素即组件**：`css/books.css` 提供 20 个造型组件（`.obook` `.book-spine` `.bookshelf` `.sheet` `.ribbon` `.stamp` `.exlibris` `.toc` `.pagenum` `.chap` `.quote-lead` `.rule-orn` `.marginalia` `.dropcap` `.lamp-pool` `.index-card`…），页面只负责摆放
- 行星是纯 CSS 画的（渐变 + 表面纹理 + 光环 + 纸面接触阴影），不加图片、不加请求
- 首页首屏标题右侧有一本纯 CSS 3D 的书（无 three.js、无模型文件）：可上下左右拖动旋转、点击翻开，闭合 / 摊开 / 翻页三态自动轮换；`prefers-reduced-motion` 下不自动播放
- 音乐走 `js/music.js`：八支**浏览器现场合成**（Web Audio，不加载文件、不联网），加两首站内 mp3；全站底部播放条 + 播放详情，默认不播放，四种模式（含自定义歌单），音量/模式/歌单存本机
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
