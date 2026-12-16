// Temas: grupos a los que van las pestañas que contienen su nombre o alguna de sus palabras.
// Tema: { name, words: [] }
// No usan la IA a propósito: al medirlo con títulos reales, el modelo confundía los temas.
import { matchesKeyword, normalizeText } from './text-utils.js';

const keyOf = text => normalizeText(text).trim();
export const isSameTopic = (a, b) => keyOf(a.name) === keyOf(b.name);
export const isCompleteTopic = topic => topic.name.trim() !== '';

function uniqueWords(words) {
  const byKey = new Map();
  for (const word of words.map(item => item.trim())) {
    if (word && !byKey.has(keyOf(word))) byKey.set(keyOf(word), word);
  }
  return [...byKey.values()];
}

// "ubuntu, debian" -> ['ubuntu', 'debian']
export const parseWords = text => uniqueWords(String(text || '').split(/[,;\n]+/));

// Sin los parámetros de la URL: sus códigos darían coincidencias falsas con palabras cortas, como "3D"
function addressOf(url) {
  try {
    const { host, pathname } = new URL(url);
    return host + pathname;
  } catch (e) {
    return '';
  }
}

// Devuelve una función que da el nombre del tema de una pestaña, o null.
// Gana el tema con más palabras encontradas; si empatan, el primero de la lista.
export function compileTopics(topics) {
  const compiled = topics.filter(isCompleteTopic)
    .map(({ name, words }) => ({ name: name.trim(), words: uniqueWords([name, ...words]) }));
  return ({ title, url }) => {
    const page = { title, url: addressOf(url) };
    let best = null;
    let most = 0;
    for (const { name, words } of compiled) {
      const count = words.filter(word => matchesKeyword(page, word)).length;
      if (count > most) [best, most] = [name, count];
    }
    return best;
  };
}

// Las reglas "palabra -> siempre en un grupo" pasan a ser temas, para no tener lo mismo en dos sitios
export function extractTopics(rules) {
  const isTopicRule = rule => rule.type === 'word' && rule.action === 'group';
  const topics = rules.filter(isTopicRule).map(({ value, group }) => ({ name: group.trim(), words: [value] }));
  return { rules: rules.filter(rule => !isTopicRule(rule)), topics: mergeTopics([], topics) };
}

// Qué añaden los temas recibidos. changes: [{ name, words, isNew }], solo con las palabras nuevas
export function compareTopics(current, incoming) {
  const changes = incoming.map(topic => {
    const own = current.find(item => isSameTopic(item, topic));
    const known = new Set([topic.name, ...(own?.words ?? [])].map(keyOf));
    return {
      name: own?.name ?? topic.name,
      words: uniqueWords(topic.words).filter(word => !known.has(keyOf(word))),
      isNew: !own
    };
  }).filter(({ words, isNew }) => isNew || words.length > 0);
  return { changes, unchanged: incoming.length - changes.length };
}

// Los temas propios se conservan y reciben las palabras que les falten
export function mergeTopics(current, incoming) {
  const merged = current.map(({ name, words }) => ({ name, words: [...words] }));
  for (const topic of incoming) {
    for (const { name, words, isNew } of compareTopics(merged, [topic]).changes) {
      if (isNew) merged.push({ name, words });
      else merged.find(item => isSameTopic(item, topic)).words.push(...words);
    }
  }
  return merged;
}
