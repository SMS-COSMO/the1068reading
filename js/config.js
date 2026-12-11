/* 业务配置和对外 API 常量。可见文案在 data/content.json；站点只经 api.js 取业务数据。 */
(function () {
  'use strict';

  function copy(path, fallback) {
    const rm = window.RM;
    return rm && typeof rm.copy === 'function' ? rm.copy(path, fallback) : (fallback || '');
  }

  /* 分类的 name 同时是 API 业务值，必须逐字匹配后端 postCategories，不能翻译。 */
  const categories = [
    ['fiction', 334], ['prose', 38], ['biography', 12], ['history', 26],
    ['science', 188], ['philosophy', 264], ['social', 152], ['other', 220],
  ].map(function ([id, hue]) {
    const path = 'config.categories.' + id;
    return {
      id: id,
      hue: hue,
      get name() { return copy(path + '.name'); },
      get en() { return copy(path + '.en'); },
      get blurb() { return copy(path + '.blurb'); },
    };
  });

  const tags = [
    'growth', 'healing', 'thought', 'youth', 'suspense', 'history',
    'science', 'figure', 'life', 'classic', 'scifi', 'social',
  ].map(function (id) {
    const path = 'tags.' + id;
    return {
      id: id,
      get name() { return copy(path + '.name'); },
      get desc() { return copy(path + '.description'); },
    };
  });

  window.RM = Object.assign(window.RM || {}, {
    API_BASE: 'https://readers.the1068.pictures',
    AUTH: {
      loginPath: '/login',
      tokenParam: 'token',
      cookieName: 'client_token',
      storageKey: 'rm-token',
      /* 展示站跨站部署：浏览器可能禁用第三方 Cookie，保留契约支持的 Bearer。 */
      mode: 'bearer',
    },
    REMOTE: { timeout: 9000, retries: 1 },
    /* 活动周期是计算用的本地日期，不是可翻译文案。 */
    ACTIVITY: { start: '2026-11-15', end: '2026-12-15' },
    /* 接口每页最多 10 条，分页最大 5。 */
    PAGE_SIZE: 10,
    MAX_PAGE: 5,
    GALAXIES: categories,
    TAGS: tags,
    PATHS: {
      home: 'index.html',
      explore: 'explore.html',
      post: 'post.html',
      submit: 'submit.html',
    },
    apiBase: apiBase,
    galaxyOf: galaxyOf,
  });

  function isLoopback(url) {
    return (url.protocol === 'http:' || url.protocol === 'https:') &&
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  }

  /* 只有本机前端可以覆盖到本机后端；公网地址不能借查询参数改变 Bearer 的接收方。 */
  function apiBase() {
    const key = 'rm-apibase';
    const deployed = String(window.RM.API_BASE).replace(/\/$/, '');
    let override = '';
    try {
      if (isLoopback(location)) {
        const query = new URLSearchParams(location.search).get('api');
        const stored = query === null ? sessionStorage.getItem(key) : query;
        if (stored) {
          const target = new URL(stored);
          if (isLoopback(target) && !target.username && !target.password) {
            override = target.origin + target.pathname.replace(/\/+$/, '');
          }
        }
      }
    } catch (e) { /* URL 不合法或存储已禁用：使用默认后端 */ }
    try {
      if (override) sessionStorage.setItem(key, override);
      else sessionStorage.removeItem(key);
    } catch (e) { /* 隐私模式忽略 */ }
    return override || deployed;
  }

  function galaxyOf(name) {
    const found = name && categories.find(function (item) { return item.name === name; });
    if (found) return found;
    return {
      id: 'unknown',
      hue: 220,
      get name() { return name || copy('config.categories.unknown.name'); },
      get en() { return copy('config.categories.unknown.en'); },
      get blurb() { return copy('config.categories.unknown.blurb'); },
    };
  }
})();
