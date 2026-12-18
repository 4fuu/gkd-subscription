export const CATEGORIES = [
  { key: 0, name: '开屏广告', enable: true },
  { key: 1, name: '青少年模式', enable: false },
  { key: 2, name: '更新提示', enable: false },
  { key: 3, name: '评价提示', enable: false },
  { key: 4, name: '通知提示', enable: false },
  { key: 5, name: '权限提示', enable: false },
  { key: 6, name: '局部广告', enable: false },
  { key: 7, name: '全屏广告', enable: false },
  { key: 8, name: '分段广告', enable: false },
  { key: 9, name: '功能类', enable: false },
  { key: 10, name: '其他', enable: false },
];

const SELECTOR_FIELDS = ['matches', 'anyMatches', 'excludeMatches', 'excludeAllMatches'];
const RULE_BEHAVIOR_FIELDS = [
  'action',
  'position',
  'swipeArg',
  'activityIds',
  'excludeActivityIds',
  'actionCd',
  'actionDelay',
  'actionMaximum',
  'fastQuery',
  'forcedTime',
  'matchDelay',
  'matchTime',
  'matchRoot',
  'priorityTime',
  'priorityActionMaximum',
  'resetMatch',
  'versionCode',
  'versionName',
];

export function asArray(value) {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

function asIntegerList(value) {
  return asArray(value)
    .map((value) => Number(value))
    .filter((value) => Number.isInteger(value));
}

function normalizeRule(raw) {
  if (typeof raw === 'string') return { matches: [raw] };
  if (Array.isArray(raw)) return { matches: raw.map(String) };
  if (raw && typeof raw === 'object') return structuredClone(raw);
  throw new Error(`Unsupported rule value: ${JSON.stringify(raw)}`);
}

function normalizeGroup(raw) {
  const group = structuredClone(raw);
  group.rules = asArray(raw.rules).map(normalizeRule);
  return group;
}

function selectorSignature(rule) {
  const fields = {};
  for (const field of SELECTOR_FIELDS) {
    const selectors = [...new Set(asArray(rule[field]).map((value) => String(value).trim()).filter(Boolean))].sort();
    if (selectors.length) fields[field] = selectors;
  }
  return Object.keys(fields).length ? fields : null;
}

function ruleSignature(rule) {
  const selectors = selectorSignature(rule);
  if (!selectors) return null;
  const behavior = {};
  for (const field of RULE_BEHAVIOR_FIELDS) {
    if (rule[field] == null) continue;
    behavior[field] =
      field === 'activityIds' || field === 'excludeActivityIds'
        ? asArray(rule[field]).map(String).sort()
        : rule[field];
  }
  return JSON.stringify({ selectors, behavior });
}

function categoryIndex(groupName) {
  const index = CATEGORIES.findIndex((category) => groupName.startsWith(category.name));
  return index === -1 ? CATEGORIES.length : index;
}

function compareNames(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortGroups(entries) {
  return [...entries].sort(
    (a, b) =>
      categoryIndex(a.group.name) - categoryIndex(b.group.name) || compareNames(a.group.name, b.group.name),
  );
}

function collectReferencedKeys(group, referenced) {
  for (const field of ['actionCdKey', 'actionMaximumKey']) {
    if (Number.isInteger(group[field])) referenced.add(group[field]);
  }
  for (const rule of group.rules) {
    for (const key of asIntegerList(rule.preKeys)) referenced.add(key);
    for (const field of ['actionCdKey', 'actionMaximumKey']) {
      if (Number.isInteger(rule[field])) referenced.add(rule[field]);
    }
  }
}

function cleanRuleReferences(rules, allowedKeys, stats) {
  const ownKeys = new Set();
  for (const rule of rules) {
    if (Number.isInteger(rule.key)) ownKeys.add(rule.key);
  }
  for (const rule of rules) {
    if (rule.preKeys != null) {
      const kept = asIntegerList(rule.preKeys).filter((key) => allowedKeys.has(key));
      if (kept.length) rule.preKeys = kept;
      else {
        delete rule.preKeys;
        stats.referencesRemoved++;
      }
    }
    for (const field of ['actionCdKey', 'actionMaximumKey']) {
      if (rule[field] != null && !allowedKeys.has(rule[field])) {
        delete rule[field];
        stats.referencesRemoved++;
      }
    }
  }
  return ownKeys;
}

export function mergeSubscriptions(inputs, options) {
  const orderedInputs = [...inputs].sort((a, b) => a.commitTime - b.commitTime || a.index - b.index);
  const stats = {
    sources: orderedInputs.map(({ key, label, commitDate }) => ({ key, label, commitDate })),
    duplicateGroupsDropped: 0,
    duplicateRulesDropped: 0,
    partialDuplicateRulesDropped: 0,
    duplicateRuleExamples: [],
    invalidRulesDropped: 0,
    referencesRemoved: 0,
    groupsEmptied: 0,
    appsDropped: 0,
    globalGroupsDropped: 0,
    globalRulesDropped: 0,
  };

  const apps = new Map();
  const globalGroups = new Map();
  let sequence = 0;

  orderedInputs.forEach((input, rank) => {
    for (const rawApp of input.subscription.apps ?? []) {
      let app = apps.get(rawApp.id);
      if (!app) {
        app = {
          id: rawApp.id,
          name: rawApp.name ?? rawApp.id,
          groups: new Map(),
          sourceKeyNames: new Map(),
          referencedKeys: new Set(),
        };
        apps.set(rawApp.id, app);
      } else if (rawApp.name) {
        app.name = rawApp.name;
      }
      const keyNames = new Map();
      app.sourceKeyNames.set(input.key, keyNames);
      for (const rawGroup of rawApp.groups ?? []) {
        keyNames.set(rawGroup.key, rawGroup.name);
        const group = normalizeGroup(rawGroup);
        collectReferencedKeys(group, app.referencedKeys);
        app.groups.set(group.name, { group, rank, sequence: sequence++, source: input.key });
      }
    }

    for (const rawGroup of input.subscription.globalGroups ?? []) {
      const group = normalizeGroup(rawGroup);
      globalGroups.set(group.name, { group, rank, sequence: sequence++, source: input.key });
    }
  });

  const finalApps = [];
  for (const app of [...apps.values()].sort((a, b) => compareNames(a.id, b.id))) {
    const entries = [...app.groups.values()];
    const seenRules = new Map();

    for (const entry of [...entries].sort((a, b) => b.rank - a.rank || a.sequence - b.sequence)) {
      const kept = [];
      let duplicateCount = 0;
      let duplicateSample = null;
      for (const rule of entry.group.rules) {
        const signature = ruleSignature(rule);
        if (signature == null) {
          stats.invalidRulesDropped++;
          continue;
        }
        const previous = seenRules.get(signature);
        const referenced = Number.isInteger(rule.key) && app.referencedKeys.has(rule.key);
        if (previous && previous.rank > entry.rank && !referenced) {
          duplicateCount++;
          duplicateSample ??= { rule, seen: previous };
          continue;
        }
        if (!previous) {
          seenRules.set(signature, { group: entry.group.name, rank: entry.rank });
        }
        kept.push(rule);
      }
      entry.group.rules = kept;
      stats.duplicateRulesDropped += duplicateCount;
      if (kept.length === 0) {
        if (duplicateCount > 0) {
          stats.duplicateGroupsDropped++;
          if (stats.duplicateRuleExamples.length < 20) {
            stats.duplicateRuleExamples.push({
              app: app.id,
              group: entry.group.name,
              keptGroup: duplicateSample.seen.group,
              selector: selectorSignature(duplicateSample.rule),
            });
          }
        } else {
          stats.groupsEmptied++;
        }
        entry.dropped = true;
        continue;
      }
      if (duplicateCount > 0) stats.partialDuplicateRulesDropped += duplicateCount;
    }

    const nonEmpty = entries.filter((entry) => !entry.dropped && entry.group.rules.length > 0);
    if (nonEmpty.length === 0) {
      stats.appsDropped++;
      continue;
    }

    const sorted = sortGroups(nonEmpty);
    sorted.forEach((entry, index) => {
      entry.newKey = index;
    });
    const byName = new Map(sorted.map((entry) => [entry.group.name, entry]));

    for (const entry of sorted) {
      const group = entry.group;
      const oldScopeKeys = asIntegerList(group.scopeKeys);
      if (oldScopeKeys.length) {
        const keyNames = app.sourceKeyNames.get(entry.source) ?? new Map();
        const mapped = [];
        for (const oldKey of oldScopeKeys) {
          const targetName = keyNames.get(oldKey);
          const target = targetName == null ? null : byName.get(targetName);
          if (target && target.newKey !== entry.newKey) mapped.push(target.newKey);
        }
        const unique = [...new Set(mapped)].sort((a, b) => a - b);
        if (unique.length) group.scopeKeys = unique;
        else delete group.scopeKeys;
      }
      group.key = entry.newKey;
    }

    const byKey = new Map(sorted.map((entry) => [entry.newKey, entry]));
    for (const entry of sorted) {
      const group = entry.group;
      const allowedKeys = new Set();
      for (const rule of group.rules) if (Number.isInteger(rule.key)) allowedKeys.add(rule.key);
      for (const scopeKey of asIntegerList(group.scopeKeys)) {
        const target = byKey.get(scopeKey);
        if (!target) continue;
        for (const rule of target.group.rules) if (Number.isInteger(rule.key)) allowedKeys.add(rule.key);
      }
      const ownKeys = cleanRuleReferences(group.rules, allowedKeys, stats);
      for (const field of ['actionCdKey', 'actionMaximumKey']) {
        if (group[field] != null && !ownKeys.has(group[field])) {
          delete group[field];
          stats.referencesRemoved++;
        }
      }
    }

    finalApps.push({
      id: app.id,
      name: app.name || app.id,
      groups: sorted.map((entry) => entry.group),
    });
  }

  const globalEntries = [...globalGroups.values()];
  const seenGlobalRules = new Set();
  for (const entry of [...globalEntries].sort((a, b) => b.rank - a.rank || a.sequence - b.sequence)) {
    const validRules = [];
    for (const rule of entry.group.rules) {
      if (ruleSignature(rule) == null) {
        stats.invalidRulesDropped++;
        continue;
      }
      validRules.push(rule);
    }
    entry.group.rules = validRules;
    if (validRules.length === 0) {
      stats.groupsEmptied++;
      continue;
    }
    const covered = validRules.map((rule) => ({ rule, signature: ruleSignature(rule), seen: seenGlobalRules.has(ruleSignature(rule)) }));
    if (covered.every(({ seen }) => seen)) {
      entry.dropped = true;
      stats.globalGroupsDropped++;
      stats.globalRulesDropped += validRules.length;
      continue;
    }
    for (const { signature } of covered) seenGlobalRules.add(signature);
  }

  const finalGlobalGroups = sortGroups(
    globalEntries.filter((entry) => !entry.dropped && entry.group.rules.length > 0),
  );
  finalGlobalGroups.forEach((entry, index) => {
    const group = entry.group;
    group.key = index;
    group.enable = group.name.startsWith('开屏广告');
    const ownKeys = new Set();
    for (const rule of group.rules) if (Number.isInteger(rule.key)) ownKeys.add(rule.key);
    cleanRuleReferences(group.rules, ownKeys, stats);
    for (const field of ['actionCdKey', 'actionMaximumKey']) {
      if (group[field] != null && !ownKeys.has(group[field])) {
        delete group[field];
        stats.referencesRemoved++;
      }
    }
  });

  const subscription = {
    id: options.id,
    name: options.name,
    version: options.version ?? 1,
    author: options.author,
    checkUpdateUrl: options.checkUpdateUrl,
    supportUri: options.supportUri,
    categories: structuredClone(CATEGORIES),
    globalGroups: finalGlobalGroups.map((entry) => entry.group),
    apps: finalApps,
  };

  return { subscription, stats };
}
