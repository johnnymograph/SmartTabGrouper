import { matchesKeyword, normalizeText, parseCustomGroups, parseIgnoredWords, parseSite } from './text-utils.js';
import { compileTopics, extractTopics, mergeTopics } from './topics.js';

/**
 * Regla: { type, value, action, group }
 *   type:   'site' (dominio, con ruta opcional) o 'word' (en el título o la URL)
 *   action: 'group'  -> siempre en el grupo `group` (solo sitios: con palabras es un tema)
 *           'never'  -> nunca se agrupa
 *           'ignore' -> se agrupa por tema, sin contar ese sitio o palabra
 */
export const RULE_ACTIONS = ['group', 'never', 'ignore'];

// "https://www.GitHub.com/johnny/?tab=1" -> "github.com/johnny"
export function normalizeSite(text) {
  return String(text || '').trim().toLowerCase()
    .replace(/^[a-z][a-z\d+.-]*:\/\//, '')
    .replace(/^www\./, '')
    .replace(/[?#].*$/, '')
    .replace(/\/+$/, '');
}

const ruleKey = ({ type, value }) => `${type}:${type === 'site' ? normalizeSite(value) : normalizeText(value).trim()}`;
export const isSameRule = (a, b) => ruleKey(a) === ruleKey(b);

export function isCompleteRule(rule) {
  const value = rule.type === 'site' ? normalizeSite(rule.value) : rule.value.trim();
  return value !== '' && (rule.action !== 'group' || rule.group.trim() !== '');
}

// Un sitio sin punto ("romspure") vale para cualquier terminación: romspure.cc, romspure.com
function matchesSite(url, value) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch (e) {
    return false;
  }
  const [host, ...path] = normalizeSite(value).split('/');
  const tabHost = parsed.host.toLowerCase().replace(/^www\./, '');
  const sameHost = tabHost === host || tabHost.endsWith(`.${host}`) ||
    (!host.includes('.') && parseSite(url).name === host);
  if (!sameHost || host === '') return false;
  if (path.length === 0) return true;
  const prefix = `/${path.join('/')}`;
  const tabPath = parsed.pathname.toLowerCase().replace(/\/+$/, '');
  return tabPath === prefix || tabPath.startsWith(`${prefix}/`);
}

// Gana la dirección más concreta: primero por ruta y luego por dominio
function compareSpecificity(a, b) {
  const measure = ({ value }) => {
    const [host, ...path] = normalizeSite(value).split('/');
    return [path.join('/').length, host.split('.').length, host.length];
  };
  const [x, y] = [measure(a), measure(b)];
  return y[0] - x[0] || y[1] - x[1] || y[2] - x[2];
}

// Prepara las reglas y los temas para consultarlos pestaña por pestaña
export function compileRules(rules, topics = []) {
  const findTopic = compileTopics(topics);
  const complete = rules.filter(isCompleteRule);
  const siteRules = complete.filter(rule => rule.type === 'site').sort(compareSpecificity);
  const wordRules = complete.filter(rule => rule.type === 'word');
  const ignoredWords = wordRules.filter(rule => rule.action === 'ignore').flatMap(rule => parseIgnoredWords(rule.value));
  const siteNames = siteRules
    .filter(rule => rule.action === 'ignore')
    .flatMap(rule => parseIgnoredWords(parseSite(`https://${normalizeSite(rule.value)}`).name));

  return {
    // Nombres que el agrupamiento automático no debe usar
    ignoredTitles: [...ignoredWords, ...siteNames],

    // Mandan las reglas de sitio, luego las de palabra y luego los temas.
    // `rule` es la que decide el destino, si hay alguna
    resolve(tab) {
      const siteRule = siteRules.find(rule => matchesSite(tab.url, rule.value));
      let rule = siteRule && siteRule.action !== 'ignore'
        ? siteRule
        : wordRules.find(item => item.action !== 'ignore' && matchesKeyword(tab, item.value));
      if (!rule) {
        const topic = findTopic(tab);
        if (topic) rule = { action: 'group', group: topic };
      }
      const ignored = siteRule?.action === 'ignore'
        ? [...ignoredWords, ...parseIgnoredWords(parseSite(tab.url).name)]
        : ignoredWords;
      return { rule, siteRule, ignored };
    }
  };
}

// ---------- Guardado ----------

// Convierte las antiguas listas "Forced groups" y "Never group by"
export function convertLegacyLists(customGroups, ignoredWords) {
  return [
    ...parseCustomGroups(customGroups).flatMap(({ title, keywords }) =>
      keywords.map(value => ({ type: 'word', value, action: 'group', group: title }))),
    ...String(ignoredWords || '').split(/[,;\n]+/).map(word => word.trim()).filter(Boolean)
      .map(value => ({ type: 'word', value, action: 'ignore', group: '' }))
  ];
}

// Lee las reglas y los temas, y convierte lo que guardaron las versiones anteriores
async function loadAll() {
  const { rules, topics = [], savedCustomGroups, savedIgnoredWords } =
    await chrome.storage.sync.get(['rules', 'topics', 'savedCustomGroups', 'savedIgnoredWords']);
  const all = rules ?? convertLegacyLists(savedCustomGroups, savedIgnoredWords);
  const converted = extractTopics(all);
  const result = { rules: converted.rules, topics: mergeTopics(topics, converted.topics) };
  if (converted.topics.length > 0 || (!rules && all.length > 0)) {
    try {
      await chrome.storage.sync.set(result); // juntos, para no perder nada a medias
      await chrome.storage.sync.remove(['savedCustomGroups', 'savedIgnoredWords']);
    } catch (e) {
      console.error('No se pudieron guardar las reglas convertidas:', e); // se reintenta al volver a leerlas
    }
  }
  return result;
}

export const loadRules = async () => (await loadAll()).rules;
export const loadTopics = async () => (await loadAll()).topics;

export async function saveTopics(topics) {
  await chrome.storage.sync.set({ topics });
}

export async function saveRules(rules) {
  await chrome.storage.sync.set({ rules });
}

// Añade la regla, o cambia la que ya exista para ese sitio o palabra
export async function upsertRule(rule) {
  const rules = await loadRules();
  const index = rules.findIndex(item => isSameRule(item, rule));
  if (index === -1) rules.push(rule);
  else rules[index] = rule;
  await saveRules(rules);
}
