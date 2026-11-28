# COSMO 读书月 · 把书读成一片星空

2026 校园读书月活动站。把读书月做成一片宇宙星图：**一本书是一颗行星，书籍分类是一个星系，推荐语是行星的轨道**。

纯静态站点——没有构建步骤、没有运行时依赖、没有打包，把整个目录丢到任意静态服务器（或 GitHub Pages / OSS / CDN）就能跑。

> 线上（主）：https://reading-month.pages.dev —— Cloudflare Pages，push 到 `main` 自动部署
> 线上（备）：https://yykkxx.github.io/reading-month/ —— GitHub Pages，同一份代码
> 接手开发请先读仓库外的 `agent.md` / `plan.md`（本地交接文档，不随仓库发布）。

---

## 页面

| 页面 | 说明 |
| --- | --- |
| `index.html` | 首屏星门：活动介绍、数据条、三个舱门、六个特色奖品、四步流程 |
| `explore.html` | 展示区·星图：流星信息流（可点开观测窗）、星系星云、行星带（搜索/排序/筛选/加载更多）、星榜 |
| `submit.html` | 投稿区·发射台：写推荐语、选星系、看我的投稿与审核状态、星榜名次 |
| `review.html` | 审核区·指挥舱：待审队列、通过 / 驳回（原因必填）、审核统计 |
| `post.html` | 行星详情：书名信息、推荐语全文、点赞、观测记录（评论）、同星系行星 |
| `404.html` | 坐标丢失页 |

## 快速开始

```bash
python3 -m http.server 4173
# 打开 http://127.0.0.1:4173/index.html
```

`file://` 直接双击也能看：读不到 `mock/api/feed.json` 时会自动降级为内置示例数据（不白屏）。

## 数据

站点有两条数据通道，切换只改 `js/config.js` 的 `SOURCE`：

| 模式 | 来源 | 适用 |
| --- | --- | --- |
| `demo`（默认） | `mock/api/feed.json` 静态快照 + `localStorage` 覆盖 | GitHub Pages 演示、断网演示、本地开发 |
| `remote` | `API_BASE` 上的真实后端（契约见仓库外的 `api_from_backend.md`） | 接入学校内容接口后 |

demo 模式下**全部功能都能跑**：投稿、审核、点赞、评论、排名都存在本机 `localStorage`，刷新不丢。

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
npm run test                        # 99 项契约测试（零依赖，自己起服务再杀）
node tools/render.mjs http://127.0.0.1:4173 .render
# 5 个页面 × 360/768/1440 截图 + facts.json（横向溢出 / 控制台错误 / 小触点 / 文档高度）
```

`render.mjs` 需要 `playwright-core`（devDependency），浏览器：`npx playwright-core install chromium-headless-shell`。

## 目录

```
.
├── index.html  explore.html  submit.html  review.html  post.html  404.html
├── css/
│   ├── tokens.css        设计令牌（颜色 / 字体 / 间距 / 动效）
│   ├── base.css          重置、排版、布局、移动端与 WebView 兼容
│   ├── components.css    按钮 / 徽章 / 面板 / 行星 / 卡片 / 星榜 / 表单 / 弹层…
│   ├── page-home.css  page-explore.css  page-form.css  page-post.css
├── js/
│   ├── config.js         唯一配置入口（数据源、后端地址、星系预设、活动周期）
│   ├── api.js            数据层（demo/remote 双通道 + 归一化 + 消息通道）
│   ├── auth.js           登录态（SSO 回跳 / demo 身份 / requireLogin）
│   ├── ui.js             模板与组件（转义、行星、卡片、toast、modal、顶栏）
│   ├── fx.js             视效（星野画布 / 进场揭示 / 飞船 / 数字滚动）
│   ├── home.js  explore.js  submit.js  review.js  post.js
├── mock/                 gen-mock.mjs + api/feed.json
├── tools/                mock-server.mjs  smoke.mjs  render.mjs
├── fonts/                宋体/黑体子集（woff）
├── assets/og-cover.png
```

## 设计

- 深空底 + HUD 细线 + 宋体标题 + 等宽小标签；**每个星系一个 hue**，组件统一用 `var(--hue)` 取色
- 行星是纯 CSS 画的（渐变 + 表面纹理 + 光环），不加图片、不加请求
- 动效：星野、流星、飞船航线、行星漂浮、进场揭示，全部尊重 `prefers-reduced-motion`
- 移动端优先：360px 起可用，触屏目标 ≥40px，输入框 16px，毛玻璃有实底降级，`100svh` 有 `100vh` 回落

## 部署

两个平台共用同一个仓库，推送到 `main` 后自动部署：

| 平台 | 地址 | 重建时间 |
| --- | --- | --- |
| Cloudflare Pages（主） | https://reading-month.pages.dev | 30–60 秒 |
| GitHub Pages（备） | https://yykkxx.github.io/reading-month/ | 30–90 秒 |

注意 Cloudflare Pages 会把 `/xxx.html` 308 重定向到 `/xxx`（站内链接不用改，浏览器会跟）。

也可以直接把这个目录同步到任意静态托管；注意 `remote` 模式下后端需要配好 CORS 与登录回跳（见本地 `agent.md` 第 5 节）。

## 许可

内容（推荐语、数据）为演示用虚构内容；代码供校内活动使用。
