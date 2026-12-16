// Conexión con Raindrop.io. Documentación: https://developer.raindrop.io
import { isCopyable } from './transfer.js';

const API = 'https://api.raindrop.io/rest/v1';
const TOKEN_KEY = 'raindropToken'; // storage.local: no sale de este perfil
const TIMEOUT_MS = 30000;
const BATCH_SIZE = 100;  // Máximo de Raindrop por envío
const MAX_LOOKUPS = 60;  // Raindrop admite 120 peticiones por minuto
const MAX_TITLE = 1000;
const TRASH = -99;
const CAN_WRITE = 3;     // Nivel de acceso a una colección compartida

export const UNSORTED = -1;

// reason: 'key' | 'limit' | 'network' | 'server'
export class RaindropError extends Error {
  constructor(reason, detail = '') {
    super(`Raindrop: ${reason} ${detail}`.trim());
    this.reason = reason;
  }
}

export const loadToken = async () => (await chrome.storage.local.get(TOKEN_KEY))[TOKEN_KEY] ?? '';
export const forgetToken = () => chrome.storage.local.remove(TOKEN_KEY);

async function request(path, body, token) {
  let response;
  let data;
  try {
    response = await fetch(`${API}/${path}`, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: `Bearer ${token ?? await loadToken()}`,
        ...(body && { 'Content-Type': 'application/json' })
      },
      body: body && JSON.stringify(body),
      credentials: 'omit',
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    data = await response.json().catch(() => null);
  } catch (error) {
    throw new RaindropError('network', error.message);
  }
  if (response.status === 401 || response.status === 403) throw new RaindropError('key');
  if (response.status === 429) throw new RaindropError('limit');
  if (!response.ok || !data) throw new RaindropError('server', `${response.status} ${data?.errorMessage ?? ''}`);
  return data;
}

// Guarda la clave solo si Raindrop la acepta
export async function connect(token) {
  // Una clave con caracteres raros no se puede enviar en una cabecera
  if (!/^[\x21-\x7e]+$/.test(token)) throw new RaindropError('key');
  const { items } = await request('collections', null, token);
  if (!Array.isArray(items)) throw new RaindropError('server');
  await chrome.storage.local.set({ [TOKEN_KEY]: token });
}

// Colecciones en el orden del árbol: [{ id, title, depth }]
export function sortCollections(items) {
  const byParent = new Map();
  const ids = new Set(items.map(item => item._id));
  for (const item of items) {
    // Si el padre no llega en la lista, se muestra en la raíz para no perderla
    const parent = ids.has(item.parent?.$id) ? item.parent.$id : null;
    byParent.set(parent, [...byParent.get(parent) ?? [], item]);
  }
  const visit = (parent, depth) => (byParent.get(parent) ?? [])
    .sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' }))
    .flatMap(item => [
      ...((item.access?.level ?? CAN_WRITE) >= CAN_WRITE ? [{ id: item._id, title: item.title, depth }] : []),
      ...visit(item._id, depth + 1)
    ]);
  return visit(null, 0);
}

export async function loadCollections() {
  const [roots, children] = await Promise.all([request('collections'), request('collections/childrens')]);
  return sortCollections([...roots.items, ...children.items]);
}

export async function createCollection(title) {
  const { item } = await request('collection', { title });
  if (!item?._id) throw new RaindropError('server', 'no collection');
  return { id: item._id, title: item.title ?? title, depth: 0 };
}

const sameLink = url => (URL.canParse(url) ? new URL(url).href.replace(/\/$/, '') : url);

// Direcciones que ya están en Raindrop, sin contar su papelera.
// Raindrop solo dice qué marcadores coinciden: hay que leer cada uno para saber de qué pestaña es
export async function findSaved(urls) {
  const ids = [];
  for (let i = 0; i < urls.length; i += BATCH_SIZE) {
    ids.push(...(await request('import/url/exists', { urls: urls.slice(i, i + BATCH_SIZE) })).ids ?? []);
  }
  const found = await Promise.all([...new Set(ids)].slice(0, MAX_LOOKUPS).map(id => request(`raindrop/${id}`)));
  const links = new Set(found
    .filter(({ item }) => item?.link && item.collection?.$id !== TRASH)
    .map(({ item }) => sameLink(item.link)));
  return new Set(urls.filter(url => links.has(sameLink(url))));
}

// Qué se envía: cada dirección una vez, y sin las que ya están guardadas
export function getLinks(tabs, saved = new Set()) {
  const links = new Map();
  for (const tab of tabs) {
    if (isCopyable(tab) && !saved.has(tab.url) && !links.has(tab.url)) {
      links.set(tab.url, { link: tab.url, title: (tab.title || tab.url).slice(0, MAX_TITLE) });
    }
  }
  return [...links.values()];
}

// Guarda los enlaces y llama a onProgress con los confirmados. Falla si Raindrop no confirma todos
export async function saveLinks(links, collectionId, onProgress = () => {}) {
  for (let i = 0; i < links.length; i += BATCH_SIZE) {
    const batch = links.slice(i, i + BATCH_SIZE);
    const { items } = await request('raindrops', {
      // pleaseParse: Raindrop busca por su cuenta la portada y la descripción
      items: batch.map(link => ({ ...link, collection: { $id: collectionId }, pleaseParse: {} }))
    });
    if (items?.length !== batch.length) throw new RaindropError('server', 'incomplete');
    onProgress(i + batch.length);
  }
}
