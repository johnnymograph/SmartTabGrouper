// Puente entre el service worker y el documento offscreen que ejecuta el modelo
import { hasLocalModel } from './model-source.js';

const STATE_KEY = 'modelState';
const READY_KEY = 'modelReady'; // storage.local: el modelo se descarga en cada equipo

let creating = null;

async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  creating ??= chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['WORKERS'],
    justification: 'Run the on-device language model that compares tab titles.'
  }).finally(() => { creating = null; });
  await creating;
}

// Estados: local (carpeta models/), none, downloading, ready, error
export async function getModelState() {
  if (await hasLocalModel()) return { status: 'local' };
  if ((await chrome.storage.local.get(READY_KEY))[READY_KEY]) return { status: 'ready' };
  const state = (await chrome.storage.session.get(STATE_KEY))[STATE_KEY] ?? { status: 'none' };
  if (state.status === 'downloading' && !(await chrome.offscreen.hasDocument())) return { status: 'error' };
  return state;
}

export async function setModelState({ status, progress }) {
  if (status === 'ready') await chrome.storage.local.set({ [READY_KEY]: true });
  await chrome.storage.session.set({ [STATE_KEY]: { status, progress } });
}

export async function downloadModel() {
  if (['local', 'ready', 'downloading'].includes((await getModelState()).status)) return;
  await ensureOffscreen();
  await setModelState({ status: 'downloading', progress: 0 });
  await chrome.runtime.sendMessage({ target: 'offscreen', action: 'download' });
}

export async function deleteModel() {
  if (await chrome.offscreen.hasDocument()) await chrome.offscreen.closeDocument();
  await caches.delete('transformers-cache');
  await chrome.storage.local.remove(READY_KEY);
  await chrome.storage.session.remove(STATE_KEY);
}

// Devuelve un vector por texto, o null si el modelo no está disponible
export async function embedTexts(texts) {
  if (!['local', 'ready'].includes((await getModelState()).status)) return null;
  try {
    await ensureOffscreen();
    const response = await chrome.runtime.sendMessage({ target: 'offscreen', action: 'embed', texts });
    if (response?.ok) return response.vectors;
    throw new Error(response?.error || 'Sin respuesta del modelo');
  } catch (e) {
    console.error('Error al usar el modelo:', e);
    if (e.message === 'MODEL_MISSING') await deleteModel();
    return null;
  }
}
