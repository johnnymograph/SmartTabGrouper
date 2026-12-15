import { NO_GROUP } from './settings.js';
import { normalizeText } from './text-utils.js';

// Abre pestañas copiadas de otro perfil y recrea sus grupos. Formato de `sets`: ver transfer.js
export async function openTabs({ windowId, sets }) {
  const groupIdByTitle = new Map();
  for (const group of await chrome.tabGroups.query({ windowId })) {
    const key = normalizeText(group.title);
    if (key && !groupIdByTitle.has(key)) groupIdByTitle.set(key, group.id);
  }

  let opened = 0;
  let failed = 0;
  for (const { group, tabs } of sets) {
    const tabIds = [];
    for (const { url } of tabs) {
      try {
        tabIds.push((await chrome.tabs.create({ windowId, url, active: false })).id);
      } catch (e) {
        failed++;
        console.error('Error al abrir una pestaña copiada:', e);
      }
    }
    opened += tabIds.length;
    if (!group || tabIds.length === 0) continue;

    // Si ya hay un grupo con ese nombre, se añaden a él
    const existing = groupIdByTitle.get(normalizeText(group.title)) ?? NO_GROUP;
    if (existing !== NO_GROUP) {
      await chrome.tabs.group({ groupId: existing, tabIds });
    } else {
      const groupId = await chrome.tabs.group({ tabIds, createProperties: { windowId } });
      await chrome.tabGroups.update(groupId, { title: group.title, color: group.color, collapsed: true });
    }
  }
  return { opened, failed };
}
