/* 奖品书架：鼠标、触屏和方向键共用同一个选中状态。 */
(function () {
  'use strict';
  const RM = window.RM;
  const UI = RM.ui;
  const copy = (key, vars) => RM.copy('home.shelf.' + key, '', vars);
  const spines = ['ticket', 'goggles', 'card', 'holder', 'bookmark', 'manual'];
  const host = document.getElementById('prizeList');
  const detail = document.getElementById('prizeDetail');
  UI.bindChrome();
  RM.fx.reveal(document);
  if (!host || !detail) return;

  const esc = UI.esc;
  const indexText = i => String(i + 1).padStart(2, '0');
  function select(i) {
    if (!spines[i]) return;
    const key = 'items.' + spines[i];
    const name = copy(key + '.name');
    host.querySelectorAll('button').forEach((btn, n) => {
      btn.classList.toggle('is-active', n === i);
      btn.setAttribute('aria-pressed', n === i ? 'true' : 'false');
    });
    detail.innerHTML = '<p class="chap prize-detail__eyebrow"><span class="chap__no">' + indexText(i) + '</span>' +
      esc(copy(key + '.en')) + '</p><h3 class="prize-detail__name">' + esc(name) + '</h3>' +
      '<p class="prize-detail__desc">' + esc(copy(key + '.description')) + '</p>' +
      '<p class="prize-detail__cond"><span class="prize-detail__cond-label">' + esc(copy('conditions')) + '</span>' +
      '<span>' + esc(copy(key + '.condition')) + '</span></p>';
  }

  host.innerHTML = spines.map((key, i) => {
    const name = copy('items.' + key + '.name');
    return '<li class="prize-item"><button type="button" class="book-spine" data-prize="' + i +
      '" aria-controls="prizeDetail" aria-pressed="false" aria-label="' + esc(copy('itemLabel', { number: i + 1, name })) +
      '"><span class="book-spine__title">' + esc(name) + '</span><span class="book-spine__sub">' + indexText(i) + '</span></button></li>';
  }).join('');
  host.addEventListener('click', event => {
    const btn = event.target.closest('[data-prize]');
    if (btn) select(Number(btn.dataset.prize));
  });
  host.addEventListener('keydown', event => {
    const btn = event.target.closest('[data-prize]');
    if (!btn) return;
    const last = spines.length - 1;
    const current = Number(btn.dataset.prize);
    let next;
    switch (event.key) {
      case 'Home': next = 0; break;
      case 'End': next = last; break;
      case 'ArrowLeft': case 'ArrowUp': next = current ? current - 1 : last; break;
      case 'ArrowRight': case 'ArrowDown': next = current === last ? 0 : current + 1; break;
      default: return;
    }
    event.preventDefault();
    host.querySelectorAll('button')[next].focus();
    select(next);
  });
  select(0);
})();
