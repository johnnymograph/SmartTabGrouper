// Grupos que Organize no debe cambiar. Se guardan por nombre, que sobrevive al reinicio del
// navegador, y con el id actual para seguirlos si se renombran.
import { normalizeText } from './text-utils.js';

const KEY = 'keptGroups'; // [{ id, title }]

async function loadEntries() {
  return (await chrome.storage.local.get(KEY))[KEY] ?? [];
}

const matches = (entry, group) =>
  entry.id === group.id || (Boolean(group.title) && normalizeText(entry.title) === normalizeText(group.title));

// Los cambios van de uno en uno: al escribir un nombre llegan muy seguidos
let queue = Promise.resolve();
function change(task) {
  const result = queue.then(async () => {
    const entries = await loadEntries();
    const updated = await task(entries);
    if (updated) await chrome.storage.local.set({ [KEY]: updated });
  });
  queue = result.catch(() => {});
  return result;
}

// Devuelve una función que indica si un grupo está protegido
export async function loadKeptGroups() {
  const entries = await loadEntries();
  return group => entries.some(entry => matches(entry, group));
}

export async function setGroupKept({ groupId, kept }) {
  const { id, title } = await chrome.tabGroups.get(groupId);
  await change(entries => {
    const others = entries.filter(entry => !matches(entry, { id, title }));
    return kept ? [...others, { id, title }] : others;
  });
}

async function isOpen(groupId) {
  return groupId !== null && Boolean(await chrome.tabGroups.get(groupId).catch(() => null));
}

// Mantiene la protección cuando el grupo se renombra o se vuelve a crear con otro id
export function trackGroup({ id, title }) {
  return change(async entries => {
    if (!title) return null;
    const current = entries.find(entry => entry.id === id);
    if (current) {
      return current.title === title ? null : entries.map(entry => (entry === current ? { id, title } : entry));
    }
    const sameTitle = entries.find(entry => matches(entry, { id, title }));
    if (!sameTitle || await isOpen(sameTitle.id)) return null;
    return entries.map(entry => (entry === sameTitle ? { id, title } : entry));
  });
}

// Los ids de la sesión anterior ya no valen
export function forgetGroupIds() {
  return change(entries => entries.map(({ title }) => ({ id: null, title })));
}
