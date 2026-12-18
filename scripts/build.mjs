import fs from 'node:fs/promises';
import path from 'node:path';
import JSON5 from 'json5';
import { mergeSubscriptions } from './lib/merge.mjs';

const root = path.resolve(import.meta.dirname, '..');
const configPath = path.join(root, 'sources.json');
const outputPath = path.join(root, 'gkd.json5');
const versionPath = path.join(root, 'gkd.version.json5');

const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
const headers = {
  'User-Agent': 'gkd-subscription-builder',
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
};

async function fetchText(url) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(url, { headers });
      if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`);
      return await response.text();
    } catch (error) {
      lastError = error;
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));
    }
  }
  throw new Error(`Failed to fetch ${url}: ${lastError?.message ?? lastError}`);
}

async function fetchCommitDate(source) {
  if (source.commitDate) return source.commitDate;
  const [owner, repo] = source.repo.split('/');
  const url = `https://api.github.com/repos/${owner}/${repo}/commits?path=${encodeURIComponent(source.path)}&sha=${encodeURIComponent(source.ref)}&per_page=1`;
  try {
    const response = await fetch(url, { headers });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const commits = await response.json();
    return commits[0]?.commit?.committer?.date ?? commits[0]?.commit?.author?.date ?? null;
  } catch (error) {
    console.warn(`Cannot read commit date for ${source.key}: ${error.message}`);
    return null;
  }
}

function comparable(subscription) {
  const { version, ...rest } = subscription;
  return JSON.stringify(rest);
}

async function readPrevious() {
  try {
    const previous = JSON.parse(await fs.readFile(outputPath, 'utf8'));
    return { version: Number(previous.version) || 0, id: previous.id, comparable: comparable(previous) };
  } catch {
    return null;
  }
}

async function main() {
  const config = JSON.parse(await fs.readFile(configPath, 'utf8'));
  const inputs = await Promise.all(
    config.sources.map(async (source, index) => {
      const [commitDate, text] = await Promise.all([fetchCommitDate(source), fetchText(source.url)]);
      return {
        ...source,
        index,
        commitDate: commitDate ?? '1970-01-01T00:00:00Z',
        commitTime: Date.parse(commitDate ?? '') || Date.UTC(2000, 0, 1) + index * 1000,
        subscription: JSON5.parse(text),
      };
    }),
  );

  const previous = await readPrevious();
  const { subscription: merged, stats } = mergeSubscriptions(inputs, {
    ...config.subscription,
    version: 1,
  });

  const base = { ...merged, version: 1 };
  const currentComparable = comparable(base);
  const unchanged = previous != null && previous.id === base.id && previous.comparable === currentComparable;
  const version = unchanged ? previous.version : (previous?.id === base.id ? previous.version : 0) + 1;
  const subscription = { ...base, version };

  await fs.writeFile(outputPath, `${JSON.stringify(subscription)}\n`);
  await fs.writeFile(versionPath, `${JSON.stringify({ id: subscription.id, version })}\n`);

  let groups = 0;
  let rules = 0;
  for (const app of subscription.apps) {
    groups += app.groups.length;
    for (const group of app.groups) rules += group.rules.length;
  }
  const globalRules = subscription.globalGroups.reduce((sum, group) => sum + group.rules.length, 0);

  console.log(
    JSON.stringify(
      {
        version,
        changed: !unchanged,
        apps: subscription.apps.length,
        groups,
        rules: rules + globalRules,
        appRules: rules,
        globalGroups: subscription.globalGroups.length,
        globalRules,
        sourceOrder: stats.sources,
        duplicateGroupsDropped: stats.duplicateGroupsDropped,
        duplicateRulesDropped: stats.duplicateRulesDropped,
        partialDuplicateRulesDropped: stats.partialDuplicateRulesDropped,
        globalGroupsDropped: stats.globalGroupsDropped,
        globalRulesDropped: stats.globalRulesDropped,
        duplicateRuleExamples: stats.duplicateRuleExamples,
        invalidRulesDropped: stats.invalidRulesDropped,
        referencesRemoved: stats.referencesRemoved,
        groupsEmptied: stats.groupsEmptied,
        appsDropped: stats.appsDropped,
      },
      null,
      2,
    ),
  );
}

await main();
