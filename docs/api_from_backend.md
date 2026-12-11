# COSMO 读书月：展示站与后端的 REST 契约

生产 API 根地址：`https://readers.the1068.pictures`。展示站从 `RM.apiBase()` 取地址，不托管 API。本文依据后端 `711864b`（展示站集成）及 Tag 变更 `db595af`（PR #3）的路由、校验、序列化与 CORS 源码；**分支有代码不代表线上已部署或数据库已迁移**。本文件随展示站仓库维护，测试无需后端检出目录。

## 通用规则

- REST 成功通常是 HTTP 200 `{ "ok": true, "data": … }`；无结果的点赞只返回 `{ "ok": true }`，因为 `undefined` 不会上线。业务失败是相应 HTTP 状态码和 `{ "ok": false, "message": "…" }`；框架或代理故障不保证此结构。`/api/book` 是下述例外。
- `{pid}`、`{cid}`、`{uid}` 为正整数。`uid` 是公开数字编号，不是后端内部账号 ID。时间戳 `time` 是 Unix 毫秒；POST 请求使用 JSON 对象和 `Content-Type: application/json`。
- 分页从 1 开始，每页 10 条。小于 1、非数值或非有限的页码回到 1，小数向下取整。书评列表的**服务端**上限 5；用户内容接口不套用此上限（代码使用 `Number.MAX_SAFE_INTEGER`）。展示站对两者都发起最多前 5 页的查询；列表没有总数，通常由满页推断 `hasMore`。
- 公共读取可匿名访问；有效身份使 `liked` 和本人审核状态可用。身份验证先尝试 Cookie `client_token`，无可用结果时再尝试 `Authorization: Bearer <token>`；REST 路由不从 `?token=` 读取身份。展示站默认带 Bearer，并在一般 REST 请求设置 `credentials: 'include'`，不依赖跨站 Cookie 是否可用。查书不需令牌。
- CORS 对 `/api/` 生效，不包括站内 `/api/trpc`。后端给 `Vary: Origin`；仅匹配允许列表才回显 `Access-Control-Allow-Origin`、允许 credentials、`GET, POST, OPTIONS`、`Content-Type, Authorization` 与 `Access-Control-Max-Age: 86400`。预检返回 204；未放行来源即使收到 204 也无法跨域读取响应。允许项按完整 origin（协议、域名、端口；不含路径）匹配。
- 上述源码允许 `https://reading.the1068.pictures`、`https://sms-cosmo.github.io`、`http://localhost:3000`、`https://yykkxx.github.io`、`http://localhost:4173` 和 `http://127.0.0.1:4173`。其他本地端口、Cloudflare Pages 默认/预览域名不会自动放行。生产验收应验证实际访问的 origin 与线上响应，不能把直连 HTTP 成功当作浏览器 CORS 已通。可用只读示例验证置换后的真实 origin：

  ```sh
  curl -i -X OPTIONS 'https://readers.the1068.pictures/api/post/publish' \
    -H 'Origin: https://reading.the1068.pictures' \
    -H 'Access-Control-Request-Method: POST' \
    -H 'Access-Control-Request-Headers: authorization,content-type'
  ```

## 登录跳转

Path: `/login`

Method: 跳转

从浏览器访问 `{API_BASE}/login?redirect=<经 URL 编码的前端 URL>`。成功后端写入自己的 `client_token`，并向同源或允许列表中的 origin 回跳，在原 URL 上添加或替换 `token` 参数（保留其他查询与 hash）。不允许的回跳 origin 返回后端首页。展示站接收不透明令牌，存 `localStorage` 并从地址栏移除 `token`；仅在与后端同源时补写展示站侧 `client_token`。之后由 `/api/me` 读取真实数字 UID。公开展示站不承载后台审核。

## 接口

### 最新书评

Path: `/api/post/latest`

Method: GET

可选查询 `page`。返回 `BasicPost[]`，仅含已通过审核的书评，按创建时间、ID 降序。

### 最热书评

Path: `/api/post/trending`

Method: GET

可选查询 `page`。返回 `BasicPost[]`，仅含已通过审核的书评，按获赞数、创建时间、ID 降序。前端“综合”不是独立端点：读取最新与最热的前两页，按 ID 去重并在本地排序。

### 书评详情

Path: `/api/post/{pid}`

Method: GET

返回 `Post`；无此书评或请求者不是未通过审核的书评作者时返回 404，非法编号返回 400。已通过审核的书评每次读取会增加一次浏览量。

### 用户详情

Path: `/api/user/{uid}`

Method: GET

返回 `{ id, name, postCount, commentCount, likeCount, posts: BasicPost[] }`。计数仅含该用户已通过审核的内容；`likeCount` 合计其书评与评论收到的点赞；`posts` 最多 5 篇最近已通过的书评。非法编号 400，用户不存在 404。

### 用户内容

Path: `/api/user/{uid}/contents`

Method: GET

查询 `page` 与 `type` 均可选。`type=post` 仅书评、`type=comment` 仅评论；省略或其他值为按时间倒序混排。返回 `(BasicPost | Comment)[]`；本人可见自己的待审/驳回内容，他人仅见已通过内容。非法编号 400，用户不存在 404。前端“我的投稿”用 `type=post`。

### 发布书评

Path: `/api/post/publish`

Method: POST

需要登录。请求体示例（Tags 变更上线后）：

```json
{
  "title": "把日常写成诗",
  "category": ["散文"],
  "book": [{ "name": "书名", "author": "作者", "publisher": "出版社", "isbn": "" }],
  "content": "这是一段书评示例正文，用来说明如何填写投稿的具体内容。", 
  "tags": ["生活", "成长"]
}
```

- `title` 1–100，`content` 1–20000（服务端 trim 后；展示站另要求正文至少 20 字）。`category` 是只含一项的数组，亦接受等价单字符串；可选值：小说、散文、传记、历史、科普、哲学、社科、其他。`book` 含 1–10 项；每项 `name` 1–100、`author` 1–60、`publisher` 1–100，`isbn` 可省略、最多 32 字符。
- `tags` 可省略（默认 `[]`），至多 3 项；每项是 trim 后 1–12 长度的字符串。先校验数组数量/元素，再对合法标签按首次出现次序去重。仅前端固定预设，后端不强制标签来自预设。后台编辑（不属于展示站 REST）省略 `tags` 保留旧值，显式 `[]` 清空。
- 成功返回新建待审核的 `BasicPost`。未登录 401、请求体/校验/屏蔽词失败 400、不在投稿开放时间 403。
- Tag 变更需要部署包含 `posts.tags` 的代码**并**同步数据库（获得生产授权后按后端流程执行 `pnpm db:push`，本地分支不证明生产已执行）。旧版可忽略未知 `tags` 请求字段且不返回该字段，此时展示站读为 `[]`、不渲染空标签行；若新代码已启用但数据库仍缺列，可能直接出现 5xx，不属字段缺省降级。

### 发布评论

Path: `/api/post/{pid}/comment`

Method: POST

需要登录。请求 `{ "content": "评论正文" }`，trim 后 1–2000。成功返回新建 `Comment`；只允许评论已通过审核的书评。401 未登录，404 目标不存在/未通过，400 非法编号、校验或屏蔽词失败。

### 点赞书评

Path: `/api/post/{pid}/like`

Method: GET

### 点赞评论

Path: `/api/comment/{cid}/like`

Method: GET

两者均需要登录，且目标必须已通过审核；重复点赞不重复计数，不是取消操作。成功 `{ "ok": true }`；非法编号 400、未登录 401、目标不存在或未通过 404。虽然是 GET，仍会写入点赞记录，不用于只读生产验收。

### 当前用户

Path: `/api/me`

Method: GET

成功 `data` 为 `{ id, uid, name, permissions, role }`；`id` 与 `uid` 是同一公开数字编号（没有则为 0），`role` 是 `reviewer` 或 `reader`。未登录 401。展示站用 UID 与名称，不据此开放审核。

### 百科查书

Path: `/api/book`

Method: GET

查询 `q`（书名、作者或 ISBN）。后端清理控制字符、合并空白并截到 60 个 Unicode 码点；空查询 400。无需登录，仅查百度百科。成功为 `{ ok:true, q, items:[{ title, summary, url, hasEntry:true }], source:'baike', via, cache? }`，不是 `data` 包装；上游失败或无结果一般仍为 HTTP 200，形态 `{ ok:false, reason:'blocked'|'timeout'|'empty', message, q }`。

## 响应对象与前端归一化

- `BasicPost`：`type: 'post'`，`id`，`reviewStatus`，`title`，`author: { id, name }`，`time`，`category: string[]`（一项），`book: { name, isbn, author, publisher }[]`，`preview`（正文前 50 个字符串代码单元），`viewCount`，`commentCount`，`likeCount`，`liked`，`comments: Comment[]`；Tag 变更后还有 `tags: string[]`（默认 `[]`）。`commentCount` 只数已通过评论；`comments` 最多 5 条已通过评论，按点赞数、创建时间降序。
- `Post` 是 `BasicPost` 的详情形态，以完整 `content` 替代 `preview`。`Comment` 有 `type: 'comment'`、`id`、`reviewStatus`、`author`、`time`、`content`、`likeCount`、`liked`。匿名时 `liked` 为 `false`。
- `reviewStatus`：待审 `{ pending:true }`、通过 `{ pending:false, approved:true }`、驳回 `{ pending:false, approved:false, reason }`。非作者不会收到待审/驳回对象。客户端归一为 `pending` / `approved` / `rejected`。
- 展示站把分类数组取第一项，把书籍数组整理成 `books` 并取第一本作为 `book`；兼容旧的裸分类/单本书对象。计数、时间转数字，缺省为 0；标签缺省/非数组读为 `[]`，滤掉非字符串或全空白项，最多渲染 3 个。列表与详情都走同一归一化。
