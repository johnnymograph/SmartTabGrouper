import {
  compareGroups,
  describeTab,
  generateConceptTitle,
  getTitleOptions,
  isIgnoredTitle,
  normalizeText
} from './text-utils.js';
import { clusterTabs } from './clustering.js';
import { loadKeptGroups } from './kept-groups.js';
import { compileRules } from './rules.js';
import { embedTexts } from './semantic.js';
import { GROUP_COLORS, NO_GROUP } from './settings.js';
import { closeTabs } from './tab-closer.js';
import { saveSnapshot } from './undo.js';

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

export async function groupTabsSemantically({ windowId, includeGrouped, threshold, minTabs, rules, topics, useModel }) {
  const { resolve, ignoredTitles } = compileRules(rules, topics);
  const ownPages = chrome.runtime.getURL('');
  // `rule` y `ignored` salen de las reglas y los temas del usuario para cada pestaña
  const tabs = (await chrome.tabs.query({ windowId }))
    .filter(tab => !tab.pinned && !tab.url?.startsWith(ownPages))
    .map(tab => ({ ...tab, ...resolve(tab) }));
  const existingGroups = await chrome.tabGroups.query({ windowId });
  // De un grupo protegido no sale nada, y solo entra lo que una regla mande a él por su nombre
  const isKept = await loadKeptGroups();
  const keptGroups = existingGroups.filter(isKept);
  const keptIds = new Set(keptGroups.map(group => group.id));
  const candidates = tabs.filter(tab =>
    tab.groupId === NO_GROUP || (includeGrouped && !keptIds.has(tab.groupId)));

  // Grupos existentes a los que se pueden añadir pestañas
  const groupIdByTitle = new Map();
  for (const group of existingGroups) {
    const key = normalizeText(group.title);
    if (key && !groupIdByTitle.has(key)) groupIdByTitle.set(key, group.id);
  }

  // Primero las reglas y los temas: se cumplen aunque solo haya una pestaña
  const plan = new Map(); // título normalizado -> { title, tabIds, groupId }
  for (const tab of candidates) {
    if (tab.rule?.action !== 'group') continue;
    const title = tab.rule.group.trim();
    const key = normalizeText(title);
    if (!plan.has(key)) plan.set(key, { title, tabIds: [], groupId: groupIdByTitle.get(key) });
    const entry = plan.get(key);
    if (entry.groupId === undefined || entry.groupId !== tab.groupId) entry.tabIds.push(tab.id);
  }
  const ruleTitles = new Set(plan.keys());
  for (const [key, { tabIds }] of plan) if (tabIds.length === 0) plan.delete(key);
  const toUngroup = candidates
    .filter(tab => tab.rule?.action === 'never' && tab.groupId !== NO_GROUP)
    .map(tab => tab.id);

  // El resto se agrupa por similitud
  const items = candidates
    .filter(tab => !tab.rule && isWebPage(tab))
    .map(tab => describeTab(tab, tab.ignored));
  if (!includeGrouped) {
    // Los grupos actuales participan para recibir las pestañas parecidas, salvo los de nombre ignorado
    const closedGroups = new Set([
      ...keptIds,
      ...existingGroups.filter(group => isIgnoredTitle(group.title, ignoredTitles)).map(group => group.id)
    ]);
    for (const tab of tabs) {
      if (tab.groupId === NO_GROUP || closedGroups.has(tab.groupId) || !isWebPage(tab)) continue;
      items.push({ ...describeTab(tab, tab.ignored), groupId: tab.groupId });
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
  const usedTitles = new Set([...ruleTitles, ...keptGroups.map(group => normalizeText(group.title))]);
  for (const cluster of newClusters) {
    const title = generateConceptTitle(cluster, usedTitles, suggestions.get(cluster), ignoredTitles);
    const key = normalizeText(title);
    usedTitles.add(key);
    plan.set(key, { title, tabIds: cluster.map(item => item.tabId), groupId: groupIdByTitle.get(key) });
  }

  if (plan.size === 0 && additions.length === 0 && toUngroup.length === 0) return { grouped: 0, ungrouped: 0, modelFailed };
  await saveSnapshot(windowId);
  if (toUngroup.length > 0) await chrome.tabs.ungroup(toUngroup);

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
        await chrome.tabGroups.update(newId, { title, color: GROUP_COLORS[colorIndex++ % GROUP_COLORS.length] });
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
  return { grouped, ungrouped: toUngroup.length, modelFailed };
}

// ---------- Otras acciones ----------

export async function sortGroupsAlphabetically(windowId) {
  const groups = await chrome.tabGroups.query({ windowId });
  if (groups.length === 0) return;
  await saveSnapshot(windowId);

  groups.sort(compareGroups);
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
  return closeTabs({ tabIds });
}
