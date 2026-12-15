Librerías incluidas sin modificar (Chrome no permite que una extensión cargue código externo):

- `transformers.min.js`: @huggingface/transformers 4.3.2 (Apache-2.0)
- `ort-wasm-simd-threaded.*`: onnxruntime-web 1.31.0-dev.20260914-8d85527a0 (MIT, Microsoft)

Las dos versiones van juntas: al actualizar Transformers.js hay que copiar también
los archivos de `onnxruntime-web` que instale npm con ella.
