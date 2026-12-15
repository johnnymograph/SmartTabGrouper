// Palabras vacías, ya sin tildes ni mayúsculas (los tokens se normalizan antes de comparar)
export const STOP_WORDS = new Set((
  // Español
  'el la los las un una unos unas lo le les se es son ser era fue hay ha he han no ni si ya y o u a al de del en ' +
  'por para con sin sobre entre desde hasta que como cual quien donde cuando cuanto porque pero mas muy tan su sus mi mis tu tus te me nos ' +
  'este esta estos estas ese esa eso esto todo toda todos todas otro otra mejor mejores nuevo nueva gratis hacer ' +
  // Inglés
  'the and for with from to in on at by an of as is it be or we us do if so up not are was has have had vs that this these those ' +
  'how what when where which who why your you yours my mine our ours their theirs his her its can will just get all out new free best ' +
  'about into more most than then them they does did using use ' +
  // Términos genéricos de páginas y URLs
  'watch video download google www http https com org net html htm php asp aspx jsp index main home page pages ' +
  'question questions article articles post posts blog news wiki status view category tag tags search login'
).split(' '));

// Segundos niveles habituales en dominios de país (example.com.mx, example.co.uk)
const SECOND_LEVEL_LABELS = new Set(['com', 'co', 'org', 'net', 'gob', 'gov', 'edu', 'ac', 'or', 'ne']);

const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' });

export function normalizeText(text) {
  return String(text || '').normalize('NFD').replace(/\p{M}/gu, '').normalize('NFC').toLowerCase();
}

export const groupName = group => group.title || 'Unnamed group';

// Orden alfabético de grupos, con los números por su valor: "Grupo 2" antes que "Grupo 10"
export function compareGroups(a, b) {
  return groupName(a).localeCompare(groupName(b), undefined, { sensitivity: 'accent', numeric: true });
}

// Une singular y plural sencillos: "recetas" -> "receta", "hooks" -> "hook"
function stem(word) {
  return word.length > 3 && /[^sui]s$/.test(word) ? word.slice(0, -1) : word;
}

// Identificadores de URL del tipo "a8f3c91b27" o "dqw4w9wgxcq"
function looksLikeId(word) {
  return word.length >= 9 && /\d/.test(word) && /[a-z]/.test(word);
}

// Devuelve Map<token normalizado, palabra original>
export function tokenize(text) {
  const tokens = new Map();
  // NFC: las tildes sueltas partirían la palabra
  for (const { segment, isWordLike } of segmenter.segment(String(text || '').normalize('NFC'))) {
    if (!isWordLike) continue;
    for (const raw of segment.split(/[._:'’]+/)) {
      const word = normalizeText(raw);
      if (word.length < 2 || /^\p{N}+$/u.test(word) || looksLikeId(word) || STOP_WORDS.has(word)) continue;
      const key = stem(word);
      if (!tokens.has(key)) tokens.set(key, raw);
    }
  }
  return tokens;
}

function safeDecode(text) {
  try {
    return decodeURIComponent(text);
  } catch (e) {
    return text;
  }
}

// Separa la URL en host, dominio principal, nombre del sitio y subdominio
export function parseSite(urlString) {
  try {
    const url = new URL(urlString);
    const host = url.host.replace(/^www\./, '');
    const labels = url.hostname.replace(/^www\./, '').split('.');
    if (labels.length < 2 || /^[\d.]+$/.test(url.hostname) || url.hostname.startsWith('[')) {
      return { host, domain: host, name: host, subdomain: '' };
    }
    const tld = labels[labels.length - 1];
    const suffixLength =
      labels.length > 2 && tld.length === 2 && SECOND_LEVEL_LABELS.has(labels[labels.length - 2]) ? 2 : 1;
    const nameIndex = labels.length - suffixLength - 1;
    return {
      host,
      domain: labels.slice(nameIndex).join('.'),
      name: labels[nameIndex],
      subdomain: labels.slice(0, nameIndex).join('.')
    };
  } catch (e) {
    return { host: '', domain: '', name: '', subdomain: '' };
  }
}

const compact = text => normalizeText(text).replace(/[^\p{L}\p{N}]/gu, '');
const TITLE_SEPARATOR = /\s+[-–—·•:]\s+|\s*\|\s*/;

// Palabras que no deben formar ni nombrar grupos, separadas por comas o saltos de línea
export function parseIgnoredWords(text) {
  return String(text || '').split(/[,;\n]+/).map(word => word.trim()).filter(word => compact(word)).map(word => {
    // Reconoce la palabra con o sin tildes, y su plural sencillo
    const letters = [...word.normalize('NFD').replace(/\p{M}/gu, '')]
      .map(char => `${char.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}\\p{M}*`)
      .join('');
    return {
      key: compact(word),
      pattern: new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${letters}(?:e?s)?(?![\\p{L}\\p{M}\\p{N}])`, 'giu')
    };
  });
}

export function isIgnoredTitle(title, ignoredWords) {
  return ignoredWords.some(({ key }) => key === compact(title));
}

function removeIgnored(text, ignoredWords) {
  const decomposed = String(text || '').normalize('NFD');
  return ignoredWords.reduce((result, { pattern }) => result.replace(pattern, ' '), decomposed)
    .normalize('NFC').replace(/\s+/g, ' ').trim();
}

// "youtube" ignora youtube.com; "gmail" ignora mail.google.com por el final de su título
function isIgnoredSite(tab, site, ignoredWords) {
  const names = [site.name, site.domain, site.host, site.name + site.subdomain];
  names.push(String(tab.title || '').split(TITLE_SEPARATOR).pop());
  return names.some(name => isIgnoredTitle(name, ignoredWords));
}

// Convierte una pestaña en los datos que usa el agrupamiento
export function describeTab(tab, ignoredWords = []) {
  const site = parseSite(tab.url);
  const ignoredSite = isIgnoredSite(tab, site, ignoredWords);
  const title = removeIgnored(tab.title, ignoredWords);
  const siteName = compact(site.name);
  const tokens = new Map(); // token -> { weight, word, isSite }
  const add = (words, weight, isSite) => {
    for (const [key, word] of words) {
      if (!tokens.has(key)) tokens.set(key, { weight, word, isSite });
    }
  };

  // El nombre del sitio ("... - Stack Overflow") se marca aparte: entre pestañas
  // del mismo dominio no aporta información sobre el tema
  let siteLabel = '';
  const siteSegments = [];
  for (const segment of title.split(TITLE_SEPARATOR)) {
    if (siteName && compact(segment) === siteName) {
      siteLabel = segment.trim();
      siteSegments.push(segment);
    } else {
      add(tokenize(segment), 1, false);
    }
  }
  if (!ignoredSite) {
    siteSegments.forEach(segment => add(tokenize(segment), 1, true));
    add(tokenize(site.name), 0.5, true);
  }

  try {
    const path = safeDecode(new URL(tab.url).pathname).replace(/[-_/+.]/g, ' ');
    add(tokenize(removeIgnored(path, ignoredWords)), 0.5, false);
  } catch (e) {}

  return {
    tabId: tab.id,
    openerTabId: tab.openerTabId,
    title: title.replace(/^[\s\-–—·•:|]+|[\s\-–—·•:|]+$/g, ''),
    url: tab.url || '',
    site,
    ignoredSite,
    siteLabel,
    tokens
  };
}

/**
 * Formato de los grupos fijos:
 *   "ai, blender"                  -> un grupo por palabra
 *   "IA: chatgpt, claude, gemini"  -> un grupo con varias palabras
 * Los grupos con nombre se separan con salto de línea o punto y coma.
 */
export function parseCustomGroups(text) {
  const groups = new Map();
  const add = (title, keywords) => {
    const key = normalizeText(title);
    if (!groups.has(key)) groups.set(key, { title, keywords: [] });
    groups.get(key).keywords.push(...keywords);
  };
  const splitWords = list => list.split(',').map(word => word.trim()).filter(Boolean);

  for (const line of String(text || '').split(/[\n;]+/)) {
    const named = line.match(/^\s*([^:,]+?)\s*:(?![\d/])(.*)$/);
    if (named) {
      const keywords = splitWords(named[2]);
      if (keywords.length > 0) add(named[1], keywords);
    } else {
      splitWords(line).forEach(word => add(capitalize(word), [word]));
    }
  }
  return [...groups.values()];
}

// Busca la palabra completa. A partir de 5 letras admite terminaciones ("minimalis" -> "minimalista")
export function matchesKeyword(tab, keyword) {
  const word = normalizeText(keyword).trim();
  if (!word) return false;
  const text = normalizeText(`${tab.title || ''} ${safeDecode(tab.url || '')}`);
  // Estos idiomas no separan las palabras con espacios
  if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u.test(word)) {
    return text.includes(word);
  }
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const ending = word.length >= 5 ? '' : 's?(?![\\p{L}\\p{N}])';
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}${ending}`, 'u').test(text);
}

function capitalize(word) {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

function siteTitle(tabs) {
  const { site } = tabs[0];
  const sameHost = tabs.every(tab => tab.site.host === site.host);
  const label = tabs.find(tab => tab.siteLabel)?.siteLabel || capitalize(site.name);
  // "Google Docs", pero no "Wikipedia Es"
  return sameHost && /^[a-z]{4,}$/.test(site.subdomain) ? `${label} ${capitalize(site.subdomain)}` : label;
}

const isSameDomain = tabs =>
  tabs.every(tab => tab.site.domain === tabs[0].site.domain && !tab.ignoredSite);

// Palabras que comparte al menos la mitad del grupo, de más a menos representativa
function findSharedWords(tabs) {
  const sameDomain = isSameDomain(tabs);
  const stats = new Map();
  for (const tab of tabs) {
    let position = 0;
    for (const [key, { weight, word, isSite }] of tab.tokens) {
      position++;
      if (sameDomain && isSite) continue;
      const entry = stats.get(key) || { key, count: 0, weight: 0, position: 0, word };
      entry.count++;
      entry.weight += weight;
      entry.position += position;
      stats.set(key, entry);
    }
  }

  return [...stats.values()]
    .filter(entry => entry.count >= 2 && entry.count >= tabs.length / 2)
    // En los empates gana la palabra que aparece antes en los títulos
    .sort((a, b) => b.weight - a.weight || a.position / a.count - b.position / b.count || (a.key < b.key ? -1 : 1));
}

// Palabras de los títulos entre las que el modelo puede elegir un nombre.
// Vacío si el grupo ya tiene un nombre claro.
export function getTitleOptions(tabs) {
  if (isSameDomain(tabs) || findSharedWords(tabs).length > 0) return [];
  const words = new Map();
  for (const tab of tabs) {
    for (const [key, { weight, word, isSite }] of tab.tokens) {
      if (weight === 1 && !isSite && !words.has(key)) words.set(key, capitalize(word));
    }
  }
  return [...words.values()];
}

// Nombre del grupo: la palabra que más pestañas comparten, el sitio o la sugerencia del modelo
export function generateConceptTitle(tabs, usedTitles = new Set(), suggestions = [], ignoredWords = []) {
  const sameDomain = isSameDomain(tabs);
  const shared = findSharedWords(tabs);
  const words = shared.map(entry => capitalize(entry.word));

  // En un mismo sitio, la palabra solo describe el grupo si la tienen todas las pestañas
  const siteFirst = sameDomain && shared[0]?.count !== tabs.length;
  let candidates = siteFirst ? [siteTitle(tabs), ...words] : [...words];
  if (sameDomain && !siteFirst) candidates.push(siteTitle(tabs));
  candidates.push(...suggestions);

  const firstTitle = tabs[0].title.split(/\s+[-|–—:]\s+/)[0].trim();
  if (firstTitle) candidates.push(firstTitle.length > 18 ? firstTitle.slice(0, 16) + '...' : firstTitle);
  candidates = candidates.filter(title => !isIgnoredTitle(title, ignoredWords));
  if (candidates.length === 0) candidates.push('Misc');

  const free = candidates.find(title => !usedTitles.has(normalizeText(title)));
  if (free) return free;
  let suffix = 2;
  while (usedTitles.has(normalizeText(`${candidates[0]} ${suffix}`))) suffix++;
  return `${candidates[0]} ${suffix}`;
}
