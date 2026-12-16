// Control del ancho de las tarjetas. Cada paso quita o añade una columna, para que siempre se
// note; lo que se guarda es el ancho, que vale para cualquier tamaño de ventana.
const KEY = 'cardWidth';
const MIN_WIDTH = 260;
const GAP = 12; // el mismo que .groups en board.css
const SLACK = 20; // para que la barra de desplazamiento no quite una columna

const columnsFor = (available, width) => Math.max(1, Math.floor((available + GAP) / (width + GAP)));

export function setupCardWidth(board, slider) {
  let width = Math.max(MIN_WIDTH, Number(localStorage.getItem(KEY)) || MIN_WIDTH);
  const available = () => board.querySelector('.groups')?.clientWidth ?? 0;
  const apply = () => board.style.setProperty('--card-width', `${width}px`);

  function sync() {
    const space = available();
    if (space === 0) return; // tablero oculto o sin resultados
    const most = columnsFor(space, MIN_WIDTH);
    const columns = columnsFor(space, width);
    slider.max = most;
    slider.value = most + 1 - columns;
    slider.disabled = most === 1;
    slider.setAttribute('aria-valuetext', `${columns} ${columns === 1 ? 'column' : 'columns'}`);
  }

  slider.addEventListener('input', () => {
    const columns = Number(slider.max) + 1 - Number(slider.value);
    const exact = (available() + GAP) / columns - GAP;
    width = Math.max(MIN_WIDTH, Math.floor(exact) - SLACK);
    localStorage.setItem(KEY, width);
    apply();
    sync();
  });

  apply();
  new ResizeObserver(sync).observe(board);
}
