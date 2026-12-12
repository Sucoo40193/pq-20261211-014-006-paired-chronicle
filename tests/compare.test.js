import assert from 'node:assert/strict';
import {test} from 'node:test';
import {join} from 'node:path';
import {proof} from '../curation/preview.js';
import {editions} from '../wall/editions.js';
import {api, desk, directory, clock} from './helpers.js';

const mixedInput = () => ({
  theme: '同一处跑道的傍晚',
  note: '比赛日的看台声远去后，同一条跑道成了傍晚散步的去处。',
  left: {area: 'stands', id: 'north-gate'},
  right: {area: 'loop', id: 'bench'},
});

test('初刊随刊定格跨展段对读组，目录只给主题、展段与题名摘要', async t => {
  const {getJson} = await api(t);
  const directory = await getJson('/api/volumes/1/compares');
  assert.equal(directory.status, 200);
  assert.equal(directory.cache, 'no-store');
  assert.equal(directory.data.version, 1);
  assert.equal(directory.data.groups.length, 1);
  const group = directory.data.groups[0];
  assert.equal(group.id, 'group-seed-cross-era');
  assert.equal(group.theme, '同一处场地的两个年代');
  assert.deepEqual(group.spans.map(span => span.id), ['stands', 'loop']);
  assert.deepEqual(group.spans.map(span => span.title), ['看台来信', '绕场小路']);
  assert.deepEqual(group.cards.map(card => card.id), ['north-gate', 'rounds']);
  for (const card of group.cards) {
    assert.equal(Object.hasOwn(card, 'story'), false);
    assert.equal(Object.hasOwn(card, 'artwork'), false);
    assert.equal(Object.hasOwn(card, 'tile'), false);
  }
  assert.equal(Object.hasOwn(group, 'note'), false);
  assert.equal((await getJson('/api/compares/1')).data.groups[0].id, group.id);

  const detail = await getJson('/api/volumes/1/compares/' + group.id);
  assert.equal(detail.status, 200);
  assert.match(detail.data.note, /看台/);
  assert.deepEqual(detail.data.sides.map(side => [side.id, side.mode, Boolean(side.artwork)]),
    [['north-gate', 'image', true], ['rounds', 'image', true]]);
  assert.match(detail.data.sides[0].artwork, /^\/api\/art\/north-gate-[a-f0-9]{12}\/detail\.png$/u);
  assert.equal((await getJson('/api/volumes/1/compares/missing-group')).status, 404);
  assert.equal((await getJson('/api/volumes/9/compares')).status, 404);
});

test('配对只接受两个不同展段里已排位且有授权的卡，失败不留稿、编号可重放', t => {
  const ledger = desk(t);
  assert.deepEqual(ledger.draft().groups, []);
  ledger.commit('layout', 'cmp-loop-layout-0001', {
    revision: 0, area: 'loop',
    picks: [{id: 'rounds', mode: 'image'}, {id: 'bench', mode: 'text'}],
  });
  const input = {revision: 1, op: 'create', ...mixedInput()};
  const created = ledger.commit('compare', 'cmp-mixed-create-001', input);
  assert.equal(created.revision, 2);
  assert.equal(created.replay, false);
  assert.match(created.group, /^group-[a-f0-9]{32}$/u);
  const gid = created.group;
  assert.deepEqual(ledger.draft().groups[0].sides,
    [{area: 'stands', id: 'north-gate'}, {area: 'loop', id: 'bench'}]);

  const replay = ledger.commit('compare', 'cmp-mixed-create-001', input);
  assert.deepEqual(replay, {...created, replay: true});

  const before = ledger.draft();
  const failures = [
    ['cmp-same-section-001', {revision: 2, theme: '同段', note: '按语',
      left: {area: 'loop', id: 'rounds'}, right: {area: 'loop', id: 'bench'}},
      'same_section', 422],
    ['cmp-unstaged-chalk-1', {revision: 2, theme: '未排入', note: '按语',
      left: {area: 'stands', id: 'chalk'}, right: {area: 'loop', id: 'rounds'}},
      'group_card_unstaged', 409],
    ['cmp-private-ties-001', {revision: 2, theme: '私密来信', note: '按语',
      left: {area: 'stands', id: 'ties'}, right: {area: 'loop', id: 'rounds'}},
      'group_card_unstaged', 409],
    ['cmp-area-id-mismatch', {revision: 2, theme: '坐标错', note: '按语',
      left: {area: 'loop', id: 'north-gate'}, right: {area: 'stands', id: 'dusk'}},
      'wrong_area', 422],
    ['cmp-empty-theme-0001', {revision: 2, theme: '   ', note: '按语',
      left: {area: 'stands', id: 'north-gate'}, right: {area: 'loop', id: 'rounds'}},
      'bad_input', 422],
    ['cmp-empty-note-00001', {revision: 2, theme: '有主题', note: '',
      left: {area: 'stands', id: 'north-gate'}, right: {area: 'loop', id: 'rounds'}},
      'bad_input', 422],
    ['cmp-stale-revision-01', {revision: 1, ...mixedInput()}, 'stale_draft', 409],
  ];
  for (const [key, body, code, status] of failures) {
    assert.throws(() => ledger.commit('compare', key, body),
      error => error.code === code && error.status === status, key + ' 应被拒绝');
  }
  assert.deepEqual(ledger.draft(), before);

  const aliased = ledger.commit('pair', 'cmp-pair-alias-0001', {revision: 2, op: 'create',
    theme: '灯下与北门', note: '跨段再配一组',
    left: {area: 'lights', id: 'dusk'}, right: {area: 'stands', id: 'north-gate'}});
  assert.equal(aliased.revision, 3);
  assert.equal(ledger.draft().groups.length, 2);

  const removed = ledger.commit('compare', 'cmp-remove-alias-001',
    {revision: 3, op: 'remove', id: aliased.group});
  assert.equal(removed.revision, 4);
  assert.deepEqual(ledger.draft().groups.map(group => group.id), [gid]);
  assert.throws(() => ledger.commit('compare', 'cmp-remove-missing-1',
    {revision: 4, op: 'remove', id: 'group-does-not-exist'}),
    error => error.code === 'missing_group' && error.status === 404);
});

test('失配对读组在待发稿核对中标出并拦截签发，修复改式后新刊按新方式定格、旧刊不变', t => {
  const ledger = desk(t);
  ledger.commit('layout', 'br-loop-layout-0001', {
    revision: 0, area: 'loop',
    picks: [{id: 'rounds', mode: 'image'}, {id: 'bench', mode: 'text'}],
  });
  const created = ledger.commit('compare', 'br-mixed-create-001', {revision: 1, op: 'create',
    theme: '看台与长椅', note: '隔代并置的对照按语',
    left: {area: 'stands', id: 'north-gate'}, right: {area: 'loop', id: 'bench'}});
  const gid = created.group;
  ledger.commit('publish', 'br-publish-v2-0001', {revision: 2, name: '对读二刊'});

  const second = ledger.volume(2);
  assert.deepEqual(second.groups.map(group => group.id), [gid]);
  assert.deepEqual(ledger.compare(2, gid).sides.map(side => [side.id, side.mode]),
    [['north-gate', 'image'], ['bench', 'text']]);
  assert.match(ledger.compare(2, gid).sides[0].artwork, /north-gate-[a-f0-9]{12}\/detail\.png$/u);
  assert.equal(ledger.compare(2, gid).sides[1].artwork, null);

  const txt2 = proof(second);
  const tail2 = txt2.slice(txt2.indexOf('同题对读'));
  assert.match(tail2, /1\. 共同主题：看台与长椅/u);
  assert.match(tail2, /对照按语：隔代并置的对照按语/u);
  assert.equal((tail2.match(/展签形式 · 图文/g) ?? []).length, 1);
  assert.equal((tail2.match(/展签形式 · 文字/g) ?? []).length, 1);
  assert.match(txt2, /《长椅边的聊伴》 · 阿渚\n他们总坐在第三条长椅旁[^\n]*\n展签形式 · 文字/u);

  // 后续单段排版把配对卡 north-gate 移出 stands
  ledger.commit('layout', 'br-break-stands-001', {
    revision: 2, area: 'stands', picks: [{id: 'chalk', mode: 'text'}],
  });
  const check = ledger.proof();
  assert.equal(check.ready, false);
  const broken = check.groups.find(group => group.id === gid);
  assert.equal(broken.state, 'broken');
  assert.equal(broken.sides[0].state, 'broken');
  assert.equal(broken.sides[0].reason, 'removed');
  assert.equal(broken.sides[1].state, 'ready');
  assert.throws(() => ledger.commit('publish', 'br-blocked-v3-0001',
    {revision: 3, name: '失配刊'}),
    error => error.code === 'compare_group_broken' && error.status === 409 &&
      error.details.groupId === gid);
  assert.deepEqual(ledger.bibliography().map(volume => volume.version), [2, 1]);
  const sectionProof = ledger.proof('stands');
  assert.ok(sectionProof.dropped.some(row => row.id === 'north-gate'));

  // 排回该卡，但新刊核定为纯文字出展
  ledger.commit('layout', 'br-restore-text-01', {
    revision: 3, area: 'stands',
    picks: [{id: 'north-gate', mode: 'text'}, {id: 'chalk', mode: 'text'}],
  });
  assert.equal(ledger.proof().ready, true);
  ledger.commit('publish', 'br-publish-v3-0001', {revision: 4, name: '文字改版三刊'});

  const third = ledger.volume(3);
  const detail3 = ledger.compare(3, gid);
  assert.deepEqual(detail3.sides.map(side => [side.id, side.mode, side.artwork]),
    [['north-gate', 'text', null], ['bench', 'text', null]]);
  const tail3 = proof(third).slice(proof(third).indexOf('同题对读'));
  assert.equal((tail3.match(/展签形式 · 图文/g) ?? []).length, 0);
  assert.equal((tail3.match(/展签形式 · 文字/g) ?? []).length, 2);
  assert.doesNotMatch(proof(third), /detail\.png/u);

  // 旧刊 v2 的双（图/文）定格与 v1 的双图文演示组保持原貌
  const oldDetail = ledger.compare(2, gid);
  assert.match(oldDetail.sides[0].artwork, /detail\.png$/u);
  assert.equal(oldDetail.sides[1].artwork, null);
  assert.equal(proof(ledger.volume(2)), txt2);
  const seedDetail = ledger.compare(1, 'group-seed-cross-era');
  assert.deepEqual(seedDetail.sides.map(side => [side.id, side.mode, Boolean(side.artwork)]),
    [['north-gate', 'image', true], ['rounds', 'image', true]]);
});

test('HTTP 办理入口与观众接口按刊把关，混合组详情只暴露一个图样地址', async t => {
  const {post, get, getJson, origin} = await api(t);
  const layout = await post('layout', {revision: 0, area: 'loop',
    picks: [{id: 'rounds', mode: 'image'}, {id: 'bench', mode: 'text'}]}, 'http-cmp-layout-001');
  assert.equal(layout.status, 201);
  const created = await post('compare', {revision: 1, op: 'create', ...mixedInput()},
    'http-cmp-create-0001');
  assert.equal(created.status, 201);
  const gid = created.content.group;
  const published = await post('publish', {revision: 2, name: 'HTTP 对读刊'}, 'http-cmp-pub-0001');
  assert.equal(published.status, 201);
  const version = published.content.volume.version;
  assert.equal(version, 2);

  const directory = await getJson('/api/volumes/' + version + '/compares');
  assert.equal(directory.status, 200);
  assert.equal(directory.data.groups.length, 1);
  const detail = await getJson('/api/volumes/' + version + '/compares/' + gid);
  assert.equal(detail.status, 200);
  const imageSides = detail.data.sides.filter(side => side.artwork);
  assert.equal(imageSides.length, 1);
  assert.match(imageSides[0].artwork, /north-gate/);
  const image = await get(imageSides[0].artwork);
  assert.equal(image.status, 200);
  assert.equal(Buffer.from(await image.arrayBuffer()).readUInt32BE(16), 560);

  const bad = await post('compare', {revision: 2, theme: '同段', note: 'x',
    left: {area: 'loop', id: 'rounds'}, right: {area: 'loop', id: 'bench'}},
    'http-cmp-bad-same-001');
  assert.equal(bad.status, 422);
  assert.equal(bad.content.code, 'same_section');
  const unknown = await fetch(origin + '/api/draft/bogus', {method: 'POST',
    headers: {'content-type': 'application/json', 'x-edit': 'http-cmp-bogus-key-1'},
    body: JSON.stringify({})});
  assert.equal(unknown.status, 404);
});

test('对读组工作稿与签发定格都保存在账本里，重开进程后仍然成立', async t => {
  const file = join(await directory(t), 'compare.sqlite');
  let ledger = editions(file, clock());
  let gid;
  try {
    ledger.commit('layout', 'persist-loop-layout-01', {revision: 0, area: 'loop',
      picks: [{id: 'rounds', mode: 'image'}, {id: 'bench', mode: 'text'}]});
    const created = ledger.commit('compare', 'persist-group-create-001', {revision: 1, op: 'create',
      theme: '重启后仍在的对读组', note: '账本持久化对照按语',
      left: {area: 'stands', id: 'north-gate'}, right: {area: 'loop', id: 'bench'}});
    gid = created.group;
    ledger.commit('publish', 'persist-publish-0001', {revision: 2, name: '持久化对读刊'});
  } finally {
    ledger.close();
  }
  const restored = editions(file, clock());
  t.after(() => restored.close());
  assert.equal(restored.draft().revision, 2);
  assert.equal(restored.draft().groups[0].id, gid);
  assert.equal(restored.bibliography().map(volume => volume.version)[0], 2);
  const detail = restored.compare(2, gid);
  assert.equal(detail.theme, '重启后仍在的对读组');
  assert.deepEqual(detail.sides.map(side => [side.id, side.mode]),
    [['north-gate', 'image'], ['bench', 'text']]);
  assert.match(proof(restored.volume(2)), /重启后仍在的对读组/u);
});
