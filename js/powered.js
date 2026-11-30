/* ==========================================================================
 * powered.js —— 全站底部署名（需求 11）
 *
 * 一行纸面小注，一字不差：
 *   Powered by yykkxx/DeepSeek v4.1 flash 1017
 *
 * 放哪：
 *   1) 有页脚（.site-foot）的页面 → 塞进页脚最底一行（.site-foot__bottom）的末尾，
 *      跟着页脚的排版走，不额外占高度、不会被音乐条压住；
 *   2) 页脚里没有那一行 → 接在页脚最后一个元素后面（--flow 变体）；
 *   3) 根本没有页脚（例如 404）→ 固定在音乐底栏上方一行，左对齐，
 *      右边给阅读时钟的小钟留出位置，宽度不会撑出横向滚动（--fixed 变体）。
 *
 * 外壳（js/shell.js）开着的时候，页面跑在同源 iframe 里：
 *   - iframe 内的这一份负责真正的页脚小字；
 *   - 顶层（外壳本身）不重复注入，否则同一行字会出现两次。
 *
 * 约定：不引任何外部资源、不加发光、不写死颜色（只用 tokens.css 的变量），
 *      注入前先查 [data-rm-powered]，重复调用不会重复插入。
 * ========================================================================== */
(function () {
  'use strict';

  var TEXT = 'Powered by yykkxx/DeepSeek v4.1 flash 1017';
  var ATTR = 'data-rm-powered';
  var STYLE_ID = 'rm-powered-style';

  var CSS = [
    '.powered-by{',
    '  display:inline-block;max-width:100%;',
    '  margin:0;padding:0;',
    '  font-family:var(--font-mono);font-size:12px;line-height:1.6;',
    '  letter-spacing:0.02em;color:var(--ink-4);',
    '  overflow-wrap:anywhere;',
    '}',
    /* 页脚里没有 .site-foot__bottom 时用的独立一行 */
    '.powered-by--flow{margin-top:14px;padding-top:12px;border-top:1px solid var(--line);}',
    /* 没有页脚的页面：贴在音乐条上方的一行小注（不挡条、不撑宽） */
    '.powered-by--fixed{',
    '  position:fixed;z-index:80;',
    '  left:max(12px, env(safe-area-inset-left, 0px));',
    '  bottom:calc(var(--music-dock-h, 64px) + 5px);',
    '  max-width:calc(100vw - 120px);',
    '  padding:2px 8px;',
    '  border-radius:999px;',
    '  background:rgb(255 253 247 / 0.82);',
    '  border:1px solid var(--line);',
    '  font-size:11px;',
    '  white-space:nowrap;overflow:hidden;text-overflow:ellipsis;',
    '  pointer-events:none;',
    '}',
    '@media (prefers-reduced-motion: reduce){.powered-by{transition:none;}}'
  ].join('');

  function addStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var s = document.createElement('style');
    s.id = STYLE_ID;
    s.appendChild(document.createTextNode(CSS));
    (document.head || document.documentElement).appendChild(s);
  }

  function already() {
    return !!document.querySelector('[' + ATTR + ']');
  }

  function build(mod) {
    var el = document.createElement(mod === 'flow' || mod === 'fixed' ? 'p' : 'span');
    el.className = 'powered-by' + (mod === 'flow' ? ' powered-by--flow' : mod === 'fixed' ? ' powered-by--fixed' : '');
    el.setAttribute(ATTR, '1');
    el.textContent = TEXT;
    return el;
  }

  function place() {
    if (already()) return;
    addStyle();

    var bottom = document.querySelector('.site-foot__bottom');
    if (bottom) {
      bottom.appendChild(build('inline'));
      return;
    }
    var foot = document.querySelector('.site-foot');
    if (foot) {
      foot.appendChild(build('flow'));
      return;
    }
    var fixed = build('fixed');
    fixed.setAttribute('role', 'note');
    document.body.appendChild(fixed);
  }

  function start() {
    /* 外壳顶层：页脚小字由 iframe 内的页面自己注入，这里不重复 */
    if (window.__RM_SHELL_TOP__ === true) return;
    if (document.body) place();
    else document.addEventListener('DOMContentLoaded', place, { once: true });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();

  /* 给自动化测试 / 排障用 */
  window.RM = window.RM || {};
  window.RM.powered = {
    text: TEXT,
    node: function () { return document.querySelector('[' + ATTR + ']'); },
  };
})();
