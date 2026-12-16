import { setGroupKept } from './kept-groups.js';
import { GROUP_COLORS, NO_GROUP } from './settings.js';
import { saveProtection, saveSnapshot } from './undo.js';

async function getMovableTabs(tabIds) {
  const tabs = await Promise.all(tabIds.map(id => chrome.tabs.get(id).catch(() => null)));
  return tabs.filter(tab => tab && !tab.pinned);
}

// Mueve la pestaña justo antes de otra de la misma ventana
async function placeBefore(tabId, anchorId) {
  const [tab, anchor] = await Promise.all([chrome.tabs.get(tabId), chrome.tabs.get(anchorId)]);
  const index = tab.index < anchor.index ? anchor.index - 1 : anchor.index;
  if (index !== tab.index) await chrome.tabs.move(tabId, { index });
}

async function placeLastInGroup(tabId, groupId, windowId) {
  const tabs = await chrome.tabs.query({ windowId, groupId });
  const last = tabs[tabs.length - 1];
  if (last.id !== tabId) await chrome.tabs.move(tabId, { index: last.index });
}

/**
 * Mueve pestañas a un grupo, en el orden recibido.
 *   groupId: grupo de destino, o NO_GROUP para dejarlas sueltas
 *   beforeTabId: pestaña ante la que se colocan; sin ella van al final
 *   newGroupTitle: crea un grupo con ese nombre en lugar de usar groupId
 */
export async function moveTabs({ tabIds, windowId, groupId = NO_GROUP, beforeTabId = null, newGroupTitle = null }) {
  const tabs = await getMovableTabs(tabIds);
  if (tabs.length === 0) return { moved: 0 };
  const groups = await chrome.tabGroups.query({ windowId });
  const isNewGroup = newGroupTitle !== null;
  if (!isNewGroup && groupId !== NO_GROUP && !groups.some(group => group.id === groupId)) {
    throw new Error('El grupo de destino ya no existe');
  }

  const ids = tabs.map(tab => tab.id);
  const foreign = tabs.filter(tab => tab.windowId !== windowId);
  await saveSnapshot([windowId, ...foreign.map(tab => tab.windowId)], foreign.map(tab => tab.id));
  if (foreign.length > 0) await chrome.tabs.move(foreign.map(tab => tab.id), { windowId, index: -1 });

  if (isNewGroup) {
    const newId = await chrome.tabs.group({ tabIds: ids, createProperties: { windowId } });
    const color = GROUP_COLORS[groups.length % GROUP_COLORS.length];
    await chrome.tabGroups.update(newId, { title: newGroupTitle, color });
    return { moved: ids.length };
  }

  const anchor = beforeTabId === null || ids.includes(beforeTabId)
    ? null
    : await chrome.tabs.get(beforeTabId).catch(() => null);
  const hasAnchor = anchor !== null && anchor.windowId === windowId && anchor.groupId === groupId;

  if (groupId === NO_GROUP) {
    const grouped = (await getMovableTabs(ids)).filter(tab => tab.groupId !== NO_GROUP).map(tab => tab.id);
    if (grouped.length > 0) await chrome.tabs.ungroup(grouped);
    if (hasAnchor) for (const id of ids) await placeBefore(id, anchor.id);
    else await chrome.tabs.move(ids, { index: -1 });
  } else {
    await chrome.tabs.group({ groupId, tabIds: ids });
    for (const id of ids) {
      if (hasAnchor) await placeBefore(id, anchor.id);
      else await placeLastInGroup(id, groupId, windowId);
    }
  }
  return { moved: ids.length };
}

// Deja sueltas las pestañas, cada una al final de su ventana
export async function ungroupTabs({ tabIds }) {
  const tabs = (await getMovableTabs(tabIds)).filter(tab => tab.groupId !== NO_GROUP);
  if (tabs.length === 0) return { ungrouped: 0 };
  const windowIds = [...new Set(tabs.map(tab => tab.windowId))];
  await saveSnapshot(windowIds);
  await chrome.tabs.ungroup(tabs.map(tab => tab.id));
  for (const windowId of windowIds) {
    await chrome.tabs.move(tabs.filter(tab => tab.windowId === windowId).map(tab => tab.id), { index: -1 });
  }
  return { ungrouped: tabs.length };
}

// Protege un grupo frente a Organize, o deja de hacerlo. `title` le pone nombre a la vez.
export async function changeProtection({ groupId, kept, title }) {
  const group = await chrome.tabGroups.get(groupId);
  await saveProtection(group, !kept);
  if (title && title !== group.title) await chrome.tabGroups.update(groupId, { title });
  await setGroupKept({ groupId, kept });
}

export async function renameGroup({ groupId, title }) {
  const { windowId } = await chrome.tabGroups.get(groupId);
  await saveSnapshot(windowId);
  await chrome.tabGroups.update(groupId, { title });
}
