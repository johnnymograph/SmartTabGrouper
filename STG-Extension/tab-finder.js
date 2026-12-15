import { normalizeText } from './text-utils.js';

const MAX_RESULTS = 50;

// Buscador de pestañas abiertas en todas las ventanas, por título o URL
export function setupTabFinder(input, list, onError) {
  let latestSearch = 0;

  async function goTo(tab) {
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
    window.close();
  }

  const guard = action => () => Promise.resolve(action()).catch(error => {
    onError(error);
    render();
  });

  function createRow(tab, group) {
    const row = document.createElement('li');

    const open = document.createElement('button');
    open.className = 'finder-open';
    open.title = tab.url || '';
    const icon = document.createElement('img');
    icon.alt = '';
    icon.addEventListener('error', () => { icon.style.visibility = 'hidden'; });
    if (tab.favIconUrl) icon.src = tab.favIconUrl;
    else icon.style.visibility = 'hidden';
    const title = document.createElement('span');
    title.textContent = tab.title || tab.url;
    open.append(icon, title);
    if (group) {
      const label = document.createElement('span');
      label.className = 'finder-group';
      label.dataset.color = group.color;
      label.textContent = group.title || 'Unnamed group';
      label.title = `Group: ${label.textContent}`;
      open.append(label);
    }
    open.addEventListener('click', guard(() => goTo(tab)));

    const muted = Boolean(tab.mutedInfo?.muted);
    const mute = document.createElement('button');
    mute.className = 'finder-mute';
    mute.textContent = muted ? '🔇' : tab.audible ? '🔊' : '🔈';
    mute.title = muted ? 'Unmute tab' : 'Mute tab';
    mute.setAttribute('aria-label', mute.title);
    mute.addEventListener('click', guard(async () => {
      await chrome.tabs.update(tab.id, { muted: !muted });
      await render();
    }));

    row.append(open, mute);
    return row;
  }

  async function render() {
    const search = ++latestSearch;
    const terms = normalizeText(input.value).split(/\s+/).filter(Boolean);
    list.hidden = terms.length === 0;
    if (terms.length === 0) {
      list.replaceChildren();
      return;
    }
    const [tabs, groups] = await Promise.all([chrome.tabs.query({}), chrome.tabGroups.query({})]);
    if (search !== latestSearch) return; // Ya hay una búsqueda más reciente

    const results = tabs.filter(tab => {
      const text = normalizeText(`${tab.title || ''} ${tab.url || ''}`);
      return terms.every(term => text.includes(term));
    });
    const groupById = new Map(groups.map(group => [group.id, group]));
    // Primero las que suenan
    results.sort((a, b) => Number(Boolean(b.audible)) - Number(Boolean(a.audible)));
    if (results.length > 0) {
      list.replaceChildren(...results.slice(0, MAX_RESULTS).map(tab => createRow(tab, groupById.get(tab.groupId))));
    } else {
      const empty = document.createElement('li');
      empty.className = 'finder-empty';
      empty.textContent = 'No tabs found.';
      list.replaceChildren(empty);
    }
  }

  input.addEventListener('input', guard(render));
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter') list.querySelector('.finder-open')?.click();
  });
}
