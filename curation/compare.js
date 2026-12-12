import {randomUUID} from 'node:crypto';
import {area, publishedCard} from '../archives/collection.js';
import {canDisplay, known, requireRule, text, RuleError} from './rules.js';

/*
 * 同题对读组：策展员在工作稿里从两个不同展段各选一张「已排入当前排版」的
 * 明信片配对，并撰写共同主题与对照按语。组内只保存卡片坐标（展段 + 卡片 id），
 * 展示方式始终以当前展位的 mode 为准；签发时由 freezeGroups 随刊定格为快照，
 * 旧刊保留签发当时的图文/文字原貌。
 */

export function groupsOf(state) {
  return state && Array.isArray(state.groups) ? state.groups : [];
}

function readSide(value, state, posts) {
  requireRule(value && typeof value === 'object' && !Array.isArray(value),
    'bad_group', '请为对读组选择两张明信片', 422);
  const sectionId = value.area;
  const id = value.id;
  const spec = known(sectionId);
  requireRule(typeof id === 'string' && /^[\w-]{1,80}$/u.test(id),
    'bad_group', '对读卡片编号无效', 422);
  const post = posts.get(id);
  requireRule(post && post.area === sectionId, 'wrong_area', '明信片不属于这个展段', 422);
  const pick = (state.slots?.[sectionId] ?? []).find(entry => entry?.id === id);
  requireRule(pick, 'group_card_unstaged',
    '《' + post.title + '》还没有排入' + spec.title + '，未入当期展段的稿件不能对读入组', 409,
    {area: sectionId, id});
  requireRule(canDisplay(post, pick.mode), 'permission',
    '《' + post.title + '》没有按当前展示方式公开的授权', 409, {id, mode: pick.mode});
  return {area: sectionId, id};
}

export function createGroup(state, posts, input) {
  const theme = text(input?.theme, '共同主题', 40);
  const note = text(input?.note, '对照按语', 400);
  const left = readSide(input?.left, state, posts);
  const right = readSide(input?.right, state, posts);
  requireRule(left.area !== right.area, 'same_section',
    '同题对读必须跨越两个不同展段，请另选一个展段的明信片', 422);
  requireRule(left.id !== right.id, 'duplicated_group_card', '对读组需要两张不同的明信片', 422);
  const group = {
    id: 'group-' + randomUUID().replaceAll('-', ''),
    theme,
    note,
    sides: [left, right],
  };
  return {...state, revision: state.revision + 1, groups: [...groupsOf(state), group]};
}

export function removeGroup(state, input) {
  const id = typeof input?.id === 'string' ? input.id : '';
  requireRule(/^[\w-]{4,80}$/u.test(id), 'bad_group', '缺少要删除的对读组编号', 422);
  const groups = groupsOf(state);
  requireRule(groups.some(group => group.id === id), 'missing_group', '没有这个同题对读组', 404, {id});
  return {...state, revision: state.revision + 1, groups: groups.filter(group => group.id !== id)};
}

export function arrangeGroups(state, posts, input) {
  requireRule(input && typeof input === 'object' && !Array.isArray(input),
    'bad_group', '对读组办理内容有误', 422);
  if (input.op === 'remove') return removeGroup(state, input);
  return createGroup(state, posts, input);
}

function freezeSide(group, side, state, posts) {
  const spec = area(side.area);
  const pick = (state.slots?.[side.area] ?? []).find(entry => entry?.id === side.id);
  const post = posts.get(side.id);
  if (!spec || !pick || !post || post.area !== side.area) {
    throw new RuleError('compare_group_broken',
      '对读组「' + group.theme + '」里有卡片已移出展段，待发稿核对已标出失配对读组', 409,
      {groupId: group.id, area: side.area, id: side.id});
  }
  if (!canDisplay(post, pick.mode)) {
    throw new RuleError('compare_permission',
      '对读组「' + group.theme + '」的展示授权未确认，不能签发', 409,
      {groupId: group.id, id: side.id});
  }
  const card = publishedCard(post, pick.mode);
  return {area: spec.id, areaTitle: spec.title, era: spec.era, ...card};
}

/* 签发时把工作稿里的对读组定格进展刊记录：模式与图样引用都按本刊核定结果快照。 */
export function freezeGroups(state, posts) {
  return groupsOf(state).map(group => ({
    id: group.id,
    theme: group.theme,
    note: group.note,
    sides: group.sides.map(side => freezeSide(group, side, state, posts)),
  }));
}

/* 待发稿核对用的失配视图：不抛错，逐组标出 ready / broken 与原因。 */
export function groupViews(state, posts) {
  return groupsOf(state).map(group => {
    const sides = group.sides.map(side => {
      const spec = area(side.area);
      const pick = (state.slots?.[side.area] ?? []).find(entry => entry?.id === side.id) ?? null;
      const post = posts.get(side.id) ?? null;
      let reason = null;
      if (!spec) reason = 'unknown_area';
      else if (!pick) reason = 'removed';
      else if (!post || post.area !== side.area) reason = 'missing_card';
      else if (!canDisplay(post, pick.mode)) reason = 'permission';
      return {
        area: side.area,
        areaTitle: spec ? spec.title : side.area,
        era: spec ? spec.era : '',
        id: side.id,
        title: post ? post.title : side.id,
        nickname: post ? post.nickname : '',
        mode: pick ? pick.mode : null,
        state: reason ? 'broken' : 'ready',
        reason,
      };
    });
    return {
      id: group.id,
      theme: group.theme,
      note: group.note,
      state: sides.every(side => side.state === 'ready') ? 'ready' : 'broken',
      sides,
    };
  });
}

/* 观众端「同题对读」目录：只给共同主题、跨越展段和两卡题名摘要，不带正文与图样。 */
export function compareDirectory(record) {
  return {
    version: record.version,
    name: record.name,
    groups: (record.groups ?? []).map(group => ({
      id: group.id,
      theme: group.theme,
      spans: group.sides.map(side => ({id: side.area, title: side.areaTitle, era: side.era})),
      cards: group.sides.map(side => ({
        id: side.id,
        title: side.title,
        nickname: side.nickname,
        mode: side.mode,
        area: side.area,
        areaTitle: side.areaTitle,
        era: side.era,
      })),
    })),
  };
}

/* 观众端对读详情：按本刊定格的展示方式输出；纯文字卡的 artwork 恒为 null。 */
export function compareDetail(record, id) {
  requireRule(typeof id === 'string' && /^[\w-]{4,80}$/u.test(id),
    'bad_group', '对读组编号无效', 422);
  const group = (record.groups ?? []).find(item => item.id === id);
  requireRule(group, 'compare_not_found', '这一刊没有这个同题对读组', 404);
  return {
    version: record.version,
    name: record.name,
    id: group.id,
    theme: group.theme,
    note: group.note,
    sides: group.sides.map(side => ({
      ...side,
      artwork: side.mode === 'image' && side.artwork
        ? '/api/art/' + side.artwork + '/detail.png'
        : null,
    })),
  };
}

/* 基线演示配对：初刊两个已排位的图文卡，分属「早年比赛日」与「日常运动年代」。 */
export const seedCompareGroups = [
  {
    id: 'group-seed-cross-era',
    theme: '同一处场地的两个年代',
    note: '比赛日里，北门的报分声把人引向看台；许多年后，同一条跑道旁的人把最后一圈留到傍晚，踩着影子慢慢走。两张明信片分属两个展段，并置可读场地怎样从竞技看台变成市民散步的去处。',
    sides: [
      {area: 'stands', id: 'north-gate'},
      {area: 'loop', id: 'rounds'},
    ],
  },
];
