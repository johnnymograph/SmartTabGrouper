// Texto con el que las reglas y los temas pasan a otro perfil (portapapeles) o a un archivo
import { isCompleteRule, isSameRule, normalizeSite, RULE_ACTIONS } from './rules.js';
import { extractTopics, isCompleteTopic, mergeTopics, parseWords } from './topics.js';

const FORMAT = 'smart-tab-grouper/rules';
const VERSION = 1;
const MAX_RULES = 500;
const MAX_TOPICS = 100;
const MAX_WORDS = 100;

export function serializeRules({ rules, topics }) {
  const clean = rules.map(({ type, value, action, group }) => ({ type, value, action, group }));
  const cleanTopics = topics.map(({ name, words }) => ({ name, words }));
  return JSON.stringify({ format: FORMAT, version: VERSION, topics: cleanTopics, rules: clean }, null, 2);
}

function parseTopics(items) {
  if (!Array.isArray(items)) return [];
  const topics = items.slice(0, MAX_TOPICS).map(item => ({
    name: String(item?.name ?? '').trim().slice(0, 100),
    words: (Array.isArray(item?.words) ? item.words : []).slice(0, MAX_WORDS)
      .flatMap(word => parseWords(String(word ?? '').slice(0, 200)))
  }));
  return mergeTopics([], topics.filter(isCompleteTopic));
}

// Devuelve { rules, topics }, o null si el texto no contiene ninguno. Puede venir de cualquier sitio: se revisa todo
export function parseRules(text) {
  let data;
  try {
    data = JSON.parse(String(text).replace(/^﻿/, ''));
  } catch (e) {
    return null;
  }
  if (data?.format !== FORMAT || data.version !== VERSION || !Array.isArray(data.rules)) return null;

  const rules = [];
  for (const item of data.rules.slice(0, MAX_RULES)) {
    if (!['site', 'word'].includes(item?.type) || !RULE_ACTIONS.includes(item.action)) continue;
    const value = String(item.value ?? '').trim().slice(0, 200);
    const rule = {
      type: item.type,
      value: item.type === 'site' ? normalizeSite(value) : value,
      action: item.action,
      group: item.action === 'group' ? String(item.group ?? '').trim().slice(0, 100) : ''
    };
    if (isCompleteRule(rule) && !rules.some(other => isSameRule(other, rule))) rules.push(rule);
  }
  // Los archivos de versiones anteriores traen los temas como reglas de palabra
  const converted = extractTopics(rules);
  const topics = mergeTopics(parseTopics(data.topics), converted.topics);
  return converted.rules.length + topics.length > 0 ? { rules: converted.rules, topics } : null;
}

const sameResult = (a, b) => a.action === b.action && (a.action !== 'group' || a.group.trim() === b.group.trim());

// Compara las reglas recibidas con las actuales. changes: [{ rule, replaces }]
export function compareRules(current, incoming) {
  const changes = incoming
    .map(rule => ({ rule, replaces: current.find(item => isSameRule(item, rule)) ?? null }))
    .filter(({ rule, replaces }) => !replaces || !sameResult(rule, replaces));
  return { changes, unchanged: incoming.length - changes.length };
}

// Las reglas propias que no están en las recibidas se conservan
export function mergeRules(current, incoming) {
  const { changes } = compareRules(current, incoming);
  const merged = current.map(item => changes.find(({ replaces }) => replaces === item)?.rule ?? item);
  return [...merged, ...changes.filter(({ replaces }) => !replaces).map(({ rule }) => rule)];
}
