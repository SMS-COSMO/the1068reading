# COSMO 读书月 2026

2026 校园读书月活动站。视觉是**纸与墨**：米白纸底、靛青宋体标题、朱印点缀，首页的大书也用同一套纸墨画出来；内容上 **一本书是一个停靠点，推荐语是它留下的路标**。

纯静态站点——没有构建步骤、没有运行时依赖、没有打包，把整个目录丢到任意静态服务器（GitHub Pages / Cloudflare Pages / CDN）就能跑。

> **仓库与线上**：仓库在组织 <https://github.com/SMS-COSMO/the1068reading>，
> 正式入口是 Cloudflare Pages <https://reading-month.pages.dev>，GitHub Pages <https://sms-cosmo.github.io/the1068reading/> 继续保留。
> 数据依赖校园后端 `readers.the1068.pictures`（<https://github.com/SMS-COSMO/the1068readers>）；后端不可达时页面显示明确的错误空态与「重试」，不假装有内容。

---

## 页面

| 页面 | 说明 |
| --- | --- |
| `index.html` | 首屏是纸面上的书：两行 `READING` / `MONTH`、压在 `O` 上的「读书月」、右侧一本线装书。往下滚动，书盖翻开、纸页露出、两页摊开，随后**在同一文档内**进入信息流；再往下是奖品书架、四步流程与 CTA |
| `explore.html` | 推荐目录：三个页签 **综合 / 最新 / 最热**，以及统计与加载更多（首页信息流复用同一组件） |
| `submit.html` | 投稿：稿纸表单、0–3 个可选标签、借阅卡式的「我的投稿」与审核状态 |
| `quiz.html` | 趣味问答：Emoji 猜书名 + 金句填空，每轮 15 题，纯前端，成绩存本机 |
| `book.html` | 查书：书名 / 作者 / ISBN 都能查。先看**百度百科**词条摘要（经后端 `GET /api/book?q=` 代理），站里收录过的同时列出同学的书评 |
| `report.html` | 我的阅读报告：投稿 / 共鸣 / 评论的小结与 7 枚勋章，一键生成竖版分享图 |
| `post.html` | 推荐详情：一整页书（首字下沉、大引号、图书卡、页边批注、评论），链接形如 `post.html?id=<pid>` |
| `404.html` | 「这一页被撕掉了」 |

> 审核在**后端 Nuxt 后台**：`/admin/review-post`（书评）、`/admin/review-comment`（评论），走 tRPC。
> 展示站不提供审核入口，前端只在「我的投稿」里展示审核状态。

## 快速开始

```bash
npm run serve          # 本地静态服务器 → http://127.0.0.1:4173/index.html
npm run test           # 静态契约测试：零依赖、零网络
npm run test -- --runtime   # 追加浏览器检查：8 页 × 360/390/1440
```

## 数据

**只有一条数据通道**：校园后端 `https://readers.the1068.pictures`。接口地址在 `js/config.js` 的 `API_BASE`，
所有请求都从 `js/api.js` 这一个出口走（页面脚本不允许自己 `fetch`）：

- `GET /api/post/latest?page=N`、`GET /api/post/trending?page=N`：列表，每页 10 条，`page` 上限 5
- `GET /api/post/{pid}`：书评详情
- `GET /api/user/{uid}`、`GET /api/user/{uid}/contents?page=N`：用户详情与用户发布内容
- `POST /api/post/publish`：发布书评，请求体 `{ title, category, book, content, tags? }`
- `POST /api/post/{pid}/comment`：发布评论
- `GET /api/post/{pid}/like`、`GET /api/comment/{cid}/like`：点赞
- `GET /api/me`：当前账号的数字 UID 与昵称
- `GET /api/book?q=关键词`：百度百科只读检索代理

完整契约见 `docs/api_from_backend.md`。

**登录与令牌**：未登录时引导到 `{API_BASE}/login?redirect=<当前页>`；登录完成后后端回跳
`<当前页>?token=<token>`，前端把 token 存进 `localStorage`（`rm-token`）、清掉地址栏里的 token，
后续请求带 `Authorization: Bearer`。展示站与后端跨站部署，第三方 Cookie 会被部分浏览器拦掉，
所以默认走 Bearer（后端同时接受 Cookie 与 Bearer）。

**跨域前提**：后端 `constants/index.ts` 的 `apiAllowedOrigins` 必须包含本站 origin。
正式域 `https://reading-month.pages.dev` 已由后端 PR
[#4](https://github.com/SMS-COSMO/the1068readers/pull/4) 放行。

**本机联调**：`?api=<http(s) 地址>` 只覆盖后端根地址（记进 `sessionStorage`），且仅接受回环地址；
正式部署始终走真实后端。

## 文案

全站可见文案集中在 **`data/content.json`**，页面与脚本都从它取值：

- HTML：`data-copy="home.hero.title"`、`data-copy-html`、`data-copy-attr="aria-label:…"`、`data-copy-meta`、`data-copy-jsonld`
- JS：`RM.copy('key', fallback, vars)`，`{name}` 做插值
- `js/content.js` 负责取 JSON、填静态节点，再按各页 `<template data-site-scripts>` 的顺序启动脚本；
  加载失败会显示「重新加载」提示

改文案只改 `data/content.json` 一处，不要在 HTML / JS 里写死中文。

## 目录

```
.
├── index.html  explore.html  submit.html  quiz.html
│   book.html  report.html  post.html  404.html
├── data/         content.json（全站文案） · quiz.json（问答题库）
├── css/          tokens.css（纸墨令牌） base.css components.css books.css
│                 page-home.css page-feed.css page-form.css page-quiz.css
│                 page-book.css page-post.css page-report.css page-tour.css fx-extra.css
├── js/           config.js api.js auth.js ui.js fx.js theme.js site-chrome.js
│                 content.js feed.js home.js hero-book.js tour.js
│                 book.js post.js quiz.js report.js submit.js
├── assets/brands/  官方品牌图形（顶栏 / 页脚 / favicon）
├── assets/hero/    首页参考图
├── fonts/          自托管的思源宋体 / 黑体子集
├── tools/          serve.mjs smoke.mjs render.mjs browser.mjs
└── sitemap.xml  robots.txt  _headers
```

## 设计

- **纸墨**：米白纸底 + 墨色字 + 靛青强调 + 朱印点缀；1px 边框，小圆角，无发光、无渐变卡片
- **书即是组件**：`css/books.css` 提供书脊、书架、纸页、印章、藏书票、题词等造型
- **动效**：首页滚动驱动的翻书与页面导览，全部尊重 `prefers-reduced-motion`
- **移动端优先**：360px 起可用，触控目标 ≥40px，安全区适配

## 部署

- 正式入口 **Cloudflare Pages**：<https://reading-month.pages.dev>（项目 `reading-month`，分支 `main`）
- GitHub Pages <https://sms-cosmo.github.io/the1068reading/> 继续保留
- canonical / og / `sitemap.xml` / `robots.txt` 目前仍指向 GitHub Pages；换域名时同步修改
- 后端 CORS 与登录回跳白名单要包含正式 origin（已由后端 PR #4 放行）

## 许可

内容（推荐语、数据）为活动用虚构内容；代码供校内活动使用。
