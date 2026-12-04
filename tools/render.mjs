#!/usr/bin/env node
/* ==========================================================================
 * render.mjs —— 渲染事实采集 + 截图（视觉验收用）
 *
 * 用法：
 *   node tools/render.mjs [baseUrl] [outDir]
 *   默认 baseUrl=http://127.0.0.1:4173  outDir=./.render
 *
 * 可选环境变量：
 *   SHOT_QUERY / API_BASE_QUERY  给每个页面 URL 追加的 query（默认不追加）。
 *   本机起参考后端时最常用的是让页面把 API_BASE 指到本机：
 *     export SHOT_QUERY='?api=http://127.0.0.1:4180'
 *     node tools/render.mjs
 *
 * 依赖 playwright-core（不是站点运行时依赖，只用于本地验收）：
 *   npm i -D playwright-core
 *   npx playwright-core install chromium-headless-shell
 *
 * 产物：
 *   <outDir>/<页面>-<宽>.png          截图
 *   <outDir>/facts.json              控制台错误 / 失败请求 / 横向溢出 / 关键元素位置
 *   <outDir>/summary.txt             人眼可读的摘要
 * ========================================================================== */
import { chromium } from 'playwright-core';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const BASE = process.argv[2] || 'http://127.0.0.1:4173';
const OUT = process.argv[3] || path.resolve('.render');

/* 数据通道只有一条：js/config.js 的 API_BASE（契约见 api_from_backend.md）。
 * 截图默认不追加任何 query；要指向本机参考后端时用 SHOT_QUERY / API_BASE_QUERY。 */
const EXTRA_QUERY = String(process.env.SHOT_QUERY || process.env.API_BASE_QUERY || '').trim();

function pageUrl(url) {
  if (!EXTRA_QUERY) return url;
  const query = EXTRA_QUERY.replace(/^\?/, '');
  return url + (url.indexOf('?') >= 0 ? '&' : '?') + query;
}

const PAGES = [
  { name: 'home', url: 'index.html' },
  { name: 'explore', url: 'explore.html' },
  { name: 'submit', url: 'submit.html' },
  { name: 'quiz', url: 'quiz.html' },
  { name: 'book', url: 'book.html' },
  { name: 'report', url: 'report.html' },
  { name: 'post', url: 'post.html?id=' + (process.env.POST_ID || '1001') },
  { name: 'review', url: 'review.html' },
];

const VIEWPORTS = [
  { name: '360', width: 360, height: 780, dpr: 2 },
  { name: '768', width: 768, height: 1024, dpr: 2 },
  { name: '1440', width: 1440, height: 900, dpr: 1 },
];

async function collect(page) {
  // 有常驻外壳时，页面正文在 iframe 里；事实要从一个 document 里取，才能算准。
  const frame = page.frames().find((f) => f && f !== page.mainFrame());
  const evaluate = frame ? frame.evaluate.bind(frame) : page.evaluate.bind(page);
  return evaluate(() => {
    const doc = document.documentElement;
    const overflow = doc.scrollWidth - doc.clientWidth;
    const rect = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y + window.scrollY), w: Math.round(r.width), h: Math.round(r.height) };
    };
    const smallTargets = [];
    document.querySelectorAll('a, button, [role="button"], input').forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && (r.width < 32 || r.height < 32)) {
        smallTargets.push({ tag: el.tagName, cls: (el.className || '').toString().slice(0, 60), w: Math.round(r.width), h: Math.round(r.height) });
      }
    });
    const bodyBg = getComputedStyle(document.body).backgroundColor;
    const h1 = document.querySelector('h1');
    return {
      scrollWidth: doc.scrollWidth,
      clientWidth: doc.clientWidth,
      overflow,
      docHeight: doc.scrollHeight,
      bodyBg,
      h1: h1 ? h1.textContent.trim().replace(/\s+/g, ' ') : null,
      rects: {
        hudBar: rect('.hud-bar'),
        hero: rect('.hero'),
        heroTitle: rect('.hero__title'),
        firstCard: rect('.pcard, .prize, .portal'),
      },
      smallTargets: smallTargets.slice(0, 12),
      imgsWithoutAlt: Array.from(document.images).filter((i) => !i.alt).length,
      planetCount: document.querySelectorAll('.planet').length,
      textLen: document.body.innerText.length,
    };
  });
}

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || undefined,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});

await mkdir(OUT, { recursive: true });
const facts = [];

for (const vp of VIEWPORTS) {
  const context = await browser.newContext({
    viewport: { width: vp.width, height: vp.height },
    deviceScaleFactor: vp.dpr,
    isMobile: vp.width < 500,
    hasTouch: vp.width < 500,
  });
  for (const p of PAGES) {
    const page = await context.newPage();
    const errors = [];
    const failed = [];
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)); });
    page.on('pageerror', (e) => errors.push('pageerror: ' + String(e.message).slice(0, 300)));
    page.on('requestfailed', (r) => failed.push(r.url().slice(0, 160) + ' :: ' + (r.failure() && r.failure().errorText)));

    const url = BASE + '/' + pageUrl(p.url);
    try {
      await page.goto(url, { waitUntil: 'load', timeout: 20000 });
      await page.waitForTimeout(900);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(200);
      const file = path.join(OUT, p.name + '-' + vp.name + '.png');
      await page.screenshot({ path: file });
      const info = await collect(page);
      facts.push({ page: p.name, viewport: vp.name, url: p.url, ...info, errors, failed });
      console.log('✓ ' + p.name + ' @' + vp.name + (info.overflow > 0 ? '  ⚠ 横向溢出 ' + info.overflow + 'px' : ''));
    } catch (err) {
      facts.push({ page: p.name, viewport: vp.name, url: p.url, fatal: String(err && err.message).slice(0, 300) });
      console.log('✗ ' + p.name + ' @' + vp.name + ' :: ' + err.message);
    }
    await page.close();
  }
  await context.close();
}

await browser.close();
await writeFile(path.join(OUT, 'facts.json'), JSON.stringify(facts, null, 2));

const lines = [];
facts.forEach((f) => {
  lines.push(`## ${f.page} @${f.viewport}  ${f.url}`);
  if (f.fatal) { lines.push('  FATAL: ' + f.fatal); return; }
  lines.push(`  width=${f.clientWidth} scrollWidth=${f.scrollWidth} overflow=${f.overflow} height=${f.docHeight}`);
  lines.push(`  h1: ${f.h1}`);
  lines.push(`  hudBar: ${JSON.stringify(f.rects.hudBar)}`);
  lines.push(`  heroTitle: ${JSON.stringify(f.rects.heroTitle)}`);
  lines.push(`  planets=${f.planetCount} textLen=${f.textLen} imgsWithoutAlt=${f.imgsWithoutAlt}`);
  if (f.smallTargets.length) lines.push('  smallTargets: ' + JSON.stringify(f.smallTargets));
  if (f.errors.length) lines.push('  errors: ' + JSON.stringify(f.errors));
  if (f.failed.length) lines.push('  failed: ' + JSON.stringify(f.failed.slice(0, 6)));
});
await writeFile(path.join(OUT, 'summary.txt'), lines.join('\n'));
console.log('\n' + lines.join('\n'));
