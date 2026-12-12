import {lookup, locator, inventory} from '../collection/books.js';
import {allowed, catalogPage, readingPage} from '../collection/access.js';
import {integer, requireThat} from '../trail/requirements.js';

const CITATION = /^([a-z][a-z0-9-]*)\/(\d+)\/(\d+)\/(\d+)$/u;

export function selectionBucket(state) {
  if (!state.selection || typeof state.selection !== 'object') state.selection = {domains: {}};
  if (!state.selection.domains || typeof state.selection.domains !== 'object') state.selection.domains = {};
  return state.selection;
}

export function domainKey(book, version) {
  return book + '/' + version;
}

export function placeOf(ref) {
  return ref.book + '/' + ref.version + '/' + ref.page;
}

export function selectionView(state) {
  const bucket = selectionBucket(state);
  return {revision: state.revision, mode: state.mode, volumes: inventory(), domains: bucket.domains};
}

function parseCitation(citation) {
  const match = CITATION.exec(String(citation));
  requireThat(match, 'bad_citation', '引文定位无效', 400);
  return {book: match[1], version: Number(match[2]), page: Number(match[3]), paragraph: Number(match[4])};
}

function resolvePage(input, mode) {
  requireThat(typeof input.book === 'string' && /^[a-z][a-z0-9-]*$/u.test(input.book),
    'invalid_book', '卷次无效', 400);
  const version = integer(input.version, '版本', 1, 20);
  const issue = lookup(input.book, version);
  requireThat(issue, 'missing', '文献卷不存在', 404);
  const page = integer(input.page, '页码', 1, issue.leaves.length);
  const raw = locator(input.book, version, page);
  requireThat(raw, 'missing', '文献页不存在', 404);
  requireThat(allowed(raw, mode), 'not_available', '此演示席无该页的查阅资格', 403);
  const found = readingPage(input.book, version, page, mode);
  return {issue, ref: {book: input.book, version, page}, found};
}

function domainFor(state, book, version, create = false) {
  const bucket = selectionBucket(state);
  const key = domainKey(book, version);
  let domain = bucket.domains[key];
  if (!domain && create) {
    domain = {book, version, range: null, seen: {}, quotes: {}, updated: null};
    bucket.domains[key] = domain;
  }
  return domain;
}

function optionalNote(value) {
  if (value === undefined || value === null) return '';
  requireThat(typeof value === 'string', 'invalid_text', '研学笔记内容错误', 400);
  const clean = value.trim();
  requireThat(clean.length <= 180 && !/[\u0000-\u001f]/u.test(clean),
    'invalid_text', '研学笔记最多 180 字且不能含控制字符', 400);
  return clean;
}

export function selectionAction(state, operation, input, at) {
  if (operation === 'select_range') {
    requireThat(typeof input.book === 'string', 'invalid_book', '卷次无效', 400);
    const version = integer(input.version, '版本', 1, 20);
    const issue = lookup(input.book, version);
    requireThat(issue, 'missing', '文献卷不存在', 404);
    const from = integer(input.from, '起始页', 1, issue.leaves.length);
    const to = integer(input.to, '结束页', 1, issue.leaves.length);
    requireThat(from <= to, 'bad_range', '起始页不能晚于结束页', 400);
    const domain = domainFor(state, input.book, version, true);
    domain.range = {from, to};
    domain.updated = at;
    return {selection: domainKey(input.book, version), range: domain.range};
  }

  if (operation === 'select_mark') {
    const {ref, found} = resolvePage(input, state.mode);
    const domain = domainFor(state, ref.book, ref.version);
    requireThat(domain && domain.range
      && ref.page >= domain.range.from && ref.page <= domain.range.to,
      'range_required', '请先选定包含该页的连续页段', 409);
    const key = placeOf(ref);
    requireThat(!domain.seen[key], 'already_marked', '该页已登记阅读', 409);
    domain.seen[key] = {...ref, accession: found.accession, at};
    domain.updated = at;
    return {selection: key};
  }

  if (operation === 'select_quote') {
    const {ref, found} = resolvePage(input, state.mode);
    const domain = domainFor(state, ref.book, ref.version);
    requireThat(domain && domain.range
      && ref.page >= domain.range.from && ref.page <= domain.range.to,
      'range_required', '请先选定包含该页的连续页段', 409);
    const key = placeOf(ref);
    requireThat(domain.seen[key], 'unread_page', '请先登记本页已读', 409);
    const paragraph = integer(input.paragraph, '段落', 1, found.paragraphs.length);
    const explanation = optionalNote(input.explanation);
    const citation = key + '/' + paragraph;
    const previous = domain.quotes[citation];
    if (previous && previous.explanation === explanation) {
      return {selection: citation, unchanged: true};
    }
    domain.quotes[citation] = {
      ...ref, paragraph, citation, quote: found.paragraphs[paragraph - 1],
      accession: found.accession, title: found.title, explanation, updated: at,
    };
    domain.updated = at;
    return {selection: citation};
  }

  if (operation === 'select_remove') {
    const citation = String(input.citation ?? '');
    const parsed = parseCitation(citation);
    const domain = domainFor(state, parsed.book, parsed.version);
    requireThat(domain && Object.hasOwn(domain.quotes, citation), 'missing', '没有这条选中引文', 404);
    delete domain.quotes[citation];
    domain.updated = at;
    return {selection: citation};
  }

  throw new Error('unknown selection operation');
}

function readQueryRange(url) {
  const book = url.searchParams.get('book');
  requireThat(typeof book === 'string' && /^[a-z][a-z0-9-]*$/u.test(book),
    'invalid_book', '卷次无效', 400);
  const versionRaw = url.searchParams.get('version');
  requireThat(/^\d+$/u.test(versionRaw ?? ''), 'bad_revision', '版次无效', 400);
  const version = Number(versionRaw);
  const issue = lookup(book, version);
  requireThat(issue, 'missing', '文献卷不存在', 404);
  const fromRaw = url.searchParams.get('from');
  const toRaw = url.searchParams.get('to');
  requireThat(/^\d+$/u.test(fromRaw ?? '') && /^\d+$/u.test(toRaw ?? ''),
    'bad_range', '页段无效', 400);
  const from = Number(fromRaw);
  const to = Number(toRaw);
  requireThat(Number.isSafeInteger(from) && Number.isSafeInteger(to)
    && from >= 1 && to <= issue.leaves.length && from <= to,
    'bad_range', '页段超出该卷范围', 400);
  return {book, version, issue, from, to};
}

// 依据点击下载时链接里固定的版次、页段与引文清单出具证据。
// state 由服务端按 ?revision= 读出，因此之后的改选不会影响这份导出。
export function buildSelectionExport(state, url, mode, at) {
  const {book, version, issue, from, to} = readQueryRange(url);
  const bucket = selectionBucket(state);
  const domain = bucket.domains[domainKey(book, version)];
  const wanted = (url.searchParams.get('citations') ?? '')
    .split(',').map(item => item.trim()).filter(Boolean);

  const included = [];
  const excluded = [];
  const seenCitations = new Set();
  for (const citation of wanted) {
    if (seenCitations.has(citation)) continue;
    seenCitations.add(citation);
    let ref;
    try {
      ref = parseCitation(citation);
    } catch (error) {
      excluded.push({citation, reason: 'bad_citation'});
      continue;
    }
    if (ref.book !== book || ref.version !== version
      || ref.page < from || ref.page > to) {
      excluded.push({citation, reason: 'out_of_range'});
      continue;
    }
    const raw = locator(book, version, ref.page);
    if (!raw || !allowed(raw, mode)) {
      excluded.push({citation, reason: 'not_available'});
      continue;
    }
    const record = domain?.quotes?.[citation];
    if (!record) {
      excluded.push({citation, reason: 'not_in_snapshot'});
      continue;
    }
    included.push(record);
  }
  included.sort((a, b) => a.page - b.page || a.paragraph - b.paragraph);

  const catalog = catalogPage(book, version, mode);
  const missing = catalog.leaves
    .filter(leaf => leaf.number >= from && leaf.number <= to && !leaf.available)
    .map(leaf => ({page: leaf.number, title: leaf.title, reason: 'onsite_only'}));

  return {
    book, version, name: issue.name, accession: issue.accession, editionDate: issue.date,
    mode, revision: state.revision, at: at.toISOString(),
    range: {from, to},
    totalPages: to - from + 1,
    includedPages: [...new Set(included.map(item => item.page))].length,
    included, missing, excluded,
  };
}

export function selectionFilename(snapshot) {
  const {book, version, range} = snapshot;
  const pad = value => String(value).padStart(2, '0');
  return `selection-${book}-v${version}-p${pad(range.from)}-${pad(range.to)}.txt`;
}

export function renderSelection(snapshot) {
  const lines = [
    snapshot.name + ' · ' + snapshot.accession + ' · 第' + snapshot.version + '版（' + snapshot.editionDate + '）',
    '选页段：第 ' + snapshot.range.from + '–' + snapshot.range.to + ' 页（共 ' + snapshot.totalPages + ' 页）',
    '阅览席：' + (snapshot.mode === 'onsite' ? '到馆演示席' : '校外演示席'),
    '工作版次：' + snapshot.revision,
    '出具时间：' + snapshot.at,
    '',
    '【缺页说明】',
  ];
  if (snapshot.missing.length === 0) {
    lines.push('本段各页在当前阅览席均可查阅，没有未收入页。');
  } else {
    for (const page of snapshot.missing) {
      lines.push('第 ' + page.page + ' 页《' + page.title + '》仅到馆演示席可查，'
        + '本次下载不补入该页原文、影印或引文。');
    }
    lines.push('未收入 ' + snapshot.missing.length + ' 页；已收入 ' + snapshot.includedPages
      + ' 个含引文的页（页段内其余页可在导览台快读核对）。');
  }
  if (snapshot.excluded.length) {
    lines.push('');
    lines.push('【未纳入的引文】');
    for (const item of snapshot.excluded) lines.push(item.citation + '：' + item.reason);
  }
  lines.push('', '【选中引文】');
  if (snapshot.included.length === 0) {
    lines.push('当前页段内还没有登记选中引文。');
  } else {
    for (const note of snapshot.included) {
      lines.push('', note.accession + ' · 第' + note.version + '版 第' + note.page
        + '页 第' + note.paragraph + '段 · ' + note.title);
      lines.push(note.quote);
      if (note.explanation) lines.push('笔记 · ' + note.explanation);
    }
  }
  lines.push('', '（本文件按点击下载时链接固定的卷、版次、页段与引文清单出具。）', '');
  return lines.join('\n');
}
