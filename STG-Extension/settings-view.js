// Vista de ajustes del tablero: reglas, agrupamiento, modelo y atajo
import { send } from './messages.js';
import { mergeRules } from './rules-file.js';
import { setupRuleSharing } from './rules-share-view.js';
import { isCompleteRule, isSameRule, loadRules, saveRules } from './rules.js';
import { DEFAULT_MIN_TABS, DEFAULT_THRESHOLD } from './settings.js';
import { compareGroups } from './text-utils.js';

const $ = id => document.getElementById(id);
const SAVE_DELAY_MS = 400;

const TYPES = { site: 'Site', word: 'Word' };
const ACTIONS = {
  group: 'Always group in',
  never: 'Never group',
  ignore: 'Group by topic, ignore the name'
};
const PLACEHOLDERS = { site: 'web.whatsapp.com', word: 'blender' };

function showStatus(id, text, isError = false) {
  $(id).textContent = text;
  $(id).classList.toggle('error', isError);
}

// ---------- Reglas ----------

let rows = [];        // incluye las reglas a medio escribir, que no se guardan
let savedRules = '';  // última versión guardada, para distinguir los cambios de otra ventana
let saveTimer = null;

// Chrome devuelve las propiedades en otro orden, así que se comparan los valores
const serialize = rules => JSON.stringify(rules.map(({ type, value, action, group }) => [type, value, action, group]));

function showRuleStatus(text = '') {
  const incomplete = rows.filter(rule => !isCompleteRule(rule)).length;
  if (incomplete > 0) {
    text = `${incomplete} incomplete ${incomplete === 1 ? 'rule is' : 'rules are'} not saved yet.`;
  }
  showStatus('rulesStatus', text);
}

// Agrupa los cambios seguidos: storage.sync limita las escrituras por minuto
export async function flushRules() {
  if (saveTimer === null) return;
  clearTimeout(saveTimer);
  saveTimer = null;
  const previous = savedRules;
  const complete = rows.filter(isCompleteRule);
  savedRules = serialize(complete);
  try {
    await saveRules(complete);
    showRuleStatus('Saved. Rules apply the next time you organize.');
  } catch (error) {
    savedRules = previous;
    console.error(error);
    showStatus('rulesStatus', 'The rules could not be saved. If you have many, delete some and try again.', true);
  }
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushRules, SAVE_DELAY_MS);
}

function createSelect(options, value, label) {
  const select = document.createElement('select');
  for (const [key, text] of Object.entries(options)) select.add(new Option(text, key));
  select.value = value;
  select.setAttribute('aria-label', label);
  return select;
}

function createInput(value, label) {
  const input = document.createElement('input');
  input.type = 'text';
  input.value = value;
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.setAttribute('aria-label', label);
  return input;
}

function createRow(rule) {
  const row = document.createElement('li');
  row.className = 'rule';

  const type = createSelect(TYPES, rule.type, 'Applies to');
  const value = createInput(rule.value, 'Site or word');
  value.className = 'rule-value';
  const action = createSelect(ACTIONS, rule.action, 'What to do');
  const group = createInput(rule.group, 'Group name');
  group.placeholder = 'Group name';
  group.setAttribute('list', 'groupNames');
  const remove = document.createElement('button');
  remove.textContent = 'Delete';
  remove.setAttribute('aria-label', `Delete rule for ${rule.value || 'new rule'}`);

  const update = () => {
    Object.assign(rule, { type: type.value, value: value.value, action: action.value, group: group.value });
    value.placeholder = PLACEHOLDERS[rule.type];
    group.hidden = rule.action !== 'group';
  };
  update();
  for (const field of [type, value, action, group]) {
    field.addEventListener('input', () => {
      update();
      showRuleStatus();
      scheduleSave();
    });
  }
  remove.addEventListener('click', () => {
    rows = rows.filter(item => item !== rule);
    row.remove();
    $('rulesEmpty').hidden = rows.length > 0;
    showRuleStatus();
    scheduleSave();
    $('addRuleBtn').focus();
  });

  row.append(type, value, action, group, remove);
  return row;
}

function renderRules() {
  $('rulesList').replaceChildren(...rows.map(createRow));
  $('rulesEmpty').hidden = rows.length > 0;
}

async function reloadRules() {
  const rules = await loadRules();
  savedRules = serialize(rules);
  rows = [...rules, ...rows.filter(rule => !isCompleteRule(rule))];
  renderRules();
  showRuleStatus();
}

// Abre una regla nueva, o la que ya exista para ese sitio, lista para completar
export async function startRule(site = '') {
  await flushRules();
  await reloadRules();
  const draft = { type: 'site', value: site, action: 'group', group: '' };
  let index = site ? rows.findIndex(rule => isSameRule(rule, draft)) : -1;
  if (index === -1) {
    rows.push(draft);
    index = rows.length - 1;
    renderRules();
    showRuleStatus();
  }
  const fields = $('rulesList').children[index].querySelectorAll('select, input');
  (site ? fields[2] : fields[1]).focus();
  $('rulesList').children[index].scrollIntoView({ block: 'nearest' });
}

async function loadGroupNames() {
  const groups = (await chrome.tabGroups.query({})).filter(group => group.title).sort(compareGroups);
  const names = new Set([...groups.map(group => group.title), ...rows.map(rule => rule.group).filter(Boolean)]);
  $('groupNames').replaceChildren(...[...names].map(name => new Option(name, name)));
}

setupRuleSharing({
  getRules: async () => {
    await flushRules();
    return loadRules();
  },
  addRules: async incoming => {
    await flushRules();
    await saveRules(mergeRules(await loadRules(), incoming));
    await reloadRules();
    showRuleStatus('Rules added. They apply the next time you organize.');
  },
  describeAction: rule => (rule.action === 'group' ? `${ACTIONS.group} ${rule.group}` : ACTIONS[rule.action]),
  showStatus: (text, isError) => showStatus('rulesStatus', text, isError)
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
  if (area === 'sync' && changes.rules && serialize(changes.rules.newValue ?? []) !== savedRules) {
    reloadRules().catch(console.error);
  }
  if (changes.modelState || changes.modelReady || changes.useModel) refreshModel().catch(console.error);
});

export async function showSettings() {
  await Promise.all([loadGrouping(), refreshModel(), loadShortcut()]);
}

await reloadRules();
