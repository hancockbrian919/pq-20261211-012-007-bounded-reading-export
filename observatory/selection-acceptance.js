import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {sessions} from '../local/sessions.js';
import {server} from '../local/server.js';
import {pack} from './pack.js';
import {instrument, layoutScore, stageTotals, waterfall} from './monitor.js';
import {selectionScenario} from './selection-scenario.js';

const viewport = {width: 390, height: 820};
const conditions = {
  cpu: 3,
  network: {latency: 65, downloadThroughput: 220_000, uploadThroughput: 95_000},
};

async function run(browser, variant, manifest) {
  const store = sessions(':memory:');
  const running = server(store, resolve('dist', variant));
  running.listen(0, '127.0.0.1');
  await once(running, 'listening');
  const origin = 'http://127.0.0.1:' + running.address().port;
  const context = await browser.newContext({viewport, isMobile: true, hasTouch: true, acceptDownloads: true});
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const monitor = await instrument(context, page, origin, conditions);
  try {
    const scenario = await selectionScenario(page, monitor, origin);
    assert.deepEqual(errors, [], '浏览器不应出现未捕获异常: ' + errors.join(' | '));
    const score = layoutScore(scenario.final.client.shifts);
    assert.equal(scenario.layout.width, viewport.width);
    assert.equal(scenario.layout.scrollWidth, viewport.width, '移动端不应出现横向溢出');
    assert.ok(score <= 0.1, '布局稳定分应 <= 0.1，实际 ' + score);
    scenario.layout.score = score;
    if (variant === 'split') {
      const chunk = manifest.split.find(entry => entry.modules.includes('viewer/selection.js'));
      assert.ok(chunk, '拆包应有独立选页入口 chunk');
      assert.ok(scenario.final.requests.some(row =>
        row.path === '/' + chunk.path && row.stage === 'entry' && row.type === 'javascript'),
        '选页功能入口应在点击后才加载');
      assert.ok(scenario.budget.facsimileCount <= 2, '滚动前影印不超过两张');
      assert.ok(scenario.budget.wireBytes <= 14000, '滚动前影印总量不超过 14000 字节');
    }
    return scenario;
  } finally {
    await context.close();
    await new Promise((resolveClose, reject) =>
      running.close(error => error ? reject(error) : resolveClose()));
    store.close();
  }
}

const manifest = await pack(resolve('dist'));
const browser = await chromium.launch({args: ['--no-sandbox', '--disable-dev-shm-usage']});
try {
  const split = await run(browser, 'split', manifest);
  const single = await run(browser, 'single', manifest);
  assert.deepEqual(split.comparison, single.comparison,
    '整包与拆包对实际选中引文及缺页说明必须一致');
  assert.deepEqual(split.races, single.races, '整包与拆包的下载/慢页隔离行为必须一致');

  const report = {
    browser: browser.version(), viewport, conditions,
    requirement: '>=20-page synthetic correspondence; <=2 facsimiles and <=14000 wire bytes before first scroll (split)',
    split: {
      budget: split.budget,
      layout: split.layout,
      races: split.races,
      comparison: split.comparison,
      stages: stageTotals(split.final.requests),
      observedRequests: split.final.requests.length,
      waterfall: waterfall(split.final.requests),
    },
    single: {
      budget: single.budget,
      layout: single.layout,
      races: single.races,
      comparison: single.comparison,
      stages: stageTotals(single.final.requests),
      observedRequests: single.final.requests.length,
      waterfall: waterfall(single.final.requests),
    },
  };
  if (process.env.TRAIL_REPORT_DIR) {
    const output = resolve(process.env.TRAIL_REPORT_DIR);
    await mkdir(output, {recursive: true});
    await writeFile(resolve(output, 'selection-comparison.json'), JSON.stringify(report, null, 2) + '\n');
  }
  console.log(JSON.stringify({
    browser: report.browser,
    splitBudget: split.budget,
    singleBudget: single.budget,
    splitLayout: split.layout.score,
    singleLayout: single.layout.score,
    splitRaces: split.races,
    comparisonCitations: split.comparison.preview.included.map(note => note.citation),
    missingPages: split.comparison.preview.missing.map(page => page.page),
    splitRequests: split.final.requests.length,
    singleRequests: single.final.requests.length,
    consistency: 'split === single',
  }, null, 2));
} finally {
  await browser.close();
}
