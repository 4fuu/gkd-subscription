import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeSubscriptions } from '../scripts/lib/merge.mjs';

const options = {
  id: 1,
  name: 'test',
  author: 'test',
  checkUpdateUrl: './gkd.version.json5',
  supportUri: 'https://example.com/issues',
  version: 1,
};

function source(key, date, subscription) {
  return { key, label: key, commitDate: date, commitTime: Date.parse(date), subscription };
}

test('newer same-name group replaces older group completely', () => {
  const old = {
    apps: [
      {
        id: 'com.example.app',
        name: 'Old Name',
        groups: [
          {
            key: 0,
            name: '开屏广告',
            enable: false,
            rules: [
              { matches: '[text="旧规则"]', key: 0 },
              { matches: '[text="旧独有规则"]' },
            ],
          },
        ],
      },
    ],
  };
  const newer = {
    apps: [
      {
        id: 'com.example.app',
        name: 'New Name',
        groups: [
          {
            key: 3,
            name: '开屏广告',
            enable: true,
            rules: [{ matches: '[text="新规则"]', key: 0 }],
          },
        ],
      },
    ],
  };
  const { subscription } = mergeSubscriptions(
    [source('old', '2026-01-01T00:00:00Z', old), source('new', '2026-02-01T00:00:00Z', newer)],
    options,
  );
  assert.equal(subscription.apps.length, 1);
  assert.equal(subscription.apps[0].name, 'New Name');
  assert.equal(subscription.apps[0].groups.length, 1);
  assert.equal(subscription.apps[0].groups[0].enable, true);
  assert.deepEqual(subscription.apps[0].groups[0].rules, [{ matches: '[text="新规则"]', key: 0 }]);
});

test('duplicate selector across differently named groups keeps newer rule and drops empty group', () => {
  const oldSource = {
    apps: [
      {
        id: 'com.example.app',
        name: 'Example',
        groups: [
          {
            key: 0,
            name: '分段广告-好友动态',
            rules: [
              { key: 0, matches: '[text="广告"]' },
              { matches: '[text="关闭"]', preKeys: [0] },
            ],
          },
          { key: 1, name: '分段广告-旧组', rules: [{ matches: '[text="广告"]' }] },
        ],
      },
    ],
  };
  const newerSource = {
    apps: [
      {
        id: 'com.example.app',
        name: 'Example',
        groups: [{ key: 0, name: '分段广告', rules: [{ matches: '[text="广告"]' }] }],
      },
    ],
  };
  const { subscription, stats } = mergeSubscriptions(
    [
      source('old', '2026-01-01T00:00:00Z', oldSource),
      source('new', '2026-02-01T00:00:00Z', newerSource),
    ],
    options,
  );
  const groups = subscription.apps[0].groups;
  assert.deepEqual(
    groups.map((group) => group.name),
    ['分段广告', '分段广告-好友动态'],
  );
  assert.deepEqual(groups[0].rules, [{ matches: '[text="广告"]' }]);
  assert.deepEqual(groups[1].rules, [
    { key: 0, matches: '[text="广告"]' },
    { matches: '[text="关闭"]', preKeys: [0] },
  ]);
  assert.equal(stats.duplicateGroupsDropped, 1);
  assert.equal(stats.duplicateRulesDropped, 1);
  assert.equal(stats.partialDuplicateRulesDropped, 0);
  assert.equal(stats.groupsEmptied, 0);
  });

test('group renumbering remaps scopeKeys and removes dangling references', () => {
  const sub = {
    apps: [
      {
        id: 'com.example.app',
        name: 'Example',
        groups: [
          {
            key: 0,
            name: '局部广告-浮层',
            rules: [{ key: 7, matches: '[text="关闭"]' }],
          },
          {
            key: 1,
            name: '开屏广告',
            scopeKeys: [0],
            actionMaximumKey: 5,
            actionCdKey: 99,
            rules: [
              {
                key: 5,
                matches: '[text="跳过"]',
                preKeys: [7, 99],
                actionCdKey: 99,
                actionMaximumKey: 7,
              },
            ],
          },
        ],
      },
    ],
  };
  const { subscription, stats } = mergeSubscriptions([source('only', '2026-01-01T00:00:00Z', sub)], options);
  const [splash, floatAd] = subscription.apps[0].groups;
  assert.equal(splash.name, '开屏广告');
  assert.equal(splash.key, 0);
  assert.equal(floatAd.name, '局部广告-浮层');
  assert.equal(floatAd.key, 1);
  assert.deepEqual(splash.scopeKeys, [1]);
  assert.equal(splash.actionMaximumKey, 5);
  assert.equal(splash.actionCdKey, undefined);
  assert.deepEqual(splash.rules[0].preKeys, [7]);
  assert.equal(splash.rules[0].actionCdKey, undefined);
  assert.equal(splash.rules[0].actionMaximumKey, 7);
  assert.ok(stats.referencesRemoved >= 1);
});

test('global groups dedupe selectors and default-enable only splash groups', () => {
  const oldSource = {
    apps: [],
    globalGroups: [
      { key: 0, name: '更新提示-全局', rules: [{ matches: '[text="取消更新"]' }] },
      { key: 1, name: '开屏广告-全局', rules: [{ matches: '[text="跳过"]' }] },
    ],
  };
  const newerSource = {
    apps: [],
    globalGroups: [
      { key: 0, name: '开屏广告', rules: [{ matches: '[text="跳过"]' }, { matches: '[text="关闭广告"]' }] },
    ],
  };
  const { subscription } = mergeSubscriptions(
    [
      source('old', '2026-01-01T00:00:00Z', oldSource),
      source('new', '2026-02-01T00:00:00Z', newerSource),
    ],
    options,
  );
  const byName = new Map(subscription.globalGroups.map((group) => [group.name, group]));
  assert.equal(byName.get('开屏广告-全局'), undefined);
  assert.equal(byName.get('开屏广告').enable, true);
  assert.equal(byName.get('更新提示-全局').enable, false);
  assert.deepEqual(byName.get('开屏广告').rules.map((rule) => rule.matches), ['[text="跳过"]', '[text="关闭广告"]']);
});
