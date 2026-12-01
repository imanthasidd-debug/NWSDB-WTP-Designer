// Command palette (Ctrl+K, also Ctrl+F): type to jump to any page, drawing set, sample or recent project, or to
// run a command (save, export, recalculate …). Keyboard: ↑ ↓ to choose, Enter to go, Esc to close.
import { h, icon } from './dom.js';

/** score of an item for the query words (null = no match); earlier and whole-word matches rank higher */
export function matchScore(item, words) {
  const label = item.label.toLowerCase();
  const all = `${label} ${(item.hint || '').toLowerCase()} ${(item.keys || '').toLowerCase()}`;
  let score = 0;
  for (const w of words) {
    const i = all.indexOf(w);
    if (i < 0) return null;
    const li = label.indexOf(w);
    score += li === 0 ? 0 : li > 0 ? (label[li - 1] === ' ' ? 1 : 2) : 4;
  }
  return score + (item.rank || 0);
}

/** open the palette over the page; items: [{ label, hint, group, icon, kbd, keys, action }] */
export function openPalette(items, { placeholder = 'Go to a page, drawing or command…' } = {}) {
  if (document.querySelector('.pal-bg')) return;
  const prevFocus = document.activeElement;
  const input = h('input', {
    type: 'text',
    class: 'pal-in',
    placeholder,
    'aria-label': 'Search pages and commands',
    autocomplete: 'off',
    spellcheck: false,
  });
  const list = h('div', { class: 'pal-list', role: 'listbox' });
  const bg = h(
    'div',
    { class: 'pal-bg', onmousedown: (e) => e.target === bg && close() },
    h(
      'div',
      { class: 'pal', role: 'dialog', 'aria-label': 'Command palette' },
      h('div', { class: 'pal-h' }, icon('search'), input, h('span', { class: 'kbd' }, 'Esc')),
      list,
      h('div', { class: 'pal-f small muted' }, '↑ ↓ choose · Enter go · Esc close · Ctrl+K opens this anywhere'),
    ),
  );
  let shown = [];
  let sel = 0;
  const render = () => {
    const words = input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    shown = words.length
      ? items
          .map((it) => ({ it, s: matchScore(it, words) }))
          .filter((x) => x.s !== null)
          .sort((a, b) => a.s - b.s)
          .slice(0, 40)
          .map((x) => x.it)
      : items.filter((it) => it.top).slice(0, 40);
    sel = Math.min(sel, Math.max(0, shown.length - 1));
    let grp = '';
    list.replaceChildren(
      ...(shown.length
        ? shown.flatMap((it, i) => {
            const out = [];
            if (!words.length && it.group !== grp) {
              grp = it.group;
              out.push(h('div', { class: 'pal-g' }, grp));
            }
            out.push(
              h(
                'div',
                {
                  class: 'pal-i' + (i === sel ? ' on' : ''),
                  role: 'option',
                  'aria-selected': i === sel ? 'true' : 'false',
                  onmousemove: () => {
                    if (sel !== i) {
                      sel = i;
                      render();
                    }
                  },
                  onclick: () => go(i),
                },
                icon(it.icon || 'arrowRight'),
                h('span', { class: 'pal-l' }, it.label),
                it.hint ? h('span', { class: 'pal-hint' }, it.hint) : null,
                it.kbd ? h('span', { class: 'kbd' }, it.kbd) : null,
              ),
            );
            return out;
          })
        : [h('div', { class: 'pal-empty small muted' }, 'Nothing found')]),
    );
    list.querySelector('.pal-i.on')?.scrollIntoView({ block: 'nearest' });
  };
  function close() {
    bg.remove();
    document.removeEventListener('keydown', onKey, true);
    prevFocus?.focus?.();
  }
  function go(i) {
    const it = shown[i];
    if (!it) return;
    close();
    it.action();
  }
  function onKey(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (shown.length) sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length;
      render();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      go(sel);
    }
  }
  input.addEventListener('input', () => {
    sel = 0;
    render();
  });
  document.addEventListener('keydown', onKey, true);
  document.body.append(bg);
  render();
  input.focus();
}
