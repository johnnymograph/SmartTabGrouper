import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileRules, convertLegacyLists, normalizeSite } from '../STG-Extension/rules.js';
import { compareRules, mergeRules, parseRules, serializeRules } from '../STG-Extension/rules-file.js';
import { compareTopics, compileTopics, extractTopics, mergeTopics, parseWords } from '../STG-Extension/topics.js';
import { describeUse, isSleeping, shortAge } from '../STG-Extension/tab-use.js';
import { parseTabs, serializeTabs } from '../STG-Extension/transfer.js';

test('muestra la antigüedad solo en las pestañas sin usar hace una semana', () => {
  const now = Date.now();
  const used = (days, data) => ({ active: false, status: 'complete', lastAccessed: now - days * 86400000 - 1000, ...data });
  const ages = [0, 6, 7, 13, 14, 59, 60, 364, 400].map(days => shortAge(used(days), now));
  assert.deepEqual(ages, ['', '', '7d', '13d', '2w', '8w', '2mo', '12mo', '1y']);
  assert.equal(shortAge(used(30, { active: true }), now), '');
  assert.equal(shortAge({ active: false }, now), '');
  assert.equal(describeUse(used(0), now), 'Last used today');
  assert.equal(describeUse(used(12, { discarded: true }), now), 'Last used 12 days ago · Sleeping');
  assert.equal(describeUse(used(0, { active: true }), now), '');
  assert.equal(isSleeping(used(1, { status: 'unloaded', discarded: false })), true);
});

const site = (value, action, group = '') => ({ type: 'site', value, action, group });
const word = (value, action, group = '') => ({ type: 'word', value, action, group });
const destination = (rules, url, title = '') => {
  const { rule } = compileRules(rules).resolve({ url, title });
  return rule ? rule.group || rule.action : null;
};

test('normaliza las direcciones', () => {
  assert.equal(normalizeSite(' https://www.GitHub.com/Johnny/?tab=1#x '), 'github.com/johnny');
});

test('gana la regla de sitio más concreta, y las de sitio sobre las de palabra', () => {
  const rules = [
    word('github', 'group', 'Palabra'), site('github.com', 'group', 'General'), site('github.com/johnny', 'group', 'Mío')
  ];
  assert.equal(destination(rules, 'https://github.com/johnny/repo'), 'Mío');
  assert.equal(destination(rules, 'https://github.com/johnnyotro'), 'General');
  assert.equal(destination(rules, 'https://blog.test/', 'Guía de github'), 'Palabra');
});

test('una regla vale para subdominios y, sin punto, para cualquier terminación', () => {
  assert.equal(destination([site('whatsapp.com', 'never')], 'https://web.whatsapp.com/'), 'never');
  assert.equal(destination([site('whatsapp.com', 'never')], 'https://notwhatsapp.com/'), null);
  assert.equal(destination([site('romspure', 'group', 'ROMs')], 'https://romspure.cc/a'), 'ROMs');
});

test('convierte las listas antiguas', () => {
  assert.deepEqual(convertLegacyLists('IA: chatgpt, claude', 'youtube'), [
    word('chatgpt', 'group', 'IA'), word('claude', 'group', 'IA'), word('youtube', 'ignore')
  ]);
});

test('las reglas se conservan al copiarlas y leerlas', () => {
  const all = {
    rules: [site('web.whatsapp.com', 'never'), word('youtube', 'ignore')],
    topics: [{ name: '3D', words: ['blender', 'maya'] }, { name: 'Linux', words: [] }]
  };
  assert.deepEqual(parseRules(serializeRules(all)), all);
  assert.deepEqual(parseRules(`\uFEFF${serializeRules(all)}`), all);
});

test('descarta textos y reglas no válidos', () => {
  for (const text of ['', 'hola', '{}', 'null', '[1]']) assert.equal(parseRules(text), null);
  const text = JSON.stringify({
    format: 'smart-tab-grouper/rules',
    version: 1,
    rules: [null, site('a.test', 'borrar'), site('', 'never'), word('x', 'group'), site('a.test', 'never')]
  });
  assert.deepEqual(parseRules(text), { rules: [site('a.test', 'never')], topics: [] });

  const onlyTopics = topics => parseRules(JSON.stringify({ format: 'smart-tab-grouper/rules', version: 1, rules: [], topics }));
  assert.equal(onlyTopics([null, 'x', { name: ' ' }, { words: ['a'] }]), null);
  assert.deepEqual(onlyTopics([{ name: ' Linux ', words: ['bash, zsh', null, 'Bash'] }]).topics, [{ name: 'Linux', words: ['bash', 'zsh'] }]);
});

test('lee como temas las reglas de palabra de un archivo anterior', () => {
  const text = JSON.stringify({
    format: 'smart-tab-grouper/rules',
    version: 1,
    rules: [word('blender', 'group', '3D'), site('a.test', 'never'), word('maya', 'group', '3d'), word('spam', 'never')]
  });
  assert.deepEqual(parseRules(text), {
    rules: [site('a.test', 'never'), word('spam', 'never')], topics: [{ name: '3D', words: ['blender', 'maya'] }]
  });
});

const myTopics = [
  { name: 'Linux', words: ['ubuntu', 'debian', 'arch'] },
  { name: '3D', words: ['blender'] },
  { name: 'Comfy', words: ['ksampler'] },
  { name: 'IA local', words: ['ollama', 'gguf'] }
];

test('cada pestaña va al tema con más palabras, y en un empate al primero', () => {
  const find = compileTopics(myTopics);
  const topicOf = (title, url = 'https://a.test/') => find({ title, url });
  assert.equal(topicOf('Cómo instalar Ubuntu 24.04'), 'Linux');
  assert.equal(topicOf('ComfyUI workflows'), 'Comfy');
  assert.equal(topicOf('Guía', 'https://docs.blender.org/manual'), '3D');
  assert.equal(topicOf('Ollama on Ubuntu'), 'Linux');
  assert.equal(topicOf('Ollama GGUF on Ubuntu'), 'IA local');
  assert.equal(topicOf('Search and architecture'), null); // "arch" solo como palabra completa
  assert.equal(topicOf('Google', 'https://a.test/?q=1%253D&x=ubuntu'), null); // códigos de la URL
  assert.equal(topicOf('Receta de paella'), null);
});

test('las reglas mandan sobre los temas', () => {
  const { resolve } = compileRules([site('b.test', 'group', 'Trabajo'), word('oferta', 'never'), site('c.test', 'ignore')], myTopics);
  const rule = (title, url) => resolve({ title, url }).rule;
  assert.equal(rule('Ubuntu', 'https://b.test/').group, 'Trabajo');
  assert.equal(rule('Oferta: Ubuntu', 'https://a.test/').action, 'never');
  assert.equal(rule('Ubuntu', 'https://c.test/').group, 'Linux');
});

test('une los temas sin perder palabras propias', () => {
  assert.deepEqual(parseWords(' ubuntu, Debian;bash\n, ubuntu'), ['ubuntu', 'Debian', 'bash']);
  const incoming = [{ name: 'linux', words: ['Ubuntu', 'bash'] }, { name: 'ROMs', words: [] }, { name: '3D', words: ['blender'] }];
  const { changes, unchanged } = compareTopics(myTopics, incoming);
  assert.deepEqual(changes, [{ name: 'Linux', words: ['bash'], isNew: false }, { name: 'ROMs', words: [], isNew: true }]);
  assert.equal(unchanged, 1);
  const merged = mergeTopics(myTopics, incoming);
  assert.deepEqual(merged[0], { name: 'Linux', words: ['ubuntu', 'debian', 'arch', 'bash'] });
  assert.equal(merged.length, 5);
  assert.equal(myTopics[0].words.length, 3);
  assert.deepEqual(extractTopics([word('a', 'group', 'X'), word('b', 'never')]), { rules: [word('b', 'never')], topics: [{ name: 'X', words: ['a'] }] });
});

test('al añadir reglas se conservan las propias y se cambian las del mismo sitio', () => {
  const current = [site('a.test', 'never'), word('blender', 'group', '3D'), site('mio.test', 'never')];
  const incoming = [site('A.test', 'group', 'A'), word('blender', 'group', '3D'), site('nuevo.test', 'ignore')];
  const { changes, unchanged } = compareRules(current, incoming);
  assert.deepEqual([changes.length, unchanged], [2, 1]);
  assert.deepEqual(mergeRules(current, incoming), [
    site('A.test', 'group', 'A'), word('blender', 'group', '3D'), site('mio.test', 'never'), site('nuevo.test', 'ignore')
  ]);
});

test('las pestañas copiadas solo pueden ser páginas web', () => {
  const tabs = ['https://a.test/', 'javascript:alert(1)', 'file:///c:/x', 'chrome://settings']
    .map(url => ({ url, title: url, groupId: -1 }));
  assert.deepEqual(parseTabs(serializeTabs(tabs, [])), [
    { group: null, tabs: [{ title: 'https://a.test/', url: 'https://a.test/' }] }
  ]);
});
