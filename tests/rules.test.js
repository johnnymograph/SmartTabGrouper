import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileRules, convertLegacyLists, normalizeSite } from '../STG-Extension/rules.js';
import { compareRules, mergeRules, parseRules, serializeRules } from '../STG-Extension/rules-file.js';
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
  const rules = [site('web.whatsapp.com', 'never'), word('blender', 'group', '3D')];
  assert.deepEqual(parseRules(serializeRules(rules)), rules);
  assert.deepEqual(parseRules(`\uFEFF${serializeRules(rules)}`), rules);
});

test('descarta textos y reglas no válidos', () => {
  for (const text of ['', 'hola', '{}', 'null', '[1]']) assert.equal(parseRules(text), null);
  const text = JSON.stringify({
    format: 'smart-tab-grouper/rules',
    version: 1,
    rules: [null, site('a.test', 'borrar'), site('', 'never'), word('x', 'group'), site('a.test', 'never')]
  });
  assert.deepEqual(parseRules(text), [site('a.test', 'never')]);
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
