import {request} from './api.js';
import {actions, button, element, heading, p, photo} from './ui.js';

/*
 * 某一刊的「同题对读」目录：载荷只有共同主题、跨越展段与两卡题名摘要，
 * 因此目录阶段不会请求任何 detail.png（连缩图也不引用）。
 * 详情按该刊签发时定格的展示方式渲染：纯文字卡只出正文，不创建 <img>。
 */

function directoryRow(group, open) {
  const spans = group.spans.map(span => span.title + '（' + span.era + '）').join(' ／ ');
  const titles = element('ul', {class: 'compare-titles'},
    ...group.cards.map(card => element('li', {},
      p('《' + card.title + '》', {'data-compare-title': card.id}),
      p(card.nickname + ' · ' + card.areaTitle + ' · ' + (card.mode === 'image' ? '图文' : '文字'),
        {class: 'note'}))));
  return element('li', {class: 'frame compare-group', 'data-compare-group': group.id},
    heading(3, group.theme),
    p('跨越展段 · ' + spans, {class: 'note', 'data-compare-spans': group.id}),
    titles,
    actions(button('同屏对读', () => open(group.id), {'data-compare-open': group.id})));
}

function sideCard(version, side) {
  const body = [
    p(side.areaTitle + ' · ' + side.era + ' · ' + (side.mode === 'image' ? '图文展签' : '纯文字展签'),
      {class: 'compare-area note'}),
    heading(3, '《' + side.title + '》'),
    p(side.nickname, {class: 'note'}),
  ];
  if (side.artwork) {
    body.push(element('figure', {class: 'compare-figure'},
      photo(side.artwork, true),
      element('figcaption', {class: 'note'}, '合成图样 · 第 ' + version + ' 刊核定图文出展')));
  } else {
    body.push(p('本卡按第 ' + version + ' 刊核定为纯文字出展，此处不提供图样。',
      {class: 'compare-text-only note', 'data-compare-text-only': side.id}));
  }
  body.push(p(side.story, {class: 'compare-story', 'data-compare-story': side.id}));
  return element('article', {class: 'compare-card', 'data-compare-side': side.id}, ...body);
}

function detailView(data, close) {
  const pair = element('div', {class: 'compare-pair', 'data-compare-pair': true},
    ...data.sides.map(side => sideCard(data.version, side)));
  return element('article', {class: 'compare-detail', 'data-compare-detail': data.id},
    heading(3, data.theme),
    p('第 ' + data.version + ' 刊 · ' + data.name, {class: 'note'}),
    element('blockquote', {class: 'compare-note', 'data-compare-note': true}, data.note),
    pair,
    actions(button('收起对读', close, {class: 'alt', 'data-compare-close': true})));
}

export async function compareWall(host, version, signal) {
  const data = await request('volumes/' + version + '/compares', {signal});
  if (signal.aborted) return;
  const panel = element('div', {class: 'cover compare-panel', 'aria-live': 'polite'});
  const list = element('ol', {class: 'compare-list'},
    ...data.groups.map(group => directoryRow(group, open)));
  host.replaceChildren(
    heading(2, data.name + ' · 同题对读'),
    p('第 ' + version + ' 刊 · ' + data.groups.length + ' 组跨展段对照；目录仅列主题与题名。', {class: 'note'}),
    data.groups.length ? list : p('这一刊还没有同题对读组。'),
    panel);

  let local;
  async function open(id) {
    local?.abort();
    local = new AbortController();
    const scope = AbortSignal.any([signal, local.signal]);
    panel.replaceChildren(p('正在打开对读详情…'));
    try {
      const detail = await request('volumes/' + version + '/compares/' + id, {signal: scope});
      if (scope.aborted) return;
      panel.replaceChildren(detailView(detail, () => panel.replaceChildren()));
    } catch (error) {
      if (!scope.aborted) panel.replaceChildren(p(error.message, {class: 'error'}));
    }
  }
}
