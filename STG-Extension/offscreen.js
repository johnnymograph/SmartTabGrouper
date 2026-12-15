// Ejecuta el modelo fuera del service worker. Los títulos se procesan en el equipo, no se envían.
import { env, pipeline } from './vendor/transformers.min.js';
import { MODEL, REVISION, MODEL_FILE, LOCAL_MODELS_URL, hasLocalModel } from './model-source.js';

const CACHE_NAME = 'transformers-cache';
const IDLE_MS = 20_000;
const BATCH_SIZE = 16;

// El motor va incluido: Chrome bloquea tanto el del CDN como el que se carga desde un blob
env.useWasmCache = false;
env.backends.onnx.wasm.wasmPaths = {
  mjs: chrome.runtime.getURL('vendor/ort-wasm-simd-threaded.mjs'),
  wasm: chrome.runtime.getURL('vendor/ort-wasm-simd-threaded.wasm')
};
env.backends.onnx.wasm.numThreads = 1;

let extractorPromise = null;
let activeTasks = 0;
let idleTimer = null;

// Usa la carpeta models/ si existe; si no, la copia descargada
async function createExtractor(onProgress) {
  const local = await hasLocalModel();
  env.allowLocalModels = local;
  env.allowRemoteModels = !local;
  env.useBrowserCache = !local;
  env.localModelPath = LOCAL_MODELS_URL;
  return pipeline('feature-extraction', MODEL, {
    revision: REVISION,
    dtype: 'q8',
    device: 'wasm',
    progress_callback: onProgress
  });
}

function loadModel(onProgress) {
  extractorPromise ??= createExtractor(onProgress).catch(error => {
    extractorPromise = null;
    throw error;
  });
  return extractorPromise;
}

async function isModelCached() {
  const requests = await (await caches.open(CACHE_NAME)).keys();
  return requests.some(request => request.url.includes(REVISION) && request.url.endsWith(MODEL_FILE));
}

// Cerrar el documento cuando no se usa libera la memoria del modelo
async function withIdleTimer(task) {
  clearTimeout(idleTimer);
  activeTasks++;
  try {
    return await task();
  } finally {
    activeTasks--;
    if (activeTasks === 0) idleTimer = setTimeout(() => window.close(), IDLE_MS);
  }
}

async function downloadModel() {
  const report = state => chrome.runtime.sendMessage({ action: 'modelState', ...state }).catch(() => {});
  let lastPercent = -1;
  try {
    await report({ status: 'downloading', progress: 0 });
    await loadModel(event => {
      if (event.status !== 'progress' || event.file !== MODEL_FILE) return;
      const percent = Math.floor(event.progress);
      if (percent === lastPercent) return;
      lastPercent = percent;
      report({ status: 'downloading', progress: percent });
    });
    if (!(await isModelCached())) throw new Error('El modelo no se pudo guardar');
    await report({ status: 'ready' });
  } catch (e) {
    console.error('Error al descargar el modelo:', e);
    await report({ status: 'error' });
  }
}

async function embed(texts) {
  // Sin esta comprobación, agrupar podría iniciar una descarga grande sin avisar
  if (!(await hasLocalModel()) && !(await isModelCached())) throw new Error('MODEL_MISSING');
  const extractor = await loadModel();
  const vectors = [];
  for (let i = 0; i < texts.length; i += BATCH_SIZE) {
    const output = await extractor(texts.slice(i, i + BATCH_SIZE), { pooling: 'mean', normalize: true });
    vectors.push(...output.tolist());
    output.dispose();
  }
  return vectors;
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.target !== 'offscreen') return false;
  if (request.action === 'download') {
    withIdleTimer(downloadModel);
    sendResponse({ ok: true });
    return false;
  }
  if (request.action === 'embed') {
    withIdleTimer(() => embed(request.texts)).then(
      vectors => sendResponse({ ok: true, vectors }),
      error => sendResponse({ ok: false, error: error.message })
    );
    return true;
  }
  return false;
});
