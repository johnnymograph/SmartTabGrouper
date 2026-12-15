import { send } from './messages.js';
import { NO_GROUP } from './settings.js';
import { compareGroups, groupName, normalizeText } from './text-utils.js';

const MAX_RESULTS = 50;

// Buscador de pestañas abiertas en todas las ventanas, por título o URL
export function setupTabFinder(input, list, { onError, onChange }) {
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

  // Etiqueta con el grupo de la pestaña, que también sirve para cambiarla a otro
  function createGroupPicker(tab, groups) {
    const picker = document.createElement('select');
    picker.className = 'finder-group';
    picker.add(new Option('No group', NO_GROUP));
    for (const group of groups) {
      const name = groupName(group);
      picker.add(new Option(group.windowId === tab.windowId ? name : `${name} (other window)`, group.id));
    }
    picker.value = tab.groupId;
    const current = groups.find(group => group.id === tab.groupId);
    if (current) picker.dataset.color = current.color;
    picker.title = current ? `Group: ${groupName(current)}. Click to change it.` : 'Add to a group';
    picker.setAttribute('aria-label', picker.title);
    picker.addEventListener('change', guard(async () => {
      const groupId = Number(picker.value);
      const target = groups.find(group => group.id === groupId);
      await send('moveTabs', { tabIds: [tab.id], groupId, windowId: target?.windowId ?? tab.windowId });
      await render();
      await onChange();
    }));
    return picker;
  }

  function createRow(tab, groups) {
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

    row.append(open);
    if (!tab.pinned) row.append(createGroupPicker(tab, groups));
    row.append(mute);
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
    groups.sort(compareGroups);
    // Primero las que suenan
    results.sort((a, b) => Number(Boolean(b.audible)) - Number(Boolean(a.audible)));
    if (results.length > 0) {
      list.replaceChildren(...results.slice(0, MAX_RESULTS).map(tab => createRow(tab, groups)));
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
