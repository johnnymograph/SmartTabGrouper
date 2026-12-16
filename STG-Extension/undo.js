import { setGroupKept } from './kept-groups.js';
import { NO_GROUP } from './settings.js';

// Historial de cambios, del más antiguo al más reciente. Cada uno guarda cómo estaban las
// ventanas ({ windowIds, windows, movedTabIds }), las pestañas cerradas ({ windowIds, closedTabs })
// o la protección de un grupo ({ windowIds, protection: { groupId, title, kept } }).
// Va en storage.session porque el service worker puede apagarse en cualquier momento.
const HISTORY_KEY = 'undoHistory';
const MAX_CHANGES = 20;

async function loadHistory() {
  return (await chrome.storage.session.get(HISTORY_KEY))[HISTORY_KEY] ?? [];
}
const saveHistory = history => chrome.storage.session.set({ [HISTORY_KEY]: history });

async function addChange(record) {
  await saveHistory([...await loadHistory(), record].slice(-MAX_CHANGES));
}

async function readWindow(windowId) {
  const tabs = await chrome.tabs.query({ windowId });
  const groups = await chrome.tabGroups.query({ windowId });
  return {
    windowId,
    tabs: tabs.filter(tab => !tab.pinned).map(({ id, groupId }) => ({ id, groupId })),
    groups: groups.map(({ id, title, color, collapsed }) => ({ id, title, color, collapsed }))
  };
}

// `movedTabIds`: pestañas que la acción cambia de ventana y que hay que devolver a la suya.
export async function saveSnapshot(windowIds, movedTabIds = []) {
  const ids = [...new Set([windowIds].flat())];
  await addChange({ windowIds: ids, windows: await Promise.all(ids.map(readWindow)), movedTabIds });
}

// Al deshacer un cierre solo se reabren las pestañas: lo demás queda como esté en ese momento
export async function saveClosedTabs(closedTabs) {
  await addChange({ windowIds: [...new Set(closedTabs.map(tab => tab.windowId))], closedTabs });
}

export async function saveProtection({ id, windowId, title }, kept) {
  await addChange({ windowIds: [windowId], protection: { groupId: id, title, kept } });
}

// Devuelve false si el grupo ya no existe
async function restoreProtection({ groupId, title, kept }) {
  const group = await chrome.tabGroups.get(groupId).catch(() => null);
  if (!group) return false;
  await setGroupKept({ groupId, kept });
  if (group.title !== title) await chrome.tabGroups.update(groupId, { title });
  return true;
}

// Al reabrir una pestaña o recrear un grupo cambia su id: se anota en newIds { tabs, groups }
async function reopenTabs(closedTabs, newIds) {
  const openIds = new Set((await chrome.tabs.query({})).map(tab => tab.id));
  const missing = closedTabs.filter(tab => !openIds.has(tab.id) && tab.url).sort((a, b) => a.index - b.index);
  const openWindows = new Set((await chrome.windows.getAll({ windowTypes: ['normal'] })).map(window => window.id));
  const sets = new Map(); // id del grupo anterior -> { group, windowId, tabIds }
  let reopened = 0;

  for (const { id: oldId, url, index, pinned, windowId: oldWindowId, group } of missing) {
    try {
      // Si su ventana ya no existe, se abren en la última usada
      const windowId = openWindows.has(oldWindowId)
        ? oldWindowId
        : (await chrome.windows.getLastFocused({ windowTypes: ['normal'] })).id;
      const { length } = await chrome.tabs.query({ windowId });
      const tab = await chrome.tabs.create({ windowId, url, pinned, active: false, index: Math.min(index, length) });
      reopened++;
      newIds.tabs.set(oldId, tab.id);
      if (!group) {
        // Al abrirse en medio de un grupo, Chrome la añade a él
        if ((await chrome.tabs.get(tab.id)).groupId !== NO_GROUP) await chrome.tabs.ungroup(tab.id);
        continue;
      }
      if (!sets.has(group.id)) sets.set(group.id, { group, windowId, tabIds: [] });
      sets.get(group.id).tabIds.push(tab.id);
    } catch (e) {
      console.error('Error al reabrir una pestaña:', e);
    }
  }

  for (const { group: { id, title, color, collapsed }, windowId, tabIds } of sets.values()) {
    const existing = await chrome.tabGroups.get(id).catch(() => null);
    if (existing?.windowId === windowId) {
      await chrome.tabs.group({ groupId: id, tabIds });
    } else {
      const groupId = await chrome.tabs.group({ tabIds, createProperties: { windowId } });
      newIds.groups.set(id, groupId);
      await chrome.tabGroups.update(groupId, { title, color, collapsed });
    }
  }
  return { reopened, failed: missing.length - reopened };
}

// Sin windowId, vale el último cambio de cualquier ventana
const affects = (record, windowId) => windowId === undefined || record.windowIds.includes(windowId);

export async function canUndo(windowId) {
  return (await loadHistory()).some(record => affects(record, windowId));
}

// Los cambios anteriores deben referirse a las pestañas y grupos con su id nuevo
function updateIds(record, { tabs, groups }) {
  const tabId = id => tabs.get(id) ?? id;
  const groupId = id => groups.get(id) ?? id;
  if (record.protection) {
    return { ...record, protection: { ...record.protection, groupId: groupId(record.protection.groupId) } };
  }
  if (record.closedTabs) {
    return {
      ...record,
      closedTabs: record.closedTabs.map(tab => ({
        ...tab, id: tabId(tab.id), group: tab.group && { ...tab.group, id: groupId(tab.group.id) }
      }))
    };
  }
  return {
    ...record,
    movedTabIds: record.movedTabIds.map(tabId),
    windows: record.windows.map(window => ({
      ...window,
      tabs: window.tabs.map(tab => ({ id: tabId(tab.id), groupId: groupId(tab.groupId) })),
      groups: window.groups.map(group => ({ ...group, id: groupId(group.id) }))
    }))
  };
}

// Coloca las pestañas del grupo en el orden indicado. El grupo debe estar al final de la ventana.
async function orderLastGroup(groupId, tabIds) {
  for (const tabId of tabIds) await chrome.tabs.move(tabId, { index: -1 });
  await chrome.tabs.group({ groupId, tabIds });
}

async function restoreWindow({ windowId, tabs, groups }, movedTabIds, newIds) {
  const readCurrent = async () => new Map(
    (await chrome.tabs.query({})).filter(tab => !tab.pinned).map(tab => [tab.id, tab])
  );
  let current = await readCurrent();
  // Las pestañas cerradas, fijadas o cambiadas de ventana a mano desde entonces no se tocan
  const saved = tabs.filter(({ id }) =>
    current.has(id) && (current.get(id).windowId === windowId || movedTabIds.includes(id)));

  const away = saved.filter(({ id }) => current.get(id).windowId !== windowId).map(({ id }) => id);
  if (away.length > 0) {
    await chrome.tabs.move(away, { windowId, index: -1 });
    current = await readCurrent();
  }

  const toUngroup = saved
    .filter(({ id, groupId }) => groupId === NO_GROUP && current.get(id).groupId !== NO_GROUP)
    .map(({ id }) => id);
  if (toUngroup.length > 0) await chrome.tabs.ungroup(toUngroup);

  // Bloques en el orden original: un grupo entero o una pestaña suelta
  const blocks = [];
  const blockByGroup = new Map();
  for (const tab of saved) {
    if (tab.groupId === NO_GROUP) {
      blocks.push({ tabIds: [tab.id] });
    } else if (blockByGroup.has(tab.groupId)) {
      blockByGroup.get(tab.groupId).tabIds.push(tab.id);
    } else {
      const block = { groupId: tab.groupId, tabIds: [tab.id] };
      blockByGroup.set(tab.groupId, block);
      blocks.push(block);
    }
  }

  // Mover cada bloque al final, en orden, deja la ventana como estaba
  for (const block of blocks) {
    if (block.groupId === undefined) {
      await chrome.tabs.move(block.tabIds, { index: -1 });
      continue;
    }
    const exists = (await chrome.tabGroups.query({ windowId })).some(group => group.id === block.groupId);
    const groupId = await chrome.tabs.group(
      exists
        ? { groupId: block.groupId, tabIds: block.tabIds }
        : { tabIds: block.tabIds, createProperties: { windowId } }
    );
    if (!exists) newIds.groups.set(block.groupId, groupId);
    await chrome.tabGroups.move(groupId, { index: -1 });
    const now = (await chrome.tabs.query({ windowId, groupId })).map(tab => tab.id);
    if (now.join() !== block.tabIds.join()) await orderLastGroup(groupId, block.tabIds);
    const original = groups.find(group => group.id === block.groupId);
    if (original) {
      const { title, color, collapsed } = original;
      await chrome.tabGroups.update(groupId, { title, color, collapsed });
    }
  }
}

export async function undoLastChange(windowId) {
  const history = await loadHistory();
  const position = history.findLastIndex(record => affects(record, windowId));
  if (position === -1) return { undone: false };
  const [record] = history.splice(position, 1);

  const newIds = { tabs: new Map(), groups: new Map() };
  let result = { undone: true };
  try {
    if (record.closedTabs) {
      const { reopened, failed } = await reopenTabs(record.closedTabs, newIds);
      result = { undone: reopened > 0, reopened, failed };
    } else if (record.protection) {
      result = { undone: await restoreProtection(record.protection) };
    } else {
      const openWindows = new Set((await chrome.windows.getAll()).map(window => window.id));
      for (const snapshot of record.windows) {
        if (openWindows.has(snapshot.windowId)) await restoreWindow(snapshot, record.movedTabIds, newIds);
      }
    }
  } finally {
    await saveHistory(history.map(item => updateIds(item, newIds)));
  }
  // Si el cierre no llegó a ocurrir, porque la página pidió confirmarlo, se deshace el cambio anterior
  return record.closedTabs && !result.undone && result.failed === 0 ? undoLastChange(windowId) : result;
}
