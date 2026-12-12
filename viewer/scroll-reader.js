import {button, element, citation} from './dom.js';
import {leafPath, query} from './client.js';
import {quoteEditor} from './quote-editor.js';

const placeOf = note => note.book + '/' + note.version + '/' + note.page;

// 连续页段的跨屏快读：每张页卡固定对应一个「卷/版/页」，
// 原文与影印在页卡进入视口附近时才加载；首屏只主动取页段第一页。
// 每次重建页域都有代次令牌并中止旧请求，慢到的旧页不会写入新页域。
export function createScrollReader(host, deps) {
  let generation = 0;
  let observer = null;
  let entries = new Map();
  let domain = null;
  let catalog = null;
  let model = null;
  let indicator = null;
  let currentKey = null;
  const ratios = new Map();

  function destroy() {
    generation++;
    for (const entry of entries.values()) entry.controller?.abort();
    observer?.disconnect();
    observer = null;
    entries.clear();
  }

  function setCurrent(key) {
    if (key === currentKey) return;
    currentKey = key;
    const entry = entries.get(key);
    if (!indicator || !entry) return;
    const leaf = entry.leaf;
    indicator.dataset.currentKey = key;
    indicator.textContent = '当前版页：' + catalog.accession + ' · 第' + domain.version + '版 · 第'
      + entry.number + '页《' + leaf.title + '》';
  }

  function pickCurrent() {
    let best = null;
    let bestRatio = -1;
    for (const [key, ratio] of ratios) {
      if (ratio > 0 && ratio > bestRatio) {
        best = key;
        bestRatio = ratio;
      }
    }
    if (best) setCurrent(best);
  }

  function observeIntersections() {
    observer = new IntersectionObserver(list => {
      for (const item of list) {
        const key = item.target.dataset.pageCard;
        ratios.set(key, item.intersectionRatio);
        if (item.isIntersecting) {
          const entry = entries.get(key);
          if (entry && !entry.restricted) loadCard(entry);
        }
      }
      pickCurrent();
    }, {root: null, rootMargin: '0px 0px', threshold: [0.05, 0.25, 0.6]});
    for (const entry of entries.values()) observer.observe(entry.card);
  }

  function buildCard(leaf, key) {
    const restricted = leaf.available === false;
    const badge = element('span', {class: 'mark-badge', 'data-mark-badge': true}, '未登记');
    const head = element('div', {class: 'page-head'},
      element('h4', {}, '第 ' + leaf.number + ' 页 · ' + leaf.title), badge);
    const card = element('article', {
      class: 'page-card' + (restricted ? ' restricted' : ''),
      'data-page-card': key, 'data-page': key, 'data-page-number': String(leaf.number),
      'aria-label': '第 ' + leaf.number + ' 页 ' + leaf.title,
    });
    card.append(head);
    if (restricted) {
      card.append(element('div', {class: 'restricted-notice', 'data-restricted': true},
        element('p', {}, '本页是只到馆可查的原件页：校外演示席不提供原文与影印。'),
        element('p', {class: 'citation'}, '选段导出会在缺页说明中登记第 ' + leaf.number + ' 页，不会补入未授权证据。')));
      return card;
    }
    const img = element('img', {
      alt: '第 ' + leaf.number + ' 页合成影印示意', width: '176', height: '230',
      decoding: 'async', 'data-page-img': true,
    });
    const slot = element('div', {class: 'img-slot', 'data-img-slot': true}, img);
    const transcript = element('div', {class: 'transcript', 'data-transcript': true},
      element('p', {class: 'muted'}, '原文随滚动加载…'));
    const actionsRow = element('div', {class: 'actions', 'data-page-actions': true});
    const quotesHost = element('div', {class: 'card-quotes', 'data-card-quotes': true});
    const editorSlot = element('div', {'data-editor-slot': true});
    card.append(element('div', {class: 'page-body'}, slot, transcript),
      actionsRow, quotesHost, editorSlot);
    return card;
  }

  function openEditor(entry, previous = null) {
    const slot = entry.editorSlot;
    slot.replaceChildren();
    const start = entry.readyPromise ?? Promise.resolve(entry.page);
    start.then(() => {
      if (generation !== entry.gen || !entry.card.isConnected) return;
      quoteEditor(slot, entry.page, previous, async payload => {
        const ok = await deps.submit('select_quote', payload);
        if (ok) slot.replaceChildren();
        return ok;
      }, () => slot.replaceChildren());
    }).catch(() => {});
  }

  function syncCard(entry) {
    if (entry.restricted) return;
    const d = model?.domains?.[domainKeyOf(domain)];
    const key = entry.key;
    const read = Boolean(d?.seen?.[key]);
    entry.badge.textContent = read ? '已登记阅读' : '未登记';
    entry.badge.dataset.read = String(read);
    entry.actionsRow.replaceChildren();
    if (!read) {
      entry.actionsRow.append(button('登记本页已读', () => {
        deps.submit('select_mark', {book: domain.book, version: domain.version, page: entry.number});
      }, {'data-mark': true, class: 'secondary'}));
    } else {
      entry.actionsRow.append(button('登记引文 / 写笔记', () => openEditor(entry),
        {'data-compose-page': true}));
    }
    const notes = Object.values(d?.quotes ?? {})
      .filter(note => placeOf(note) === key)
      .sort((a, b) => a.paragraph - b.paragraph);
    entry.quotesHost.replaceChildren();
    for (const note of notes) {
      const item = element('div', {class: 'card-quote'},
        element('p', {class: 'citation'}, citation(note)),
        element('blockquote', {}, note.quote),
        note.explanation ? element('p', {class: 'card-note'}, '笔记 · ' + note.explanation) : null,
        element('div', {class: 'actions'},
          button('编辑', () => openEditor(entry, note), {class: 'secondary', 'data-card-edit': note.citation}),
          button('移除', () => deps.submit('select_remove', {citation: note.citation}),
            {class: 'secondary', 'data-card-remove': note.citation})));
      entry.quotesHost.append(item);
    }
  }

  function domainKeyOf(value) {
    return value.book + '/' + value.version;
  }

  function loadCard(entry) {
    if (entry.restricted || !entry.transcript) return Promise.resolve();
    if (entry.readyPromise) return entry.readyPromise;
    const controller = new AbortController();
    entry.controller = controller;
    entry.readyPromise = (async () => {
      try {
        const data = await query(leafPath({book: domain.book, version: domain.version, page: entry.number}), {
          signal: AbortSignal.any([controller.signal, deps.signal]),
        });
        if (generation !== entry.gen || controller.signal.aborted || deps.signal.aborted) return;
        entry.page = data;
        entry.transcript.replaceChildren(
          element('ol', {class: 'paragraphs'}, ...data.paragraphs.map(p => element('li', {}, p))));
        const img = entry.img;
        img.addEventListener('error', () => {
          img.replaceWith(element('p', {class: 'error'}, '影印示意加载失败，仍可使用逐段原文。'));
        }, {once: true});
        img.src = '/api/' + leafPath(data) + '.png';
        syncCard(entry);
      } catch (error) {
        if (controller.signal.aborted || deps.signal.aborted || generation !== entry.gen) return;
        entry.readyPromise = null;
        entry.transcript.replaceChildren(
          element('p', {class: 'error'}, error.message),
          button('重试本页', () => loadCard(entry), {class: 'secondary'}));
      }
    })();
    return entry.readyPromise;
  }

  function render(nextDomain, nextCatalog, nextModel) {
    destroy();
    const gen = generation;
    domain = nextDomain;
    catalog = nextCatalog;
    model = nextModel;
    currentKey = null;
    ratios.clear();
    host.replaceChildren();
    host.dataset.reader = 'scroll';
    indicator = element('p', {class: 'current-page', 'data-current-page': true, 'aria-live': 'polite'},
      '当前版页：第 ' + domain.range.from + ' 页（滚动时随页卡更新）');
    host.append(indicator);
    for (let number = domain.range.from; number <= domain.range.to; number++) {
      const leaf = catalog.leaves.find(item => item.number === number)
        ?? {number, title: '第 ' + number + ' 页', available: true};
      const key = domain.book + '/' + domain.version + '/' + number;
      const card = buildCard(leaf, key);
      const entry = {
        key, number, leaf, card, gen,
        restricted: leaf.available === false,
        img: card.querySelector('[data-page-img]'),
        transcript: card.querySelector('[data-transcript]'),
        actionsRow: card.querySelector('[data-page-actions]'),
        quotesHost: card.querySelector('[data-card-quotes]'),
        editorSlot: card.querySelector('[data-editor-slot]'),
        badge: card.querySelector('[data-mark-badge]'),
        controller: null, page: null, readyPromise: null,
      };
      entries.set(key, entry);
      host.append(card);
      syncCard(entry);
    }
    observeIntersections();
    const first = entries.get(domain.book + '/' + domain.version + '/' + domain.range.from);
    if (first && !first.restricted) loadCard(first);
    setCurrent(first ? first.key : null);
  }

  function sync(nextModel) {
    model = nextModel;
    for (const entry of entries.values()) syncCard(entry);
  }

  async function editQuote(citation) {
    const note = model?.domains?.[domainKeyOf(domain)]?.quotes?.[citation];
    if (!note) return false;
    const entry = entries.get(placeOf(note));
    if (!entry) return false;
    entry.card.scrollIntoView({block: 'center', behavior: 'instant'});
    if (!entry.restricted) await loadCard(entry);
    if (generation === entry.gen && entry.card.isConnected) openEditor(entry, note);
    return true;
  }

  return {render, sync, editQuote, destroy};
}
