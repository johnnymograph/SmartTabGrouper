// Vista de ajustes del tablero: temas, reglas, agrupamiento, modelo y atajo
import { createInput, setupListEditor } from './list-editor.js';
import { send } from './messages.js';
import { mergeRules } from './rules-file.js';
import { setupRuleSharing } from './rules-share-view.js';
import { isCompleteRule, isSameRule, loadRules, loadTopics, saveRules, saveTopics } from './rules.js';
import { DEFAULT_MIN_TABS, DEFAULT_THRESHOLD } from './settings.js';
import { compareGroups } from './text-utils.js';
import { isCompleteTopic, mergeTopics, parseWords } from './topics.js';

const $ = id => document.getElementById(id);

const TYPES = { site: 'Site', word: 'Word' };
const ACTIONS = {
  group: 'Always group in',
  never: 'Never group',
  ignore: 'Group by topic, ignore the name'
};
const PLACEHOLDERS = { site: 'web.whatsapp.com', word: 'sale' };

function showStatus(id, text, isError = false) {
  $(id).textContent = text;
  $(id).classList.toggle('error', isError);
}

// ---------- Temas ----------

const topicEditor = setupListEditor({
  list: $('topicsList'),
  empty: $('topicsEmpty'),
  status: $('topicsStatus'),
  noun: 'topic',
  sortable: true,
  load: loadTopics,
  save: saveTopics,
  isComplete: isCompleteTopic,
  toValues: ({ name, words }) => [name, words],
  getName: topic => topic.name,
  createFields(topic, changed) {
    const name = createInput(topic.name, 'Topic name', 'Linux');
    const words = createInput(topic.words.join(', '), 'Words, separated by commas', 'Words: ubuntu, debian, bash');
    words.className = 'topic-words';
    for (const field of [name, words]) {
      field.addEventListener('input', () => {
        Object.assign(topic, { name: name.value, words: parseWords(words.value) });
        changed();
      });
    }
    return [name, words];
  }
});

$('addTopicBtn').addEventListener('click', async () => {
  const row = await topicEditor.start({ name: '', words: [] });
  row.querySelector('input').focus();
});

// ---------- Reglas ----------

function createSelect(options, value, label) {
  const select = document.createElement('select');
  for (const [key, text] of Object.entries(options)) select.add(new Option(text, key));
  select.value = value;
  select.setAttribute('aria-label', label);
  return select;
}

const ruleEditor = setupListEditor({
  list: $('rulesList'),
  empty: $('rulesEmpty'),
  status: $('rulesStatus'),
  noun: 'rule',
  load: loadRules,
  save: saveRules,
  isComplete: isCompleteRule,
  toValues: ({ type, value, action, group }) => [type, value, action, group],
  getName: rule => rule.value,
  createFields(rule, changed) {
    const type = createSelect(TYPES, rule.type, 'Applies to');
    const value = createInput(rule.value, 'Site or word');
    value.className = 'rule-value';
    const action = createSelect(ACTIONS, rule.action, 'What to do');
    const group = createInput(rule.group, 'Group name', 'Group name');
    group.setAttribute('list', 'groupNames');

    const update = () => {
      // Llevar una palabra a un grupo es cosa de los temas
      const groupOption = action.querySelector('[value="group"]');
      groupOption.hidden = groupOption.disabled = type.value === 'word';
      if (type.value === 'word' && action.value === 'group') action.value = 'never';
      Object.assign(rule, { type: type.value, value: value.value, action: action.value, group: group.value });
      value.placeholder = PLACEHOLDERS[rule.type];
      group.hidden = rule.action !== 'group';
    };
    update();
    for (const field of [type, value, action, group]) {
      field.addEventListener('input', () => {
        update();
        changed();
      });
    }
    return [type, value, action, group];
  }
});

// Guarda lo pendiente de las dos listas
export async function flushRules() {
  await topicEditor.flush();
  await ruleEditor.flush();
}

// Abre una regla nueva, o la que ya exista para ese sitio, lista para completar
export async function startRule(site = '') {
  const draft = { type: 'site', value: site, action: 'group', group: '' };
  const row = await ruleEditor.start(draft, rule => site !== '' && isSameRule(rule, draft));
  const fields = row.querySelectorAll('select, input');
  (site ? fields[2] : fields[1]).focus();
}

async function loadGroupNames() {
  const groups = (await chrome.tabGroups.query({})).filter(group => group.title).sort(compareGroups);
  const names = new Set([...groups.map(group => group.title), ...topicEditor.getRows().map(topic => topic.name.trim()),
    ...ruleEditor.getRows().map(rule => rule.group)].filter(Boolean));
  $('groupNames').replaceChildren(...[...names].map(name => new Option(name, name)));
}

setupRuleSharing({
  getAll: async () => {
    await flushRules();
    return { rules: await loadRules(), topics: await loadTopics() };
  },
  addAll: async ({ rules, topics }) => {
    await flushRules();
    await saveTopics(mergeTopics(await loadTopics(), topics));
    await saveRules(mergeRules(await loadRules(), rules));
    await Promise.all([topicEditor.reload(), ruleEditor.reload()]);
    showStatus('shareStatus', 'Added. Changes apply the next time you organize.');
  },
  describeAction: rule => (rule.action === 'group' ? `${ACTIONS.group} ${rule.group}` : ACTIONS[rule.action]),
  showStatus: (text, isError) => showStatus('shareStatus', text, isError)
});

$('addRuleBtn').addEventListener('click', () => startRule());
$('rulesList').addEventListener('focusin', event => {
  if (event.target.matches('[list]')) loadGroupNames().catch(console.error);
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushRules();
});

// ---------- Agrupamiento ----------

async function loadGrouping() {
  const { savedThreshold, savedMinTabs } = await chrome.storage.sync.get(['savedThreshold', 'savedMinTabs']);
  $('thresholdRange').value = savedThreshold ?? DEFAULT_THRESHOLD;
  $('minTabsSelect').value = savedMinTabs ?? DEFAULT_MIN_TABS;
}

// "change" llega al soltar el control, así que no hace falta agrupar escrituras
async function saveGrouping() {
  try {
    await chrome.storage.sync.set({
      savedThreshold: parseFloat($('thresholdRange').value),
      savedMinTabs: parseInt($('minTabsSelect').value, 10)
    });
    showStatus('groupingStatus', 'Saved.');
  } catch (error) {
    console.error(error);
    showStatus('groupingStatus', 'The change could not be saved. Please try again.', true);
  }
}
$('thresholdRange').addEventListener('change', saveGrouping);
$('minTabsSelect').addEventListener('change', saveGrouping);

// ---------- Modelo ----------

// La casilla solo se puede marcar cuando el modelo está disponible
async function refreshModel() {
  const { status, progress } = await send('getModelState');
  const { useModel = false, modelReady = false } = await chrome.storage.local.get(['useModel', 'modelReady']);
  const ready = status === 'ready' || status === 'local';
  $('useModel').checked = ready && useModel;
  $('useModel').disabled = !ready;
  $('downloadModelBtn').hidden = ready || status === 'downloading';
  // Con la carpeta models/, la copia descargada antes sobra y se puede borrar
  $('deleteModelBtn').hidden = !modelReady;
  $('deleteModelBtn').textContent = status === 'local' ? 'Delete old download' : 'Delete model';
  showStatus('modelStatus', {
    local: 'Included. Runs on your device.',
    ready: 'Downloaded. Runs on your device.',
    downloading: `Downloading… ${progress ?? 0}%. This can take a few minutes. You can close this page, but keep Chrome open.`,
    error: 'Download failed. Check your connection and try again.',
    none: 'Groups by meaning, across languages. Needs a 135 MB download.'
  }[status], status === 'error');
}

async function changeModel(task) {
  try {
    await task();
    await refreshModel();
  } catch (error) {
    console.error(error);
    showStatus('modelStatus', 'That change could not be made. Please try again.', true);
  }
}
$('useModel').addEventListener('change', event =>
  changeModel(() => chrome.storage.local.set({ useModel: event.target.checked })));
$('downloadModelBtn').addEventListener('click', () => changeModel(async () => {
  await chrome.storage.local.set({ useModel: true });
  await send('downloadModel');
}));
$('deleteModelBtn').addEventListener('click', () => changeModel(() => send('deleteModel')));

// ---------- Atajo ----------

async function loadShortcut() {
  const commands = await chrome.commands.getAll();
  $('shortcutDisplay').textContent =
    commands.find(command => command.name === 'organize-tabs-shortcut')?.shortcut || 'Not set';
}
$('configureShortcutBtn').addEventListener('click', () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }));

// ---------- Carga ----------

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync' && changes.rules) ruleEditor.sync(changes.rules.newValue).catch(console.error);
  if (area === 'sync' && changes.topics) topicEditor.sync(changes.topics.newValue).catch(console.error);
  if (changes.modelState || changes.modelReady || changes.useModel) refreshModel().catch(console.error);
});

export async function showSettings() {
  await Promise.all([loadGrouping(), refreshModel(), loadShortcut()]);
}

await ruleEditor.reload();
await topicEditor.reload();
