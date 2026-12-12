import assert from 'node:assert/strict';
import {once} from 'node:events';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {editions} from '../wall/editions.js';
import {showroom} from '../wall/http.js';
import {trace, stability} from './trace.js';

const browser = await chromium.launch({args: ['--no-sandbox', '--disable-dev-shm-usage']});
const buildName = process.env.WALL_COMPARE_BUILD === 'single' ? 'single' : 'split';

async function startServer(setup) {
  const issue = editions(':memory:');
  if (setup) setup(issue);
  const app = showroom(issue, resolve('dist', buildName));
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const origin = 'http://127.0.0.1:' + app.address().port;
  return {issue, app, origin,
    async close() {
      await new Promise((r, j) => app.close(e => e ? j(e) : r()));
      issue.close();
    }};
}

async function waitDetailImage(page, count = 1) {
  await page.waitForFunction(expected => Array.from(document.querySelectorAll('#desk img'))
    .filter(img => img.naturalWidth === 560 && img.complete).length >= expected, count);
  await page.locator('#desk img').last().evaluate(node => node.decode());
}

/* 观众端：目录零图样；一图一文组详情只产生 1 次 detail.png；393 宽无横向溢出、CLS 达标。 */
async function audienceCheck() {
  const mixed = {gid: null};
  const server = await startServer(ledger => {
    ledger.commit('layout', 'cmp-bench-loop-layout', {
      revision: 0, area: 'loop',
      picks: [{id: 'rounds', mode: 'image'}, {id: 'bench', mode: 'text'}],
    });
    const created = ledger.commit('compare', 'cmp-bench-mixed-create', {
      revision: 1, op: 'create', theme: '同一处跑道的傍晚',
      note: '比赛日的跑道变成傍晚散步的一圈，图文卡与文字卡隔展段对读。',
      left: {area: 'stands', id: 'north-gate'}, right: {area: 'loop', id: 'bench'},
    });
    mixed.gid = created.group;
    ledger.commit('publish', 'cmp-bench-publish', {revision: 2, name: '同题对读演示刊'});
  });
  const context = await browser.newContext({viewport: {width: 393, height: 852},
    isMobile: true, hasTouch: true, acceptDownloads: true});
  const page = await context.newPage();
  const faults = [];
  page.on('pageerror', error => faults.push(error.message));
  const meter = await trace(context, page, server.origin);
  try {
    await page.goto(server.origin, {waitUntil: 'load'});
    await page.locator('[data-compares="2"]').waitFor({state: 'visible'});

    meter.boundary('pair-list');
    await page.locator('[data-compares="2"]').click();
    await page.locator('[data-compare-group="' + mixed.gid + '"]').waitFor({state: 'visible'});
    await page.getByText('同一处跑道的傍晚').waitFor();
    const listRows = meter.rows().filter(row => row.phase === 'pair-list');
    assert.equal(listRows.some(row => row.category === 'detail'), false, '目录阶段不得请求 detail.png');
    assert.equal(listRows.some(row => row.category === 'tile'), false, '目录阶段不得请求缩图');
    assert.equal(listRows.some(row => row.path.endsWith('/compares') || row.path.includes('/compares/')), true);

    meter.boundary('pair-detail');
    await page.locator('[data-compare-open="' + mixed.gid + '"]').click();
    await page.locator('[data-compare-detail="' + mixed.gid + '"]').waitFor();
    await waitDetailImage(page, 1);
    const detailRows = meter.rows().filter(row => row.phase === 'pair-detail' && row.category === 'detail');
    assert.equal(detailRows.length, 1, '一图一文组最多 1 次 detail.png，实际 ' + detailRows.length);
    assert.match(detailRows[0].path, /^\/api\/art\/north-gate-[a-f0-9]{12}\/detail\.png$/u);
    assert.equal(await page.locator('[data-compare-side="bench"] img').count(), 0, '纯文字卡不得有图样');
    assert.equal(await page.locator('[data-compare-side="north-gate"] img').count(), 1);
    assert.equal(await page.locator('[data-compare-story="bench"]').count(), 1, '纯文字卡仍输出正文');

    let metrics = await meter.metrics();
    assert.equal(metrics.display.viewport, metrics.display.content, '393px 下 scrollWidth 必须等于 clientWidth');
    const layout = stability(metrics.display.layout);
    assert.ok(layout <= 0.10, '会话累计布局偏移 ' + layout + ' 超过 0.10');

    // 旧刊 v1 的双图文演示组必须保留原貌：打开产生两次 detail.png。
    meter.boundary('old-list');
    await page.locator('#past').click();
    await page.locator('[data-compare-volume="1"]').waitFor({state: 'visible'});
    await page.locator('[data-compare-volume="1"]').click();
    await page.locator('[data-compare-group="group-seed-cross-era"]').waitFor();
    meter.boundary('old-detail');
    await page.locator('[data-compare-open="group-seed-cross-era"]').click();
    await waitDetailImage(page, 2);
    const oldRows = meter.rows().filter(row => row.phase === 'old-detail' && row.category === 'detail');
    assert.equal(oldRows.length, 2, '旧刊双图文组应保留两张 detail.png，实际 ' + oldRows.length);
    metrics = await meter.metrics();
    assert.equal(metrics.display.viewport, metrics.display.content);
    assert.ok(stability(metrics.display.layout) <= 0.10);

    assert.deepEqual(faults, []);
    return {mixedDetail: detailRows[0].wire, oldDetails: oldRows.map(row => row.wire),
      layout, shifts: metrics.display.layout.length};
  } finally {
    await context.close();
    await server.close();
  }
}

/* 工作台：UI 配对 → 移出卡片 → 核对标出失配 → 发布按钮禁用且服务端拦截。 */
async function workbenchCheck() {
  const server = await startServer();
  const context = await browser.newContext({viewport: {width: 393, height: 852},
    isMobile: true, hasTouch: true});
  const page = await context.newPage();
  const faults = [];
  page.on('pageerror', error => faults.push(error.message));
  try {
    await page.goto(server.origin, {waitUntil: 'load'});
    await page.getByRole('button', {name: '策展工作台'}).click();
    await page.locator('[data-pair-view]').waitFor({state: 'visible'});
    await page.locator('[data-pair-view]').click();
    await page.locator('input[name=theme]').waitFor();

    // 先把 loop 的文字卡 bench 排进当期展段（默认右卡只有 rounds）。
    await page.locator('[data-tray="loop"]').click();
    await page.locator('[data-add="bench-text"]').waitFor();
    const layoutReply = page.waitForResponse(response => response.url().endsWith('/api/draft/layout'));
    await page.locator('[data-add="bench-text"]').click();
    await page.locator('[data-save-area="loop"]').click();
    assert.equal((await layoutReply).status(), 201);
    await page.waitForFunction(() => /办理完成/u.test(document.getElementById('announcement').textContent));

    await page.locator('[data-pair-view]').click();
    await page.locator('input[name=theme]').fill('跑道边的长椅');
    await page.locator('textarea[name=note]').fill('把傍晚的一圈和长椅上的等待并置，看场地如何融入日常。');
    await page.locator('[data-pair-area="right"]').selectOption('loop');
    await page.locator('[data-pair-card="right"]').selectOption('bench');
    const createReply = page.waitForResponse(response => response.url().endsWith('/api/draft/compare'));
    await page.locator('[data-pair-create]').click();
    const createResponse = await createReply;
    assert.equal(createResponse.status(), 201, await createResponse.text());
    const created = await createResponse.json();
    const gid = created.group;
    await page.locator('[data-pair-group="' + gid + '"]').waitFor();
    assert.equal(await page.locator('[data-pair-group="' + gid + '"]').getByText('跑道边的长椅').count(), 1);

    // 给 stands 再加一张文字卡，随后只把配对卡 north-gate 移出（展段仍非空）。
    await page.locator('[data-tray="stands"]').click();
    await page.locator('[data-add="chalk-text"]').waitFor();
    const chalkReply = page.waitForResponse(response => response.url().endsWith('/api/draft/layout'));
    await page.locator('[data-add="chalk-text"]').click();
    await page.locator('[data-save-area="stands"]').click();
    assert.equal((await chalkReply).status(), 201);
    await page.waitForFunction(() => /办理完成/u.test(document.getElementById('announcement').textContent));

    await page.locator('[data-remove="north-gate"]').click();
    const breakReply = page.waitForResponse(response => response.url().endsWith('/api/draft/layout'));
    await page.locator('[data-save-area="stands"]').click();
    assert.equal((await breakReply).status(), 201);
    await page.waitForFunction(() => /办理完成/u.test(document.getElementById('announcement').textContent));

    await page.locator('[data-preview]').click();
    const broken = page.locator('[data-broken-group="' + gid + '"]');
    await broken.waitFor({state: 'visible'});
    assert.match(await broken.textContent(), /移出/u);
    assert.equal(await page.locator('[data-publish]').isDisabled(), true, '失配组应禁用签发按钮');

    const probe = await page.evaluate(async origin => {
      const draft = await fetch(origin + '/api/draft').then(response => response.json());
      const response = await fetch(origin + '/api/draft/publish', {
        method: 'POST',
        headers: {'content-type': 'application/json', 'x-edit': 'cmp-ui-blocked-pub-01'},
        body: JSON.stringify({revision: draft.revision, name: '试图签发失配刊'}),
      });
      return {status: response.status, body: await response.json()};
    }, server.origin);
    assert.equal(probe.status, 409);
    assert.equal(probe.body.code, 'compare_group_broken');

    await page.locator('[data-pair-check]').first().click();
    await page.locator('[data-pair-broken="' + gid + '"]').waitFor({state: 'visible'});
    assert.deepEqual(faults, []);
    return {gid};
  } finally {
    await context.close();
    await server.close();
  }
}

try {
  const audience = await audienceCheck();
  const workbench = await workbenchCheck();
  console.log(JSON.stringify({ok: true, build: buildName, audience, workbench}, null, 2));
} finally {
  await browser.close();
}
