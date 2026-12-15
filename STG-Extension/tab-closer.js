import { NO_GROUP } from './settings.js';
import { saveClosedTabs } from './undo.js';

const CLOSE_WAIT_MS = 1500;

// Cierra pestañas y las guarda para que Undo pueda volver a abrirlas.
// Devuelve cuántas se cerraron y cuántas siguen abiertas.
export async function closeTabs({ tabIds }) {
  const ids = new Set(tabIds);
  const tabs = (await chrome.tabs.query({})).filter(tab => ids.has(tab.id));
  if (tabs.length === 0) return { closed: 0, open: 0 };

  const groups = new Map((await chrome.tabGroups.query({})).map(group => [group.id, group]));
  await saveClosedTabs(tabs.map(({ id, windowId, index, url, pendingUrl, pinned, groupId }) => {
    const group = groupId === NO_GROUP ? null : groups.get(groupId);
    return {
      id, windowId, index, pinned, url: url || pendingUrl,
      group: group ? { id: group.id, title: group.title, color: group.color, collapsed: group.collapsed } : null
    };
  }));

  // Si una página pide confirmar la salida, su cierre no termina hasta que el usuario responde:
  // no se espera más, para no bloquear el resto de acciones
  await Promise.race([
    Promise.allSettled(tabs.map(tab => chrome.tabs.remove(tab.id))),
    new Promise(resolve => setTimeout(resolve, CLOSE_WAIT_MS))
  ]);
  const open = (await chrome.tabs.query({})).filter(tab => ids.has(tab.id)).length;
  return { closed: tabs.length - open, open };
}
