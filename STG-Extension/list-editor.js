// Lista editable de Settings que se guarda sola. La usan los temas y las reglas.
const SAVE_DELAY_MS = 400;

export function createInput(value, label, placeholder = '') {
  const input = document.createElement('input');
  input.type = 'text';
  input.value = value;
  input.placeholder = placeholder;
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.setAttribute('aria-label', label);
  return input;
}

function createButton(text, label, onClick) {
  const button = document.createElement('button');
  button.textContent = text;
  button.setAttribute('aria-label', label);
  button.addEventListener('click', onClick);
  return button;
}

/**
 * list, empty, status: elementos de la página
 * noun: 'rule' o 'topic', para los avisos
 * load, save: leen y guardan los elementos
 * isComplete: los que están a medio escribir no se guardan
 * toValues: valores que se comparan para saber si algo cambió
 * getName: cómo llamar a un elemento
 * createFields: (elemento, cambio) => campos de la fila. Actualizan el elemento y llaman a cambio()
 * sortable: el orden importa y se puede cambiar
 */
export function setupListEditor({
  list, empty, status, noun, load, save, isComplete, toValues, getName, createFields, sortable = false
}) {
  let rows = [];     // incluye los elementos a medio escribir
  let saved = '';    // última versión guardada, para distinguir los cambios de otra ventana
  let saveTimer = null;

  // Chrome devuelve las propiedades en otro orden, así que se comparan los valores
  const serialize = items => JSON.stringify(items.map(toValues));

  function showStatus(text = '', isError = false) {
    const incomplete = rows.filter(item => !isComplete(item)).length;
    if (incomplete > 0 && !isError) {
      text = `${incomplete} incomplete ${incomplete === 1 ? `${noun} is` : `${noun}s are`} not saved yet.`;
    }
    status.textContent = text;
    status.classList.toggle('error', isError);
  }

  // Agrupa los cambios seguidos: storage.sync limita las escrituras por minuto
  async function flush() {
    if (saveTimer === null) return;
    clearTimeout(saveTimer);
    saveTimer = null;
    const previous = saved;
    const complete = rows.filter(isComplete);
    saved = serialize(complete);
    try {
      await save(complete);
      showStatus('Saved. Changes apply the next time you organize.');
    } catch (error) {
      saved = previous;
      console.error(error);
      showStatus(`The ${noun}s could not be saved. If you have many, delete some and try again.`, true);
    }
  }

  function changed() {
    showStatus();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, SAVE_DELAY_MS);
  }

  function createRow(item, index) {
    const row = document.createElement('li');
    row.className = 'rule';
    row.append(...createFields(item, changed));
    const name = getName(item) || `new ${noun}`;
    const actions = document.createElement('div');
    actions.className = 'rule-actions';
    if (sortable) {
      const up = createButton('↑', `Move ${name} up`, () => {
        const position = rows.indexOf(item);
        [rows[position - 1], rows[position]] = [item, rows[position - 1]];
        render();
        changed();
        list.children[position - 1].querySelector(position > 1 ? '.move-up' : 'input').focus();
      });
      up.className = 'move-up';
      up.title = 'Move up';
      up.disabled = index === 0;
      actions.append(up);
    }
    actions.append(createButton('Delete', `Delete ${name}`, () => {
      rows = rows.filter(other => other !== item);
      render();
      changed();
      list.parentElement.querySelector('.add-item').focus();
    }));
    row.append(actions);
    return row;
  }

  function render() {
    list.replaceChildren(...rows.map(createRow));
    empty.hidden = rows.length > 0;
  }

  async function reload() {
    const items = await load();
    saved = serialize(items);
    rows = [...items, ...rows.filter(item => !isComplete(item))];
    render();
    showStatus();
  }

  return {
    flush,
    reload,
    showStatus,
    getRows: () => rows,

    // Recarga solo si los valores no son los que guardó esta página
    sync: async items => {
      if (serialize(items ?? []) !== saved) await reload();
    },

    // Muestra un elemento nuevo, o el que ya exista según `isSame`, y devuelve su fila
    async start(draft, isSame = () => false) {
      await flush();
      await reload();
      let index = rows.findIndex(isSame);
      if (index === -1) {
        index = rows.push(draft) - 1;
        render();
        showStatus();
      }
      list.children[index].scrollIntoView({ block: 'nearest' });
      return list.children[index];
    }
  };
}
