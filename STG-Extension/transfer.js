// Datos del traspaso entre perfiles. Los perfiles no se ven entre sí: viajan por el portapapeles.
import { GROUP_COLORS } from './settings.js';

const FORMAT = 'smart-tab-grouper/tabs';
const VERSION = 1;
const MAX_TABS = 1000;

export const isCopyable = tab => /^https?:/.test(tab.url || '');

// sets: [{ group: { title, color } | null, tabs: [{ title, url }] }]
export function serializeTabs(tabs, groups) {
  const sets = new Map();
  for (const tab of tabs) {
    if (!sets.has(tab.groupId)) {
      const group = groups.find(item => item.id === tab.groupId);
      sets.set(tab.groupId, { group: group ? { title: group.title || '', color: group.color } : null, tabs: [] });
    }
    sets.get(tab.groupId).tabs.push({ title: tab.title || '', url: tab.url });
  }
  return JSON.stringify({ format: FORMAT, version: VERSION, sets: [...sets.values()] });
}

// Devuelve los grupos copiados, o null si el texto no es una copia válida.
// El portapapeles puede contener cualquier cosa: solo se aceptan páginas web.
export function parseTabs(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    return null;
  }
  if (data?.format !== FORMAT || data.version !== VERSION || !Array.isArray(data.sets)) return null;

  let remaining = MAX_TABS;
  const sets = [];
  for (const set of data.sets) {
    if (!Array.isArray(set?.tabs)) continue;
    const tabs = set.tabs
      .filter(tab => typeof tab?.url === 'string' && isCopyable(tab) && URL.canParse(tab.url))
      .slice(0, remaining)
      .map(tab => ({ title: String(tab.title || tab.url), url: tab.url }));
    if (tabs.length === 0) continue;
    remaining -= tabs.length;
    const group = set.group && {
      title: String(set.group.title || '').slice(0, 100),
      color: [...GROUP_COLORS, 'grey'].includes(set.group.color) ? set.group.color : 'grey'
    };
    sets.push({ group: group || null, tabs });
  }
  return sets.length > 0 ? sets : null;
}

// Señales visibles de que una pestaña está ocupada. No detecta subidas, llamadas en silencio ni formularios
export function getBusyReasons(tab, copiedUrl = tab.url) {
  const reasons = [];
  if (tab.url !== copiedUrl) reasons.push('Changed page since you copied it');
  if (tab.audible) reasons.push(tab.mutedInfo?.muted ? 'Playing (muted)' : 'Playing sound');
  if (tab.status === 'loading') reasons.push('Still loading');
  return reasons;
}
