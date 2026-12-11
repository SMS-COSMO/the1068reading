/* 文案与脚本启动顺序：先读 JSON、填静态节点，再按页面模板顺序启动经典脚本。 */
(function () {
  'use strict';

  const RM = window.RM = window.RM || {};
  const script = document.currentScript;
  const base = new URL('../', script.src);
  const url = new URL('data/content.json', base);
  const version = new URL(script.src).searchParams.get('v');
  if (version) url.searchParams.set('v', version);
  let entries = Object.create(null);
  const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
  const allowedAttr = /^(aria-[a-z-]+|title|placeholder|alt|value)$/;
  const inline = new Set(['B', 'BR', 'EM', 'I', 'SMALL', 'STRONG', 'WBR']);

  function value(path) {
    return String(path).split('.').reduce((node, key) =>
      node && typeof node === 'object' && own(node, key) ? node[key] : undefined, entries);
  }

  RM.copy = function (path, fallback, vars) {
    const entry = value(path);
    const text = typeof entry === 'string' ? entry : String(fallback == null ? '' : fallback);
    if (!vars) return text;
    return text.replace(/\{([\w-]+)\}/g, (match, key) =>
      own(vars, key) ? String(vars[key] == null ? '' : vars[key]) : match);
  };

  /* 富文本只保留白名单里的无属性行内标签；不把字符串赋给真实页面的 innerHTML。 */
  function inlineFragment(text) {
    const input = document.createElement('template');
    input.innerHTML = text;
    const fragment = document.createDocumentFragment();
    function copyNodes(source, target) {
      source.childNodes.forEach(node => {
        if (node.nodeType === Node.TEXT_NODE) target.appendChild(document.createTextNode(node.data));
        if (node.nodeType !== Node.ELEMENT_NODE) return;
        if (!inline.has(node.tagName)) return;
        const child = document.createElement(node.tagName.toLowerCase());
        copyNodes(node, child);
        target.appendChild(child);
      });
    }
    copyNodes(input.content, fragment);
    return fragment;
  }

  function applyCopy() {
    document.querySelectorAll('[data-copy], [data-copy-html], [data-copy-attr], [data-copy-meta], [data-copy-jsonld]').forEach(el => {
      const { copy, copyHtml, copyAttr, copyMeta, copyJsonld } = el.dataset;
      if (copy && typeof value(copy) === 'string') el.textContent = RM.copy(copy);
      if (copyHtml && typeof value(copyHtml) === 'string') el.replaceChildren(inlineFragment(RM.copy(copyHtml)));
      if (copyAttr) copyAttr.split(';').forEach(spec => {
        const [attr, key] = spec.split(':').map(part => part.trim());
        if (key && allowedAttr.test(attr) && typeof value(key) === 'string') el.setAttribute(attr, RM.copy(key));
      });
      if (copyMeta && typeof value(copyMeta) === 'string') {
        if (el.tagName === 'TITLE') el.textContent = RM.copy(copyMeta);
        if (el.tagName === 'META') el.setAttribute('content', RM.copy(copyMeta));
      }
      if (copyJsonld && el.tagName === 'SCRIPT' && el.type === 'application/ld+json') {
        const data = value(copyJsonld);
        if (data && typeof data === 'object') el.textContent = JSON.stringify(data);
      }
    });
  }

  const dom = new Promise(resolve => {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', resolve, { once: true });
    else resolve();
  });
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 7000);
  const data = fetch(url, { signal: controller.signal }).then(response => {
    if (!response.ok) throw new Error('Copy unavailable');
    return response.json();
  }).then(json => {
    if (!json || typeof json !== 'object' || Array.isArray(json)) return false;
    entries = json;
    return true;
  }).catch(() => false).finally(() => clearTimeout(timeout));

  function showRetry() {
    const note = document.createElement('p');
    note.className = 'content-error';
    note.setAttribute('role', 'alert');
    const link = document.createElement('a');
    link.href = location.href;
    link.textContent = RM.copy('ui.content.retry', 'Reload');
    note.append(RM.copy('ui.content.failed', 'The page could not be loaded. ') + ' ', link);
    document.body.prepend(note);
  }

  RM.contentReady = Promise.all([dom, data]).then(([, ok]) => {
    if (ok) applyCopy();
    else showRetry();
    return ok;
  });
  RM.siteReady = RM.contentReady.then(ready => {
    if (!ready) return false;
    const template = document.querySelector('template[data-site-scripts]');
    if (!template) return true;
    const loaded = new Map();
    Array.from(template.content.querySelectorAll('script[src]')).forEach(source => {
      const src = new URL(source.getAttribute('src'), base);
      if (src.origin !== base.origin || !src.pathname.startsWith(new URL('js/', base).pathname) || loaded.has(src.href)) return;
      if (version && !src.searchParams.has('v')) src.searchParams.set('v', version);
      const next = document.createElement('script');
      next.async = false;
      next.src = src.href;
      loaded.set(src.href, new Promise(resolve => {
        next.addEventListener('load', () => resolve(true), { once: true });
        next.addEventListener('error', () => resolve(false), { once: true });
      }));
      document.body.appendChild(next);
    });
    return Promise.all(loaded.values()).then(results => {
      if (results.includes(false)) showRetry();
      return !results.includes(false);
    });
  });
})();
