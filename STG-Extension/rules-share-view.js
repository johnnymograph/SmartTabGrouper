// Copiar, pegar, guardar y cargar las reglas y los temas desde Settings
import { compareRules, parseRules, serializeRules } from './rules-file.js';
import { compareTopics } from './topics.js';

const $ = id => document.getElementById(id);
const FILE_NAME = 'smart-tab-grouper-rules.json';
const MAX_FILE_BYTES = 1024 * 1024;

const count = (number, word) => `${number} ${word}${number === 1 ? '' : 's'}`;
// "2 topics and 1 rule"
const countAll = ({ topics, rules }) => [
  topics.length > 0 && count(topics.length, 'topic'),
  rules.length > 0 && count(rules.length, 'rule')
].filter(Boolean).join(' and ');
const isEmpty = ({ topics, rules }) => topics.length + rules.length === 0;

/**
 * getAll: devuelve { rules, topics } guardados, con los últimos cambios
 * addAll: añade { rules, topics } a los actuales
 * describeAction: texto de lo que hace una regla
 * showStatus: (texto, esError)
 */
export function setupRuleSharing({ getAll, addAll, describeAction, showStatus }) {
  let incoming = null;

  const guard = (task, errorText) => async event => {
    try {
      await task(event);
    } catch (error) {
      console.error(error);
      showStatus(errorText, true);
    }
  };

  function createItem(title, text, noteText) {
    const item = document.createElement('li');
    const value = document.createElement('strong');
    value.textContent = title;
    item.append(value, text);
    if (noteText) {
      const note = document.createElement('span');
      note.textContent = ` ${noteText}`;
      item.append(note);
    }
    return item;
  }

  const createRule = ({ rule, replaces }) =>
    createItem(rule.value, ` → ${describeAction(rule)}`, replaces && `(now: ${describeAction(replaces)})`);

  const createTopic = ({ name, words, isNew }) => createItem(
    name, words.length > 0 ? `: ${words.join(', ')}` : '', isNew ? '(new topic)' : '(words added to your topic)');

  // changes: { topics, rules }
  function describeImport({ text, source, parsed, changes, unchanged }) {
    if (!isEmpty(changes)) {
      const replaced = changes.rules.filter(change => change.replaces).length;
      const effect = replaced > 0
        ? `${count(replaced, 'rule')} will replace one you have for the same site or word.`
        : 'Nothing you have now is removed.';
      return unchanged > 0 ? `${effect} You already have ${unchanged} more.` : effect;
    }
    if (parsed) return 'You already have all these topics and rules.';
    if (text === null) return 'Press Ctrl+V to paste what you copied in the other profile.';
    return source === 'file'
      ? 'That file doesn’t contain topics or rules. Choose one saved with “Save to file”.'
      : 'The clipboard doesn’t contain topics or rules. Copy them again in the other profile, then press Ctrl+V here.';
  }

  // text: null mientras se espera a que el usuario pegue
  async function showImport(text, source = 'clipboard') {
    const parsed = text === null ? null : parseRules(text);
    const current = parsed && await getAll();
    const rules = parsed ? compareRules(current.rules, parsed.rules) : { changes: [], unchanged: 0 };
    const topics = parsed ? compareTopics(current.topics, parsed.topics) : { changes: [], unchanged: 0 };
    const changes = { rules: rules.changes, topics: topics.changes };
    incoming = isEmpty(changes) ? null : parsed;

    $('rulesImportTitle').textContent =
      incoming ? `Add ${countAll(changes)}?` : parsed ? 'Nothing to add' : 'Add topics and rules';
    $('rulesImportText').textContent =
      describeImport({ text, source, parsed, changes, unchanged: rules.unchanged + topics.unchanged });
    $('rulesImportList').replaceChildren(...changes.topics.map(createTopic), ...changes.rules.map(createRule));
    $('rulesImportSubmit').hidden = !incoming;
    $('rulesImportSubmit').textContent = `Add ${countAll(changes)}`;
    if (!$('rulesImportDialog').open) $('rulesImportDialog').showModal();
    if (incoming) $('rulesImportSubmit').focus();
  }

  $('copyRulesBtn').addEventListener('click', guard(async () => {
    const all = await getAll();
    if (isEmpty(all)) return showStatus('There is nothing to copy yet.');
    await navigator.clipboard.writeText(serializeRules(all));
    showStatus(`${countAll(all)} copied. In the other profile, open Settings and choose “Paste”.`);
  }, 'The copy could not be made. Please try again.'));

  $('saveRulesBtn').addEventListener('click', guard(async () => {
    const all = await getAll();
    if (isEmpty(all)) return showStatus('There is nothing to save yet.');
    const url = URL.createObjectURL(new Blob([serializeRules(all)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = FILE_NAME;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    showStatus(`${countAll(all)} sent to ${FILE_NAME}.`);
  }, 'The file could not be created. Please try again.'));

  const readError = 'The topics and rules could not be read. Please try again.';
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
    // Fuera del diálogo, pegar texto normal en un campo sigue funcionando
    if (!$('rulesImportDialog').open && !parseRules(text)) return;
    event.preventDefault();
    await showImport(text);
  }, readError));

  $('rulesImportCancel').addEventListener('click', () => $('rulesImportDialog').close());
  $('rulesImportSubmit').addEventListener('click', guard(async () => {
    $('rulesImportDialog').close();
    await addAll(incoming);
  }, 'The topics and rules could not be saved. If you have many, delete some and try again.'));
}
