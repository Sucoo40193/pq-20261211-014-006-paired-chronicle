import {request} from './api.js';
import {actions, box, button, element, form, heading, p} from './ui.js';

const reasonText = {
  removed: '卡片已被移出该展段排版',
  permission: '卡片当前展示方式缺少公开授权',
  missing_card: '找不到这张明信片',
  unknown_area: '展段已不存在',
};

function option(value, label) {
  return element('option', {value}, label);
}

/*
 * 工作台「同题对读配对」：候选卡只来自当前工作稿各展段已排的展位，
 * 所以无公开授权的私密来信、尚未排入当期展段的稿件在界面上就无法入组；
 * 服务端 arrangeGroups 会再次逐项校验。
 */
export async function compareDesk(host, options) {
  const {signal, send} = options;
  const draft = await request('draft', {signal});
  if (signal.aborted) return;
  const areas = draft.areas;
  const trays = await Promise.all(areas.map(section => request('draft/' + section.id, {signal})));
  if (signal.aborted) return;
  const trayById = new Map(trays.map(tray => [tray.id, tray]));

  const formError = p('', {class: 'error', 'data-pair-error': true});

  function sidePicker(key, label, defaultIndex) {
    const areaSelect = element('select', {name: key + 'Area', 'data-pair-area': key},
      ...areas.map(section => option(section.id, section.title + ' · ' + section.era)));
    const cardSelect = element('select', {name: key + 'Card', 'data-pair-card': key});
    function fillCards() {
      const tray = trayById.get(areaSelect.value);
      const picks = tray ? tray.picks : [];
      cardSelect.replaceChildren(...(picks.length
        ? picks.map(pick => {
            const item = tray.entries.find(entry => entry.id === pick.id);
            return option(pick.id, '《' + (item ? item.title : pick.id) + '》 · ' +
              (pick.mode === 'image' ? '图文' : '文字'));
          })
        : [option('', '该展段还没有选卡，请先去选片')]));
    }
    areaSelect.addEventListener('change', fillCards);
    areaSelect.selectedIndex = Math.min(defaultIndex, areas.length - 1);
    fillCards();
    return element('label', {}, label,
      element('div', {class: 'pair-pickers'}, areaSelect, cardSelect));
  }

  const theme = element('input', {name: 'theme', type: 'text', maxlength: 40, required: true,
    placeholder: '例如：同一处看台的两个年代'});
  const note = element('textarea', {name: 'note', maxlength: 400, required: true,
    placeholder: '撰写对照按语：两张卡并置后说明场地与记忆的对照。', rows: 4});
  const leftPicker = sidePicker('left', '第一张 · 一个展段的参展卡', 0);
  const rightPicker = sidePicker('right', '第二张 · 另一个展段的参展卡', 1);
  const submit = element('button', {type: 'submit', 'data-pair-create': true}, '建立对读组');

  const createForm = form(async values => {
    formError.textContent = '';
    const payload = {
      op: 'create',
      theme: String(values.get('theme') ?? '').trim(),
      note: String(values.get('note') ?? '').trim(),
      left: {area: values.get('leftArea'), id: values.get('leftCard')},
      right: {area: values.get('rightArea'), id: values.get('rightCard')},
    };
    if (!payload.left.id || !payload.right.id) {
      formError.textContent = '两个展段都要先排入至少一张明信片才能配对。';
      return;
    }
    if (payload.left.area === payload.right.area) {
      formError.textContent = '对读组必须来自两个不同展段，请更换其中一个展段。';
      return;
    }
    await send(payload);
    await refreshGroups();
  }, element('label', {}, '共同主题', theme),
    element('label', {}, '对照按语', note),
    leftPicker, rightPicker, formError, actions(submit));

  const groupHost = element('div', {'aria-live': 'polite'});
  host.replaceChildren(
    box(heading(3, '同题对读配对'),
      p('从两个不同展段各选一张当期参展明信片；配对后随下刊签发定格，旧刊保留原貌。', {class: 'note'}),
      createForm),
    heading(3, '当前工作稿的对读组'), groupHost);

  function renderGroup(group) {
    const sideList = element('ul', {class: 'pair-sides'}, ...group.sides.map(side =>
      element('li', {}, p(
        side.areaTitle + ' · 《' + side.title + '》 · ' +
          (side.mode === 'image' ? '图文出展' : side.mode === 'text' ? '纯文字出展' : '已不在展位'),
        {'data-pair-side': side.id}))));
    let statusLine;
    if (group.state === 'broken') {
      const detail = group.sides.filter(side => side.state === 'broken')
        .map(side => '《' + side.title + '》' + (reasonText[side.reason] ?? '状态异常'))
        .join('；');
      statusLine = p('失配对读组：' + detail + '。请重新排版或删除该组，否则无法签发。',
        {class: 'error', 'data-pair-broken': group.id});
    } else {
      statusLine = p('两张卡均在当期展段且展示授权有效。', {class: 'note'});
    }
    const removeButton = button('删除对读组', () => removeGroup(group.id),
      {'data-pair-remove': group.id, class: 'alt'});
    return element('li', {
      class: group.state === 'broken' ? 'pair-row broken' : 'pair-row',
      'data-pair-group': group.id,
    }, heading(4, group.theme), p(group.note, {class: 'note'}), sideList, statusLine,
      actions(removeButton));
  }

  async function refreshGroups() {
    try {
      const proof = await request('proof', {signal});
      if (signal.aborted) return;
      const groups = proof.groups ?? [];
      if (!groups.length) {
        groupHost.replaceChildren(p('还没有对读组；建立后会出现在待发稿核对中。', {class: 'note'}));
        return;
      }
      groupHost.replaceChildren(element('ol', {class: 'picks'}, ...groups.map(renderGroup)));
    } catch (error) {
      if (!signal.aborted) groupHost.replaceChildren(p(error.message, {class: 'error'}));
    }
  }

  async function removeGroup(id) {
    await send({op: 'remove', id});
    await refreshGroups();
  }

  await refreshGroups();
}
