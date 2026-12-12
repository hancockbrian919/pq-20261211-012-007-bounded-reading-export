import assert from 'node:assert/strict';

const card = key => `[data-page-card="${key}"]`;

async function clickAction(page, action, click) {
  const responsePromise = page.waitForResponse(
    item => item.url().endsWith('/api/act/' + action), {timeout: 45000});
  await click();
  const response = await responsePromise;
  assert.equal(response.status(), 201, await response.text().catch(() => ''));
  const body = await response.json();
  await page.waitForFunction(() => {
    const text = document.getElementById('announcement')?.textContent ?? '';
    return text.includes('办理完成') || text.includes('已确认原办理结果');
  }, {timeout: 45000});
  return body;
}

async function waitImage(page, key) {
  await page.waitForFunction(target => {
    const img = document.querySelector(`[data-page-card="${target}"] img`);
    return Boolean(img) && img.naturalWidth === 176;
  }, key, {timeout: 45000});
}

async function markAndQuote(page, key, paragraph, explanation, citation) {
  await page.locator(card(key)).scrollIntoViewIfNeeded();
  await waitImage(page, key);
  await page.locator(card(key) + ' [data-transcript] ol').waitFor({state: 'visible', timeout: 45000});
  await clickAction(page, 'select_mark', () =>
    page.locator(card(key) + ' [data-mark]').click());
  await page.locator(card(key) + ' [data-compose-page]').waitFor({state: 'visible', timeout: 45000});
  await page.locator(card(key) + ' [data-compose-page]').click();
  await page.locator(card(key) + ' select[name="paragraph"]').selectOption(String(paragraph));
  await page.locator(card(key) + ' [data-quote-note]').fill(explanation);
  await clickAction(page, 'select_quote', () =>
    page.locator(card(key) + ' [data-save-quote]').click());
  await page.locator(`[data-evidence-citation="${citation}"]`).waitFor({state: 'visible', timeout: 45000});
}

function normalizeArtifact(text) {
  return text.split('\n').filter(line => !line.startsWith('出具时间：')).join('\n');
}

function normalizePreview(preview) {
  return {
    book: preview.book, version: preview.version, name: preview.name,
    accession: preview.accession, editionDate: preview.editionDate, mode: preview.mode,
    revision: preview.revision, range: preview.range, totalPages: preview.totalPages,
    includedPages: preview.includedPages,
    included: preview.included.map(note => ({
      citation: note.citation, accession: note.accession, version: note.version,
      page: note.page, paragraph: note.paragraph, title: note.title,
      quote: note.quote, explanation: note.explanation,
    })),
    missing: preview.missing.map(page => ({page: page.page, title: page.title, reason: page.reason})),
    excluded: preview.excluded,
  };
}

export async function selectionScenario(page, monitor, origin) {
  const results = {races: {}};
  const restrictedLeafRequests = [];
  page.on('request', request => {
    if (request.url().includes('/api/leaf/letters/1/7')
      || request.url().includes('/api/leaf/letters/2/7')) {
      restrictedLeafRequests.push(request.url());
    }
  });

  await page.goto(origin, {waitUntil: 'load'});
  await page.locator('[data-seat="remote"]').waitFor({state: 'visible'});
  const initial = await monitor.capture();
  results.initial = initial;
  assert.ok(initial.requests.some(row => row.path === '/main.js'));
  assert.ok(initial.requests.some(row => row.path === '/api/trail'));
  assert.ok(initial.requests.every(row => !['transcript', 'facsimile', 'portfolio'].includes(row.type)));

  // 选择校外演示席并进入新的选页快读工作台。
  await page.locator('[data-seat="remote"]').click();
  await page.locator('[data-selection]').waitFor({state: 'visible'});
  monitor.stage('entry');
  await page.locator('[data-selection]').click();
  await page.locator('[data-volume]').waitFor({state: 'visible', timeout: 15000});
  await page.locator('[data-volume]').selectOption('letters');
  await page.locator('[data-edition]').selectOption('1');
  await page.waitForTimeout(150);

  // 首次打开选区：页段 2–5。预算窗口在点击「选定页段」前开始，滚动前截止测量。
  await page.locator('[data-range-from]').fill('2');
  await page.locator('[data-range-to]').fill('5');
  monitor.stage('sel-initial');
  const firstPngResponse = page.waitForResponse(
    item => item.url().includes('/api/leaf/letters/1/2.png'), {timeout: 45000});
  await clickAction(page, 'select_range', () => page.locator('[data-apply-range]').click());
  await waitImage(page, 'letters/1/2');
  await (await firstPngResponse).finished();
  await page.locator(card('letters/1/2') + ' .paragraphs li').first().waitFor({state: 'visible'});
  await page.waitForTimeout(250); // 让相交回调 settle，但不执行任何滚动
  const budgetCapture = await monitor.capture();
  const facRows = budgetCapture.requests
    .filter(row => row.stage === 'sel-initial' && row.type === 'facsimile');
  const facOpen = budgetCapture.openRequests
    .filter(row => row.stage === 'sel-initial' && row.type === 'facsimile');
  results.budget = {
    variant: null,
    facsimileCount: facRows.length + facOpen.length,
    wireBytes: facRows.reduce((sum, row) => sum + row.wireBytes, 0),
    rows: [...facRows.map(row => ({path: row.path, wireBytes: row.wireBytes, status: row.status})),
      ...facOpen.map(row => ({path: row.path, open: true}))],
  };
  assert.ok(results.budget.facsimileCount <= 2,
    '滚动前影印请求最多两张，实际 ' + results.budget.facsimileCount);
  assert.ok(results.budget.wireBytes <= 14000,
    '滚动前影印总量不超过 14000 字节，实际 ' + results.budget.wireBytes);
  assert.deepEqual(results.budget.rows.map(row => row.path), ['/api/leaf/letters/1/2.png']);

  // 跨屏滚动续读，并在第 3、4 页登记已读标记与部分引文。
  monitor.stage('sel-scroll');
  await markAndQuote(page, 'letters/1/3', 1, '第三页投稿编号按送稿顺序核对。', 'letters/1/3/1');
  await page.waitForFunction(() =>
    /第\s*3\s*页/u.test(document.querySelector('[data-current-page]')?.textContent ?? ''));
  await markAndQuote(page, 'letters/1/4', 2, '第四页互助书目夹在页间。', 'letters/1/4/2');
  assert.equal(await page.locator(card('letters/1/3') + ' [data-mark-badge]').textContent(), '已登记阅读');
  const p3Citation = await page.locator(card('letters/1/3') + ' .citation').first().textContent();
  assert.match(p3Citation, /TX-204\s*·\s*第1版\s*·\s*3页\s+1段/u);
  assert.equal(await page.locator(`[data-evidence-citation="letters/1/3/1"] blockquote`).textContent(),
    '教学新楼走廊的读者投稿，按送稿顺序张贴在公告栏。');

  // 切到另一版：该版是独立选择域，登记新选择后再切回，旧选择必须原样可见。
  monitor.stage('domains');
  await page.locator('[data-edition]').selectOption('2');
  await page.locator('[data-range-from]').fill('3');
  await page.locator('[data-range-to]').fill('6');
  await clickAction(page, 'select_range', () => page.locator('[data-apply-range]').click());
  await waitImage(page, 'letters/2/3');
  await markAndQuote(page, 'letters/2/4', 1, '校订版互助地点改到一楼服务台。', 'letters/2/4/1');
  assert.equal(await page.locator(`[data-evidence-citation="letters/2/4/1"] blockquote`).textContent(),
    '午后交流改到一楼服务台旁举行，值日记录由两人共同署名。');

  await page.locator('[data-edition]').selectOption('1');
  await page.waitForFunction(() =>
    document.querySelector('[data-page-card="letters/1/2"]') !== null);
  await page.waitForFunction(() =>
    document.querySelector('[data-range-from]')?.value === '2'
    && document.querySelector('[data-range-to]')?.value === '5');
  await page.locator(`[data-evidence-citation="letters/1/3/1"]`).waitFor({state: 'visible'});
  assert.deepEqual(await page.locator('[data-page-card]').evaluateAll(nodes =>
    nodes.map(node => node.getAttribute('data-page'))),
    ['letters/1/2', 'letters/1/3', 'letters/1/4', 'letters/1/5']);

  // 切到另一卷 docks，登记后再切回 letters，选择仍在。
  await page.locator('[data-volume]').selectOption('docks');
  await page.locator('[data-range-from]').fill('1');
  await page.locator('[data-range-to]').fill('2');
  await clickAction(page, 'select_range', () => page.locator('[data-apply-range]').click());
  await markAndQuote(page, 'docks/1/1', 1, '旧桌先放在门厅临时使用。', 'docks/1/1/1');
  await page.locator('[data-volume]').selectOption('letters');
  await page.waitForFunction(() =>
    document.querySelector('[data-page-card="letters/1/2"]') !== null);
  await page.locator(`[data-evidence-citation="letters/1/3/1"]`).waitFor({state: 'visible'});

  // 改选页域为 6–9（含仅到馆的第 7 页），在公开页 6、8 登记引文后导出对照。
  monitor.stage('export');
  await page.locator('[data-range-from]').fill('6');
  await page.locator('[data-range-to]').fill('9');
  await clickAction(page, 'select_range', () => page.locator('[data-apply-range]').click());
  await waitImage(page, 'letters/1/6');
  await page.locator(card('letters/1/7') + ' [data-restricted]').waitFor({state: 'visible'});
  assert.match(await page.locator('[data-missing]').textContent(), /第\s*7\s*页《原件留查》/u);
  assert.deepEqual(restrictedLeafRequests, []);
  await markAndQuote(page, 'letters/1/6', 1, '选段规则要求卷版页段齐全。', 'letters/1/6/1');
  await markAndQuote(page, 'letters/1/8', 2, '勘误条说明页序不变。', 'letters/1/8/2');

  const comparisonHref = await page.locator('[data-export-selection]').getAttribute('href');
  assert.match(comparisonHref, /book=letters/u);
  assert.match(comparisonHref, /from=6&to=9/u);
  assert.ok(comparisonHref.includes('letters%2F1%2F6%2F1')
    && comparisonHref.includes('letters%2F1%2F8%2F2'), comparisonHref);

  const comparisonDownload = page.waitForEvent('download', {timeout: 45000});
  await page.locator('[data-export-selection]').click();
  const comparisonFile = await comparisonDownload;
  const comparisonStream = await comparisonFile.createReadStream();
  const comparisonParts = [];
  for await (const part of comparisonStream) comparisonParts.push(part);
  const comparisonText = Buffer.concat(comparisonParts).toString('utf8');
  assert.equal(comparisonFile.suggestedFilename(), 'selection-letters-v1-p06-09.txt');
  assert.match(comparisonText, /第\s*6\s*页\s*第1段/u);
  assert.match(comparisonText, /学员选取一段连续页后/u);
  assert.match(comparisonText, /第\s*8\s*页\s*第2段/u);
  assert.match(comparisonText, /勘误条说明原页顺序不变/u);
  assert.match(comparisonText, /第 7 页《原件留查》仅到馆演示席可查/u);
  assert.doesNotMatch(comparisonText, /部分通信原件只在到馆演示席提供/u);
  assert.doesNotMatch(comparisonText, /教学新楼走廊的读者投稿/u); // 旧页段引文不混入新导出

  const previewUrl = origin + comparisonHref.replace('/api/selection/export.txt', '/api/selection/preview');
  const preview = await page.request.get(previewUrl).then(response => {
    assert.equal(response.status(), 200);
    return response.json();
  });
  assert.deepEqual(preview.included.map(note => note.citation),
    ['letters/1/6/1', 'letters/1/8/2']);
  assert.deepEqual(preview.missing.map(page => page.page), [7]);
  results.comparison = {
    preview: normalizePreview(preview),
    text: normalizeArtifact(comparisonText),
  };

  // 已发出的下载固定点击时的选择：先在 10–12 页段登记第 11 页引文，真实点击导出并读取
  // 文件；随后改选 13–15、登记第 14 页新引文，再用点击时的原链接（含旧工作版次）重取，
  // 已下载文件与重取的快照都必须仍是点击时的 10–12 页段与第 11 页引文。
  monitor.stage('race-download');
  await page.locator('[data-range-from]').fill('10');
  await page.locator('[data-range-to]').fill('12');
  await clickAction(page, 'select_range', () => page.locator('[data-apply-range]').click());
  await markAndQuote(page, 'letters/1/11', 1, '跨馆交接记录双方签名。', 'letters/1/11/1');
  const raceHref = await page.locator('[data-export-selection]').getAttribute('href');
  assert.match(raceHref, /book=letters/u);
  assert.match(raceHref, /from=10&to=12/u);
  assert.match(raceHref, /revision=\d+/u);
  const raceDownloadPromise = page.waitForEvent('download', {timeout: 45000});
  await page.locator('[data-export-selection]').click();
  const raceFile = await raceDownloadPromise;
  const raceStream = await raceFile.createReadStream();
  const raceParts = [];
  for await (const part of raceStream) raceParts.push(part);
  const raceText = Buffer.concat(raceParts).toString('utf8');
  assert.equal(raceFile.suggestedFilename(), 'selection-letters-v1-p10-12.txt');
  assert.match(raceText, /选页段：第 10–12 页/u);
  assert.match(raceText, /跨馆借还的通信副本，在第十一页留有完整交接记录。/u);

  // 点击下载之后再改选页域并写新笔记。
  await page.locator('[data-range-from]').fill('13');
  await page.locator('[data-range-to]').fill('15');
  await clickAction(page, 'select_range', () => page.locator('[data-apply-range]').click());
  await markAndQuote(page, 'letters/1/14', 2, '核对表要求原页标记引文同页。', 'letters/1/14/2');

  // 用点击下载时的同一链接重取：服务端按链接里的旧 revision 出具当时快照。
  const pinnedReply = await page.request.get(origin + raceHref);
  assert.equal(pinnedReply.status(), 200);
  const pinnedText = await pinnedReply.text();
  results.races.downloadSnapshot = {
    filename: raceFile.suggestedFilename(),
    downloadKeepsOldRange: raceText.includes('选页段：第 10–12 页'),
    downloadKeepsOldQuote: raceText.includes('跨馆借还的通信副本，在第十一页留有完整交接记录。'),
    downloadExcludesLaterQuote: !raceText.includes('第十四页的核对表要求'),
    replayKeepsOldRange: pinnedText.includes('选页段：第 10–12 页'),
    replayKeepsOldQuote: pinnedText.includes('跨馆借还的通信副本，在第十一页留有完整交接记录。'),
    replayExcludesNewRange: !pinnedText.includes('选页段：第 13–15 页'),
    replayExcludesNewQuote: !pinnedText.includes('第十四页的核对表要求'),
  };
  assert.deepEqual(results.races.downloadSnapshot, {
    filename: 'selection-letters-v1-p10-12.txt',
    downloadKeepsOldRange: true,
    downloadKeepsOldQuote: true,
    downloadExcludesLaterQuote: true,
    replayKeepsOldRange: true,
    replayKeepsOldQuote: true,
    replayExcludesNewRange: true,
    replayExcludesNewQuote: true,
  });

  // 慢到的旧页/旧选区不能混进新页面：打开新页段 16–17 时把首页第 16 页原文延迟，
  // 请求在途即切到 v2 保存过的 3–6 页域；旧请求由代次令牌与 AbortController 隔离。
  monitor.stage('race-page');
  let delayed16Started = false;
  await page.route('**/api/leaf/letters/1/16', async route => {
    delayed16Started = true;
    await new Promise(resolve => setTimeout(resolve, 1500));
    await route.continue().catch(() => {});
  }, {times: 1});
  await page.locator('[data-range-from]').fill('16');
  await page.locator('[data-range-to]').fill('17');
  await clickAction(page, 'select_range', () => page.locator('[data-apply-range]').click());
  await page.waitForTimeout(500);
  assert.equal(delayed16Started, true, '第 16 页慢请求应已发出');

  await page.locator('[data-edition]').selectOption('2'); // v2 保存过 3–6 选区，会自动恢复
  await page.waitForFunction(() => document.querySelector('[data-page-card="letters/2/4"]') !== null,
    null, {timeout: 45000});
  await waitImage(page, 'letters/2/4');
  await page.locator(card('letters/2/4') + ' .paragraphs li').nth(0).waitFor({state: 'visible'});
  const v2p4 = await page.locator(card('letters/2/4') + ' .paragraphs li').nth(0).textContent();
  assert.equal(v2p4, '午后交流改到一楼服务台旁举行，值日记录由两人共同署名。');
  assert.equal(await page.locator('[data-page-card^="letters/1/"]').count(), 0);
  const workspaceText = await page.locator('#workspace').textContent();
  assert.ok(!workspaceText.includes('导出文件只包含当前页段内已经核对的选中引文。'));
  assert.ok(!workspaceText.includes('清单末尾列出未能收入的到馆专页及其原因。'));
  results.races.stalePageSwitch = {delayedPage: 'letters/1/16', v2PageFour: v2p4};

  await page.locator('[data-edition]').selectOption('1');
  await page.waitForFunction(() =>
    document.querySelector('[data-page-card="letters/1/16"]') !== null);
  await waitImage(page, 'letters/1/16');
  await page.locator(card('letters/1/16') + ' .paragraphs li').first().waitFor({state: 'visible'});
  const v1p16 = await page.locator(card('letters/1/16') + ' .paragraphs li').first().textContent();
  assert.equal(v1p16, '导出文件只包含当前页段内已经核对的选中引文。');
  results.races.stalePageSwitch.restoredV1PageSixteen = v1p16;
  assert.deepEqual(restrictedLeafRequests, []);

  const final = await monitor.capture();
  results.final = final;
  results.layout = {
    width: final.client.width,
    scrollWidth: final.client.scrollWidth,
    score: 0, // 由运行器用 layoutScore 计算
    shifts: final.client.shifts,
  };
  return results;
}
