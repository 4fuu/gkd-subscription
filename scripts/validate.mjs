import fs from 'node:fs/promises';
import path from 'node:path';
import JSON5 from 'json5';
import { Selector, SelectorCompileResult, SelectorTypeResult, createDefaultSelectorTypeModel } from '@gkd-kit/selector';
import { CATEGORIES, asArray } from './lib/merge.mjs';

const root = path.resolve(import.meta.dirname, '..');
const errors = [];
const fail = (message) => errors.push(message);

function normalizeIntList(value) {
  return asArray(value)
    .map((entry) => Number(entry))
    .filter((entry) => Number.isInteger(entry));
}

function selectorStrings(rule) {
  if (typeof rule === 'string') return [rule];
  if (Array.isArray(rule)) return rule.map(String);
  if (!rule || typeof rule !== 'object') return [];
  return ['matches', 'anyMatches', 'excludeMatches', 'excludeAllMatches'].flatMap((field) =>
    asArray(rule[field]).map(String),
  );
}

function ruleSignature(rule) {
  const normalized = typeof rule === 'string' ? { matches: [rule] } : Array.isArray(rule) ? { matches: rule } : rule ?? {};
  const fields = {};
  for (const field of ['matches', 'anyMatches', 'excludeMatches', 'excludeAllMatches']) {
    const values = [...new Set(asArray(normalized[field]).map((value) => String(value).trim()).filter(Boolean))].sort();
    if (values.length) fields[field] = values;
  }
  return JSON.stringify(fields);
}

const subscription = JSON5.parse(await fs.readFile(path.join(root, 'gkd.json5'), 'utf8'));
const versionFile = JSON5.parse(await fs.readFile(path.join(root, 'gkd.version.json5'), 'utf8'));

if (subscription.id !== versionFile.id) fail(`version id mismatch: ${subscription.id} != ${versionFile.id}`);
if (subscription.version !== versionFile.version) fail(`version mismatch: ${subscription.version} != ${versionFile.version}`);
if (!Number.isInteger(subscription.version) || subscription.version < 1) fail('version must be a positive integer');

const categories = subscription.categories ?? [];
if (categories.length !== CATEGORIES.length) fail(`expected ${CATEGORIES.length} categories, got ${categories.length}`);
const categoryKeys = new Set(categories.map((category) => category.key));
const categoryNames = new Set(categories.map((category) => category.name));
if (categoryKeys.size !== categories.length) fail('duplicate category keys');
if (categoryNames.size !== categories.length) fail('duplicate category names');
for (const category of CATEGORIES) {
  const actual = categories.find((entry) => entry.key === category.key);
  if (!actual || actual.name !== category.name) fail(`category ${category.key} should be ${category.name}`);
}

const model = createDefaultSelectorTypeModel();
const selectorCache = new Map();
let selectorCount = 0;

function validateSelector(source, location) {
  selectorCount++;
  if (selectorCache.has(source)) {
    const cached = selectorCache.get(source);
    if (cached) fail(`${location}: invalid selector ${source}: ${cached}`);
    return;
  }
  let message = null;
  try {
    const compiled = Selector.compile(source);
    if (!(compiled instanceof SelectorCompileResult.Success)) {
      message = String(compiled.error?.message ?? compiled.error);
    } else {
      const typed = compiled.value.validateType(model);
      if (!(typed instanceof SelectorTypeResult.Success)) {
        message = String(typed.error?.message ?? typed.error);
      }
    }
  } catch (error) {
    message = String(error);
  }
  selectorCache.set(source, message);
  if (message) fail(`${location}: invalid selector ${source}: ${message}`);
}

function checkGroupReferences(group, rules, groupByKey, location) {
  const ownKeys = new Set(rules.map((rule) => rule?.key).filter(Number.isInteger));
  const allowedKeys = new Set(ownKeys);
  for (const scopeKey of normalizeIntList(group.scopeKeys)) {
    const target = groupByKey.get(scopeKey);
    if (!target) {
      fail(`${location}: scopeKeys points to missing group key ${scopeKey}`);
      continue;
    }
    for (const rule of target.rules ?? []) {
      const normalized = normalizeRule(rule);
      if (Number.isInteger(normalized.key)) allowedKeys.add(normalized.key);
    }
  }
  for (const rule of rules) {
    if (!rule || typeof rule !== 'object' || Array.isArray(rule)) continue;
    for (const preKey of normalizeIntList(rule.preKeys)) {
      if (!allowedKeys.has(preKey)) fail(`${location}: preKeys points to missing rule key ${preKey}`);
    }
    for (const field of ['actionCdKey', 'actionMaximumKey']) {
      if (rule[field] != null && !allowedKeys.has(rule[field])) {
        fail(`${location}: ${field} points to missing rule key ${rule[field]}`);
      }
    }
  }
  for (const field of ['actionCdKey', 'actionMaximumKey']) {
    if (group[field] != null && !ownKeys.has(group[field])) {
      fail(`${location}: ${field} points to missing rule key ${group[field]}`);
    }
  }
}

function normalizeRule(rule) {
  if (typeof rule === 'string') return { matches: [rule] };
  if (Array.isArray(rule)) return { matches: rule };
  return rule ?? {};
}

const appIds = new Set();
let groupCount = 0;
let appRuleCount = 0;
let duplicateSelectorOccurrences = 0;

for (const app of subscription.apps ?? []) {
  if (!app.id) fail('app without id');
  if (appIds.has(app.id)) fail(`duplicate app id ${app.id}`);
  appIds.add(app.id);
  if (!app.name) fail(`app ${app.id} has no name`);
  if (!Array.isArray(app.groups) || app.groups.length === 0) {
    fail(`app ${app.id} has no groups`);
    continue;
  }
  const groupKeys = new Set();
  const groupNames = new Set();
  const appSelectors = new Map();
  const appGroupByKey = new Map(app.groups.map((group) => [group.key, group]));
  for (const group of app.groups) {
    const location = `${app.id} / ${group.name}`;
    groupCount++;
    appRuleCount += group.rules?.length ?? 0;
    if (!Number.isInteger(group.key)) fail(`${location}: missing key`);
    if (groupKeys.has(group.key)) fail(`${location}: duplicate group key ${group.key}`);
    groupKeys.add(group.key);
    if (groupNames.has(group.name)) fail(`${location}: duplicate group name`);
    groupNames.add(group.name);
    if (!CATEGORIES.some((category) => group.name.startsWith(category.name))) {
      fail(`${location}: group name does not match a category prefix`);
    }
    if (!Array.isArray(group.rules) || group.rules.length === 0) {
      fail(`${location}: empty rules`);
      continue;
    }
    const ruleKeys = new Set();
    for (const rawRule of group.rules) {
      const rule = normalizeRule(rawRule);
      if (Number.isInteger(rule.key)) {
        if (ruleKeys.has(rule.key)) fail(`${location}: duplicate rule key ${rule.key}`);
        ruleKeys.add(rule.key);
      }
      const selectors = selectorStrings(rawRule);
      if (selectors.length === 0) fail(`${location}: rule without selector`);
      for (const source of selectors) validateSelector(source, location);
      const signature = ruleSignature(rawRule);
      if (appSelectors.has(signature)) duplicateSelectorOccurrences++;
      else appSelectors.set(signature, location);
    }
    checkGroupReferences(group, group.rules.map(normalizeRule), appGroupByKey, location);
  }
  const keys = app.groups.map((group) => group.key).sort((a, b) => a - b);
  if (keys.some((key, index) => key !== index)) fail(`app ${app.id}: group keys are not sequential`);
}

const globalKeys = new Set();
const globalNames = new Set();
const globalSelectors = new Map();
const globalGroupByKey = new Map((subscription.globalGroups ?? []).map((group) => [group.key, group]));
for (const group of subscription.globalGroups ?? []) {
  const location = `global / ${group.name}`;
  if (!Number.isInteger(group.key)) fail(`${location}: missing key`);
  if (globalKeys.has(group.key)) fail(`${location}: duplicate global key ${group.key}`);
  globalKeys.add(group.key);
  if (globalNames.has(group.name)) fail(`${location}: duplicate global group name`);
  globalNames.add(group.name);
  if (!Array.isArray(group.rules) || group.rules.length === 0) {
    fail(`${location}: empty rules`);
    continue;
  }
  const ruleKeys = new Set();
  for (const rawRule of group.rules) {
    const rule = normalizeRule(rawRule);
    if (Number.isInteger(rule.key)) {
      if (ruleKeys.has(rule.key)) fail(`${location}: duplicate rule key ${rule.key}`);
      ruleKeys.add(rule.key);
    }
    const selectors = selectorStrings(rawRule);
    if (selectors.length === 0) fail(`${location}: rule without selector`);
    for (const source of selectors) validateSelector(source, location);
    const signature = ruleSignature(rawRule);
    if (globalSelectors.has(signature)) duplicateSelectorOccurrences++;
    else globalSelectors.set(signature, location);
  }
  checkGroupReferences(group, group.rules.map(normalizeRule), globalGroupByKey, location);
}
const globalKeyList = [...globalKeys].sort((a, b) => a - b);
if (globalKeyList.some((key, index) => key !== index)) fail('global group keys are not sequential');

if (errors.length) {
  console.error(`Validation failed with ${errors.length} error(s):`);
  for (const error of errors.slice(0, 100)) console.error(`- ${error}`);
  process.exit(1);
}

console.log(
  `Validation passed: ${subscription.apps.length} apps, ${groupCount} groups, ${appRuleCount} app rules, ` +
    `${subscription.globalGroups.length} global groups, ${selectorCount} selectors checked (${selectorCache.size} unique), ` +
    `${duplicateSelectorOccurrences} intentional cross-group duplicate selector occurrences kept`,
);
