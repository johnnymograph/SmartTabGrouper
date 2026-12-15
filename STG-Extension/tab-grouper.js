import {
  describeTab,
  generateConceptTitle,
  getTitleOptions,
  isIgnoredTitle,
  matchesKeyword,
  normalizeText,
  parseCustomGroups,
  parseIgnoredWords
} from './text-utils.js';
import { clusterTabs } from './clustering.js';
import { embedTexts } from './semantic.js';

const NO_GROUP = -1;
const COLORS = ['blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'];
const undoKey = windowId => `undo-${windowId}`;

// ---------- Deshacer ----------

// Se guarda en storage.session porque el service worker puede apagarse en cualquier momento
async function saveSnapshot(windowId) {
  const tabs = await chrome.tabs.query({ windowId });
  const groups = await chrome.tabGroups.query({ windowId });
  await chrome.storage.session.set({
    [undoKey(windowId)]: {
      tabs: tabs.filter(tab => !tab.pinned).map(({ id, groupId }) => ({ id, groupId })),
      groups: groups.map(({ id, title, color, collapsed }) => ({ id, title, color, collapsed }))
    }
  });
}

export async function canUndo(windowId) {
  const key = undoKey(windowId);
  return Boolean((await chrome.storage.session.get(key))[key]);
}

export async function undoLastChange(windowId) {
  const key = undoKey(windowId);
  const snapshot = (await chrome.storage.session.get(key))[key];
  if (!snapshot) return { undone: false };

  const current = new Map(
    (await chrome.tabs.query({ windowId })).filter(tab => !tab.pinned).map(tab => [tab.id, tab])
  );
  // Las pestañas cerradas, fijadas o movidas a otra ventana desde entonces no se tocan
  const saved = snapshot.tabs.filter(tab => current.has(tab.id));

  const toUngroup = saved
    .filter(tab => tab.groupId === NO_GROUP && current.get(tab.id).groupId !== NO_GROUP)
    .map(tab => tab.id);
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
    await chrome.tabGroups.move(groupId, { index: -1 });
    const original = snapshot.groups.find(group => group.id === block.groupId);
    if (original) {
      const { title, color, collapsed } = original;
      await chrome.tabGroups.update(groupId, { title, color, collapsed });
    }
  }

  await chrome.storage.session.remove(key);
  return { undone: true };
}

// ---------- Agrupar ----------

// Para cada grupo sin palabras en común, ordena sus palabras por cercanía al tema central
async function suggestTitles(clusters) {
  const suggestions = new Map();
  const options = clusters
    .filter(cluster => cluster.every(item => item.vector))
    .map(cluster => ({ cluster, words: getTitleOptions(cluster) }))
    .filter(({ words }) => words.length > 0);
  if (options.length === 0) return suggestions;

  const vectors = await embedTexts(options.flatMap(({ words }) => words));
  if (!vectors) return suggestions;
  let offset = 0;
  for (const { cluster, words } of options) {
    const scored = words.map(word => {
      const vector = vectors[offset++];
      const score = cluster.reduce(
        (total, item) => total + vector.reduce((sum, value, i) => sum + value * item.vector[i], 0), 0);
      return { word, score };
    });
    suggestions.set(cluster, scored.sort((a, b) => b.score - a.score).map(({ word }) => word));
  }
  return suggestions;
}

function isWebPage(tab) {
  return /^https?:/.test(tab.url || '');
}

export async function groupTabsSemantically({
  windowId, includeGrouped, threshold, minTabs, customGroups, ignoredWords, useModel
}) {
  const ignored = parseIgnoredWords(ignoredWords);
  const tabs = (await chrome.tabs.query({ windowId })).filter(tab => !tab.pinned);
  const existingGroups = await chrome.tabGroups.query({ windowId });
  const candidates = tabs.filter(tab => includeGrouped || tab.groupId === NO_GROUP);

  // Grupos existentes a los que se pueden añadir pestañas
  const groupIdByTitle = new Map();
  for (const group of existingGroups) {
    const key = normalizeText(group.title);
    if (key && !groupIdByTitle.has(key)) groupIdByTitle.set(key, group.id);
  }

  const plan = new Map(); // título normalizado -> { title, tabIds, groupId }
  const assigned = new Set();

  for (const { title, keywords } of parseCustomGroups(customGroups)) {
    const matched = candidates.filter(
      tab => !assigned.has(tab.id) && keywords.some(keyword => matchesKeyword(tab, keyword))
    );
    const key = normalizeText(title);
    const groupId = groupIdByTitle.get(key);
    // Si no llega al mínimo, sus pestañas siguen disponibles para el agrupamiento automático
    if (matched.length === 0 || (matched.length < minTabs && groupId === undefined)) continue;
    matched.forEach(tab => assigned.add(tab.id));
    plan.set(key, { title, tabIds: matched.map(tab => tab.id), groupId });
  }

  const items = candidates.filter(tab => !assigned.has(tab.id) && isWebPage(tab))
    .map(tab => describeTab(tab, ignored));
  if (!includeGrouped) {
    // Los grupos actuales participan para recibir las pestañas parecidas, salvo los de nombre ignorado
    const closedGroups = new Set(
      existingGroups.filter(group => isIgnoredTitle(group.title, ignored)).map(group => group.id)
    );
    for (const tab of tabs) {
      if (tab.groupId === NO_GROUP || closedGroups.has(tab.groupId) || !isWebPage(tab)) continue;
      items.push({ ...describeTab(tab, ignored), groupId: tab.groupId });
    }
  }

  // Si el modelo falla, se agrupa solo por palabras y se avisa
  let modelFailed = false;
  // Sin texto propio ("YouTube" con esa palabra ignorada) no hay nada que comparar
  const comparable = items.filter(item => !item.ignoredSite || /\p{L}/u.test(item.title));
  if (useModel && comparable.length > 1) {
    const vectors = await embedTexts(comparable.map(item => {
      const title = item.title.slice(0, 200);
      return item.ignoredSite ? title : `${title} (${item.site.host})`;
    }));
    if (vectors) comparable.forEach((item, index) => { item.vector = vectors[index]; });
    else modelFailed = true;
  }

  const additions = [];
  const newClusters = [];
  for (const cluster of clusterTabs(items, threshold)) {
    const newItems = cluster.items.filter(item => item.groupId === undefined);
    if (cluster.groupId !== undefined) {
      if (newItems.length > 0) additions.push({ groupId: cluster.groupId, tabIds: newItems.map(item => item.tabId) });
    } else if (newItems.length >= minTabs) {
      newClusters.push(newItems);
    }
  }

  // Los grupos grandes eligen nombre primero
  newClusters.sort((a, b) => b.length - a.length);
  const suggestions = await suggestTitles(newClusters);
  const usedTitles = new Set(plan.keys());
  for (const cluster of newClusters) {
    const title = generateConceptTitle(cluster, usedTitles, suggestions.get(cluster), ignored);
    const key = normalizeText(title);
    usedTitles.add(key);
    plan.set(key, { title, tabIds: cluster.map(item => item.tabId), groupId: groupIdByTitle.get(key) });
  }

  if (plan.size === 0 && additions.length === 0) return { grouped: 0, modelFailed };
  await saveSnapshot(windowId);

  let grouped = 0;
  let failed = 0;
  let colorIndex = existingGroups.length;
  for (const { title, tabIds, groupId } of [...additions, ...plan.values()]) {
    try {
      // Un grupo desaparece si sus pestañas acaban de pasar a otro
      const exists =
        groupId !== undefined && (await chrome.tabGroups.query({ windowId })).some(group => group.id === groupId);
      if (exists) {
        await chrome.tabs.group({ groupId, tabIds });
      } else {
        const newId = await chrome.tabs.group({ tabIds, createProperties: { windowId } });
        await chrome.tabGroups.update(newId, { title, color: COLORS[colorIndex++ % COLORS.length] });
      }
      grouped += tabIds.length;
    } catch (e) {
      // Por ejemplo, una pestaña cerrada mientras se agrupaba: los demás grupos continúan
      failed++;
      console.error('Error al crear grupo de pestañas:', e);
    }
  }
  if (grouped === 0 && failed > 0) throw new Error('No se pudo agrupar ninguna pestaña');

  try {
    // El grupo de la pestaña activa queda abierto: al colapsarlo, Chrome saltaría a otra pestaña
    const [activeTab] = await chrome.tabs.query({ windowId, active: true });
    await collapseAllGroups(windowId, activeTab?.groupId);
  } catch (e) {
    console.error('Error al colapsar los grupos:', e); // Las pestañas ya están agrupadas
  }
  return { grouped, modelFailed };
}

// ---------- Otras acciones ----------

export async function sortGroupsAlphabetically(windowId) {
  const groups = await chrome.tabGroups.query({ windowId });
  if (groups.length === 0) return;
  await saveSnapshot(windowId);

  groups.sort((a, b) =>
    (a.title || 'Sin título').localeCompare(b.title || 'Sin título', undefined, { sensitivity: 'accent', numeric: true }));
  for (const group of groups) await chrome.tabGroups.move(group.id, { index: -1 });

  // Las pestañas sueltas quedan después de los grupos
  const ungrouped = (await chrome.tabs.query({ windowId }))
    .filter(tab => !tab.pinned && tab.groupId === NO_GROUP)
    .map(tab => tab.id);
  if (ungrouped.length > 0) await chrome.tabs.move(ungrouped, { index: -1 });
}

export async function collapseAllGroups(windowId, exceptGroupId) {
  for (const group of await chrome.tabGroups.query({ windowId })) {
    if (group.id === exceptGroupId) continue;
    await chrome.tabGroups.update(group.id, { collapsed: true });
  }
}

export async function ungroupAllTabs(windowId) {
  const tabIds = (await chrome.tabs.query({ windowId }))
    .filter(tab => tab.groupId !== NO_GROUP)
    .map(tab => tab.id);
  if (tabIds.length === 0) return;
  await saveSnapshot(windowId);
  await chrome.tabs.ungroup(tabIds);
}

// Conserva el "#...": en muchas aplicaciones web identifica páginas distintas
function duplicateKey(rawUrl) {
  try {
    const url = new URL(rawUrl);
    if (!url.protocol.startsWith('http')) return null;
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}${url.search}${url.hash}`;
  } catch (e) {
    return null;
  }
}

// Solo las busca: se cierran cuando el usuario lo confirma
export async function findDuplicateTabs(windowId) {
  const tabs = await chrome.tabs.query({ windowId });
  const isProtected = tab => tab.pinned || tab.active;
  const seen = new Set();
  const duplicates = [];
  for (const tab of [...tabs].sort((a, b) => isProtected(b) - isProtected(a) || a.index - b.index)) {
    const key = duplicateKey(tab.url);
    if (!key) continue;
    if (seen.has(key) && !isProtected(tab)) duplicates.push({ id: tab.id, title: tab.title || tab.url, url: tab.url });
    seen.add(key);
  }
  return duplicates;
}

export async function closeDuplicateTabs(windowId, confirmedIds) {
  // Se vuelve a comprobar: alguna pestaña pudo cambiar desde que se mostró la lista
  const tabIds = (await findDuplicateTabs(windowId)).map(tab => tab.id).filter(id => confirmedIds.includes(id));
  if (tabIds.length > 0) await chrome.tabs.remove(tabIds);
  return { closed: tabIds.length };
}
