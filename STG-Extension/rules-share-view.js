// Copiar, pegar, guardar y cargar las reglas desde Settings
import { compareRules, parseRules, serializeRules } from './rules-file.js';

const $ = id => document.getElementById(id);
const FILE_NAME = 'smart-tab-grouper-rules.json';
const MAX_FILE_BYTES = 1024 * 1024;

const countRules = count => `${count} ${count === 1 ? 'rule' : 'rules'}`;

/**
 * getRules: devuelve las reglas guardadas, con los últimos cambios
 * addRules: añade reglas a las actuales
 * describeAction: texto de lo que hace una regla
 * showStatus: (texto, esError)
 */
export function setupRuleSharing({ getRules, addRules, describeAction, showStatus }) {
  let incoming = null;

  const guard = (task, errorText) => async event => {
    try {
      await task(event);
    } catch (error) {
      console.error(error);
      showStatus(errorText, true);
    }
  };

  function createChange({ rule, replaces }) {
    const item = document.createElement('li');
    const value = document.createElement('strong');
    value.textContent = rule.value;
    item.append(value, ` → ${describeAction(rule)}`);
    if (replaces) {
      const note = document.createElement('span');
      note.textContent = ` (now: ${describeAction(replaces)})`;
      item.append(note);
    }
    return item;
  }

  function describeImport({ text, source, parsed, changes, unchanged }) {
    if (changes.length > 0) {
      const replaced = changes.filter(change => change.replaces).length;
      const effect = replaced > 0
        ? `${countRules(replaced)} will replace one you have for the same site or word.`
        : 'Your current rules stay as they are.';
      return unchanged > 0 ? `${effect} You already have ${unchanged} more.` : effect;
    }
    if (parsed) return 'You already have all these rules.';
    if (text === null) return 'Press Ctrl+V to paste the rules you copied in the other profile.';
    return source === 'file'
      ? 'That file doesn’t contain rules. Choose one saved with “Save to file”.'
      : 'The clipboard doesn’t contain rules. Copy them again in the other profile, then press Ctrl+V here.';
  }

  // text: null mientras se espera a que el usuario pegue
  async function showImport(text, source = 'clipboard') {
    const parsed = text === null ? null : parseRules(text);
    const { changes, unchanged } = parsed ? compareRules(await getRules(), parsed) : { changes: [], unchanged: 0 };
    incoming = changes.length > 0 ? parsed : null;

    $('rulesImportTitle').textContent =
      incoming ? `Add ${countRules(changes.length)}?` : parsed ? 'Nothing to add' : 'Add rules';
    $('rulesImportText').textContent = describeImport({ text, source, parsed, changes, unchanged });
    $('rulesImportList').replaceChildren(...changes.map(createChange));
    $('rulesImportSubmit').hidden = !incoming;
    $('rulesImportSubmit').textContent = `Add ${countRules(changes.length)}`;
    if (!$('rulesImportDialog').open) $('rulesImportDialog').showModal();
    if (incoming) $('rulesImportSubmit').focus();
  }

  $('copyRulesBtn').addEventListener('click', guard(async () => {
    const rules = await getRules();
    if (rules.length === 0) return showStatus('There are no rules to copy yet.');
    await navigator.clipboard.writeText(serializeRules(rules));
    showStatus(`${countRules(rules.length)} copied. In the other profile, open Settings and choose “Paste rules”.`);
  }, 'The rules could not be copied. Please try again.'));

  $('saveRulesBtn').addEventListener('click', guard(async () => {
    const rules = await getRules();
    if (rules.length === 0) return showStatus('There are no rules to save yet.');
    const url = URL.createObjectURL(new Blob([serializeRules(rules)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = FILE_NAME;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    showStatus(`${countRules(rules.length)} sent to ${FILE_NAME}.`);
  }, 'The file could not be created. Please try again.'));

  const readError = 'The rules could not be read. Please try again.';
  $('pasteRulesBtn').addEventListener('click', guard(async () => {
    // El navegador puede negar la lectura; Ctrl+V funciona siempre
    await showImport(await navigator.clipboard.readText().catch(() => null));
  }, readError));
  $('loadRulesBtn').addEventListener('click', () => $('rulesFileInput').click());
  $('rulesFileInput').addEventListener('change', guard(async event => {
    const [file] = event.target.files;
    if (!file) return;
    const text = file.size > MAX_FILE_BYTES ? '' : await file.text();
    event.target.value = ''; // permite volver a elegir el mismo archivo
    await showImport(text, 'file');
  }, readError));
  document.addEventListener('paste', guard(async event => {
    if ($('settings').hidden) return;
    const text = event.clipboardData.getData('text/plain');
    // Fuera del diálogo, pegar texto normal en una regla sigue funcionando
    if (!$('rulesImportDialog').open && !parseRules(text)) return;
    event.preventDefault();
    await showImport(text);
  }, readError));

  $('rulesImportCancel').addEventListener('click', () => $('rulesImportDialog').close());
  $('rulesImportSubmit').addEventListener('click', guard(async () => {
    $('rulesImportDialog').close();
    await addRules(incoming);
  }, 'The rules could not be saved. If you have many, delete some and try again.'));
}
