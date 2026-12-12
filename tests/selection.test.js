import {test} from 'node:test';
import assert from 'node:assert/strict';
import {inventory, lookup} from '../collection/books.js';
import {catalogPage} from '../collection/access.js';
import {sessions} from '../local/sessions.js';
import {
  selectionView, buildSelectionExport, renderSelection, selectionFilename,
} from '../selection/desk.js';
import {direct, listening} from './workbench.js';

function fixture(t, mode = 'remote') {
  const store = sessions(':memory:');
  t.after(() => store.close());
  return {store, lesson: direct(store, mode)};
}

function exportUrl(overrides = {}) {
  const params = new URLSearchParams({
    book: 'letters', version: '1', from: '6', to: '9',
    citations: 'letters/1/6/1,letters/1/8/2', revision: '0', ...overrides,
  });
  return new URL('http://example.invalid/api/selection/export?' + params.toString());
}

test('the new correspondence volume has at least twenty pages in two editions with onsite-only leaves', () => {
  const letters = inventory().find(volume => volume.id === 'letters');
  assert.ok(letters, '应登记成套通信卷');
  assert.equal(letters.accession, 'TX-204');
  assert.equal(letters.versions.length, 2);
  for (const version of letters.versions) assert.ok(version.size >= 20, '合成卷不少于二十页');
  const remote = catalogPage('letters', 1, 'remote');
  const onsite = catalogPage('letters', 1, 'onsite');
  const blocked = remote.leaves.filter(leaf => !leaf.available).map(leaf => leaf.number);
  assert.deepEqual(blocked, [7, 18]);
  assert.deepEqual(onsite.leaves.filter(leaf => !leaf.available), []);
  const v1p4 = lookup('letters', 1).leaves[3].paragraphs[0];
  const v2p4 = lookup('letters', 2).leaves[3].paragraphs[0];
  assert.notEqual(v1p4, v2p4);
});

test('a page segment and its quotes persist per edition and volume and reappear after switching', t => {
  const {lesson} = fixture(t);
  lesson.act('select_range', {book: 'letters', version: 1, from: 2, to: 5});
  lesson.act('select_mark', {book: 'letters', version: 1, page: 3});
  lesson.act('select_quote', {book: 'letters', version: 1, page: 3, paragraph: 1,
    explanation: '走廊投稿编号以第三页为准。'});
  lesson.act('select_mark', {book: 'letters', version: 1, page: 4});
  lesson.act('select_quote', {book: 'letters', version: 1, page: 4, paragraph: 2,
    explanation: '借用书目夹在第四页。'});
  // 切到另一版：该版是独立选择域，初始为空。
  lesson.act('select_range', {book: 'letters', version: 2, from: 3, to: 6});
  lesson.act('select_mark', {book: 'letters', version: 2, page: 4});
  lesson.act('select_quote', {book: 'letters', version: 2, page: 4, paragraph: 1, explanation: '校订版改到服务台。'});
  // 切到另一卷：同样独立保存。
  lesson.act('select_range', {book: 'docks', version: 1, from: 1, to: 2});
  lesson.act('select_mark', {book: 'docks', version: 1, page: 1});
  lesson.act('select_quote', {book: 'docks', version: 1, page: 1, paragraph: 1, explanation: '旧桌在门厅。'});

  const view = selectionView(lesson.read());
  assert.equal(view.domains['letters/1'].range.from, 2);
  assert.equal(view.domains['letters/1'].range.to, 5);
  assert.equal(Object.keys(view.domains['letters/1'].quotes).length, 2);
  assert.ok(view.domains['letters/1'].seen['letters/1/3']);
  assert.match(view.domains['letters/1'].quotes['letters/1/3/1'].quote, /送稿顺序/u);
  assert.equal(view.domains['letters/2'].quotes['letters/2/4/1'].quote,
    '午后交流改到一楼服务台旁举行，值日记录由两人共同署名。');
  assert.ok(view.domains['docks/1'].quotes['docks/1/1/1']);

  // 回到 letters/1：新选择仍在。
  const back = selectionView(lesson.read());
  assert.deepEqual(Object.keys(back.domains['letters/1'].quotes).sort(),
    ['letters/1/3/1', 'letters/1/4/2']);
});

test('range and quote registration enforce sequence, scope and authorization', t => {
  const {lesson} = fixture(t, 'remote');
  assert.throws(() => lesson.act('select_mark', {book: 'letters', version: 1, page: 3}),
    {code: 'range_required'});
  lesson.act('select_range', {book: 'letters', version: 1, from: 6, to: 9});
  assert.throws(() => lesson.act('select_range', {book: 'letters', version: 1, from: 9, to: 6}),
    {code: 'bad_range'});
  assert.throws(() => lesson.act('select_mark', {book: 'letters', version: 1, page: 7}),
    {code: 'not_available'});
  assert.throws(() => lesson.act('select_quote', {book: 'letters', version: 1, page: 6, paragraph: 1}),
    {code: 'unread_page'});
  lesson.act('select_mark', {book: 'letters', version: 1, page: 6});
  const saved = lesson.act('select_quote', {book: 'letters', version: 1, page: 6, paragraph: 1, explanation: ''});
  assert.equal(saved.selection, 'letters/1/6/1');
  // 重复保存相同内容是幂等成功，不报错。
  const again = lesson.act('select_quote', {book: 'letters', version: 1, page: 6, paragraph: 1, explanation: ''});
  assert.equal(again.unchanged, true);
  assert.throws(() => lesson.act('select_remove', {citation: 'letters/1/9/1'}), {code: 'missing'});
});

test('remote export lists onsite-only pages as missing and never includes their evidence', t => {
  const {lesson} = fixture(t, 'remote');
  lesson.act('select_range', {book: 'letters', version: 1, from: 6, to: 9});
  lesson.act('select_mark', {book: 'letters', version: 1, page: 6});
  lesson.act('select_quote', {book: 'letters', version: 1, page: 6, paragraph: 1,
    explanation: '选段规则四要素。'});
  lesson.act('select_mark', {book: 'letters', version: 1, page: 8});
  lesson.act('select_quote', {book: 'letters', version: 1, page: 8, paragraph: 2,
    explanation: '勘误条不改页序。'});
  const state = lesson.read();
  const snapshot = buildSelectionExport(state, exportUrl({revision: String(state.revision)}), 'remote', new Date());
  assert.deepEqual(snapshot.missing.map(item => item.page), [7]);
  assert.match(snapshot.missing[0].title, /原件留查/u);
  assert.deepEqual(snapshot.included.map(item => item.citation), ['letters/1/6/1', 'letters/1/8/2']);
  const text = renderSelection(snapshot);
  assert.match(text, /TX-204 · 第1版 第6页 第1段/u);
  assert.match(text, /学员选取一段连续页后/u);
  assert.match(text, /第 7 页《原件留查》仅到馆演示席可查/u);
  assert.doesNotMatch(text, /部分通信原件只在到馆演示席提供/u);
  assert.match(selectionFilename(snapshot), /^selection-letters-v1-p06-09\.txt$/u);
});

test('onsite seat export can include the originally restricted page evidence', t => {
  const {lesson} = fixture(t, 'onsite');
  lesson.act('select_range', {book: 'letters', version: 1, from: 7, to: 7});
  lesson.act('select_mark', {book: 'letters', version: 1, page: 7});
  lesson.act('select_quote', {book: 'letters', version: 1, page: 7, paragraph: 2,
    explanation: '保管席当面登记。'});
  const state = lesson.read();
  const url = exportUrl({from: '7', to: '7', citations: 'letters/1/7/2', revision: String(state.revision)});
  const snapshot = buildSelectionExport(state, url, 'onsite', new Date());
  assert.deepEqual(snapshot.missing, []);
  assert.equal(snapshot.included[0].quote, '第七页的调阅须由保管席当面登记，校外席仅能查到目录。');
  assert.match(renderSelection(snapshot), /第七页的调阅须由保管席当面登记/u);
});

test('an export pinned to an older revision keeps click-time selection after later edits', t => {
  const {lesson, store} = fixture(t);
  lesson.act('select_range', {book: 'letters', version: 1, from: 10, to: 12});
  lesson.act('select_mark', {book: 'letters', version: 1, page: 11});
  lesson.act('select_quote', {book: 'letters', version: 1, page: 11, paragraph: 1,
    explanation: '旧选区的交接记录。'});
  const pinnedRevision = lesson.read().revision;
  // 点击下载之后，学员改选新页域并登记新引文。
  lesson.act('select_range', {book: 'letters', version: 1, from: 13, to: 15});
  lesson.act('select_mark', {book: 'letters', version: 1, page: 14});
  lesson.act('select_quote', {book: 'letters', version: 1, page: 14, paragraph: 2,
    explanation: '新选区的核对表。'});
  const pinnedState = store.read(lesson.id, pinnedRevision);
  const oldUrl = exportUrl({from: '10', to: '12', citations: 'letters/1/11/1', revision: String(pinnedRevision)});
  const oldExport = renderSelection(buildSelectionExport(pinnedState, oldUrl, 'remote', new Date()));
  assert.match(oldExport, /跨馆借还的通信副本/u);
  assert.doesNotMatch(oldExport, /第十四页的核对表/u);
  const currentState = lesson.read();
  const newUrl = exportUrl({from: '13', to: '15', citations: 'letters/1/14/2', revision: String(currentState.revision)});
  const newExport = renderSelection(buildSelectionExport(currentState, newUrl, 'remote', new Date()));
  assert.match(newExport, /第十四页的核对表要求/u);
  assert.doesNotMatch(newExport, /跨馆借还的通信副本/u);
});

test('selection HTTP routes require enrolment and the export is an attachment snapshot', async t => {
  const {origin, seat} = await listening(t, 'unused');
  const anonymous = await fetch(origin + '/api/selection');
  assert.equal(anonymous.status, 401);
  const desk = await seat('remote');
  const view = await desk.get('/api/selection').then(r => r.json());
  assert.equal(view.mode, 'remote');
  assert.ok(view.volumes.some(volume => volume.id === 'letters'));
  const range = await desk.act('select_range', {book: 'letters', version: 1, from: 2, to: 4}, 'sel-range-001', 0);
  assert.equal(range.status, 201);
  assert.equal(range.body.revision, 1);
  await desk.act('select_mark', {book: 'letters', version: 1, page: 3}, 'sel-mark-001', 1);
  const quote = await desk.act('select_quote',
    {book: 'letters', version: 1, page: 3, paragraph: 2, explanation: '编号以第三页为准。'},
    'sel-quote-001', 2);
  assert.equal(quote.status, 201);
  const href = '/api/selection/export.txt?book=letters&version=1&from=2&to=4'
    + '&citations=letters%2F1%2F3%2F2&revision=' + quote.body.revision;
  const reply = await desk.get(href);
  assert.equal(reply.status, 200);
  assert.equal(reply.headers.get('content-type'), 'text/plain; charset=utf-8');
  assert.match(reply.headers.get('content-disposition'), /attachment; filename="selection-letters-v1-p02-04\.txt"/u);
  assert.equal(reply.headers.get('cache-control'), 'no-store');
  const text = await reply.text();
  assert.match(text, /投稿编号登记在通信第三页/u);
  assert.match(text, /第 2–4 页/u);
  const preview = await desk.get(href.replace('export.txt', 'preview')).then(r => r.json());
  assert.equal(preview.included[0].citation, 'letters/1/3/2');
  // 未登记的引文清单键不会补出证据。
  const ghost = await desk.get('/api/selection/preview?book=letters&version=1&from=2&to=4'
    + '&citations=letters%2F1%2F4%2F1&revision=' + quote.body.revision).then(r => r.json());
  assert.equal(ghost.included.length, 0);
  assert.equal(ghost.excluded[0].reason, 'not_in_snapshot');
});
