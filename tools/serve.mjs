/**
 * serve.mjs —— 本地静态服务器（支持 Range）
 *
 *   node tools/serve.mjs [端口]
 *   默认 http://127.0.0.1:4173
 *
 * 为什么不用 `python3 -m http.server`：它不支持 HTTP Range，
 * 播放器把收录曲（mp3）的进度条拖到中间时，浏览器会因为拿不到 seekable 区间
 * 而把 currentTime 当成 0、从头开始播。线上 Cloudflare Pages / GitHub Pages
 * 都支持 Range，本地也用支持 Range 的服务器才能测出真实行为。
 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PORT = Number(process.argv[2] || process.env.PORT || 4173)

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8'
}

const server = http.createServer((req, res) => {
  let rel = decodeURIComponent((req.url || '/').split('?')[0])
  if (rel.endsWith('/')) rel += 'index.html'
  const file = path.join(ROOT, path.normalize(rel).replace(/^([/\\])+/, ''))

  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('404 not found')
    return
  }

  const stat = fs.statSync(file)
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream'
  const range = req.headers.range

  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range)
    const start = m && m[1] ? Number(m[1]) : 0
    let end = m && m[2] ? Number(m[2]) : stat.size - 1
    if (start >= stat.size) {
      res.writeHead(416, { 'content-range': 'bytes */' + stat.size })
      res.end()
      return
    }
    end = Math.min(end, stat.size - 1)
    res.writeHead(206, {
      'content-type': type,
      'accept-ranges': 'bytes',
      'content-range': 'bytes ' + start + '-' + end + '/' + stat.size,
      'content-length': end - start + 1,
      'cache-control': 'no-cache'
    })
    fs.createReadStream(file, { start, end }).pipe(res)
    return
  }

  res.writeHead(200, { 'content-type': type, 'accept-ranges': 'bytes', 'content-length': stat.size, 'cache-control': 'no-cache' })
  fs.createReadStream(file).pipe(res)
})

server.listen(PORT, '127.0.0.1', () => {
  console.log('serving ' + ROOT)
  console.log('→ http://127.0.0.1:' + PORT + '/index.html')
})
