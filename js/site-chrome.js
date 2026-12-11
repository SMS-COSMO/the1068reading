/* 统一替换页头品牌标识，并在占位处渲染两栏页脚。 */
(function () {
  'use strict';
  var RM = window.RM = window.RM || {};

  var SITEMAP = [
    { href: 'index.html', key: 'chrome.nav.home' },
    { href: 'explore.html', key: 'chrome.nav.explore' },
    { href: 'submit.html', key: 'chrome.nav.submit' },
    { href: 'quiz.html', key: 'chrome.nav.quiz' },
    { href: 'book.html', key: 'chrome.nav.book' },
    { href: 'report.html', key: 'chrome.nav.report' }
  ];

  function copy(path) { return typeof RM.copy === 'function' ? RM.copy(path, '') : ''; }

  function logos(host, className, combined) {
    ['light', 'dark'].forEach(function (mode) {
      var img = document.createElement('img');
      img.className = className + ' brand-img--' + mode;
      img.src = 'assets/brands/logo-' + (combined ? 'combined-' : '') + mode + '.svg';
      img.width = combined ? 755 : 525;
      img.height = 89;
      img.alt = '';
      img.decoding = 'async';
      host.appendChild(img);
    });
  }

  function node(tag, className, path) {
    var el = document.createElement(tag);
    if (className) el.className = className;
    if (path) el.textContent = copy(path);
    return el;
  }

  function renderFooter(host) {
    var grid = node('div', 'site-foot__grid');
    var brandCol = node('div', 'site-foot__brandcol');
    var brand = node('p', 'site-foot__brand');
    brand.setAttribute('role', 'img');
    brand.setAttribute('aria-label', copy('chrome.brand.name'));
    logos(brand, 'site-foot__logo', true);
    brandCol.appendChild(brand);
    brandCol.appendChild(node('p', 'site-foot__desc', 'chrome.footer.description'));
    grid.appendChild(brandCol);

    var map = node('nav', 'site-foot__map');
    map.setAttribute('aria-label', copy('chrome.footer.sitemap'));
    var links = node('div', 'site-foot__links');
    SITEMAP.forEach(function (item) {
      var a = node('a', '', item.key);
      a.href = item.href;
      links.appendChild(a);
    });
    map.appendChild(node('p', 'site-foot__title', 'chrome.footer.sitemapTitle'));
    map.appendChild(links);
    grid.appendChild(map);
    host.appendChild(grid);

    var bottom = node('div', 'site-foot__bottom');
    bottom.appendChild(node('span', '', 'chrome.footer.colophon'));
    bottom.appendChild(node('span', '', 'chrome.footer.powered'));
    host.appendChild(bottom);
  }

  function mount() {
    document.querySelectorAll('.hud-bar .brand__mark').forEach(function (mark) {
      if (mark.querySelector('.brand__logo')) return;
      mark.textContent = '';
      mark.setAttribute('aria-hidden', 'true');
      logos(mark, 'brand__logo', false);
    });

    var host = document.querySelector('footer.site-foot[data-site-footer]');
    if (host && !host.dataset.siteFooterReady) {
      renderFooter(host);
      host.dataset.siteFooterReady = '1';
    }

    // 其他页面从自己的入口绑定；404 没有页面脚本。
    if (document.body.classList.contains('page-lost')) {
      var skipLink = document.querySelector('.skip-link');
      if (skipLink) {
        var current = new URL(window.location.href);
        current.hash = 'main';
        skipLink.href = current.href;
      }
      if (RM.ui && RM.ui.bindChrome) RM.ui.bindChrome();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mount, { once: true });
  } else {
    mount();
  }

  RM.chrome = {
    get sitemap() {
      return SITEMAP.map(function (item) { return { href: item.href, text: copy(item.key) }; });
    },
    get powered() { return copy('chrome.footer.powered'); }
  };
})();
