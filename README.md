# SmartTabGrouper
Extensión de Chrome para agrupar pestañas automáticamente

## Agrupar con IA

La opción "AI grouping" necesita un modelo de 135 MB que se ejecuta en el equipo. Hay dos formas de tenerlo:

- Pulsar **Download model** en **Settings**, dentro del tablero.
- Usar una copia local en `STG-Extension/models/`. Si existe, la extensión la usa y no descarga nada.

La carpeta `models/` no se sube a GitHub porque supera su límite de tamaño por archivo: conviene
guardar una copia aparte. Para recrearla, se descargan estos archivos de
[Hugging Face](https://huggingface.co/Xenova/paraphrase-multilingual-MiniLM-L12-v2/tree/2c4055b12046f11709e9df2c122e59ffbdc2f900):

```
STG-Extension/models/Xenova/paraphrase-multilingual-MiniLM-L12-v2/
  config.json
  tokenizer.json
  tokenizer_config.json
  onnx/model_quantized.onnx
```

## Pruebas

Necesitan [Node.js](https://nodejs.org) 22 o posterior y Chrome. Abren un Chrome aparte, con un perfil temporal,
y no tocan tu navegador:

```
npm test
```

Si Chrome no está en su carpeta habitual, indica su ruta en la variable `CHROME_PATH`.
