// Modelo de IA. La revisión queda fijada para que no cambie sin probarlo antes
export const MODEL = 'Xenova/paraphrase-multilingual-MiniLM-L12-v2';
export const REVISION = '2c4055b12046f11709e9df2c122e59ffbdc2f900';
export const MODEL_FILE = 'onnx/model_quantized.onnx';
export const LOCAL_MODELS_URL = chrome.runtime.getURL('models/');

// La carpeta models/ es opcional: si está completa, no hace falta descargar nada
export async function hasLocalModel() {
  try {
    const response = await fetch(`${LOCAL_MODELS_URL}${MODEL}/${MODEL_FILE}`);
    await response.body?.cancel(); // Solo se comprueba que existe, sin leer sus 118 MB
    return response.ok;
  } catch (e) {
    return false;
  }
}
