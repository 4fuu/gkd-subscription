# 4fuu 的 GKD 整合订阅

把多个开源 GKD 订阅按统一规则合并成一份可直接使用的订阅，由 GitHub Actions 定时拉取上游、去重、校验并生成更新文件。

**订阅链接（任选其一）：**

```text
https://github.com/4fuu/gkd-subscription/raw/main/gkd.json5
```

```text
https://cdn.jsdelivr.net/gh/4fuu/gkd-subscription@main/gkd.json5
```

版本检测文件由订阅内的相对路径 `./gkd.version.json5` 自动解析，不需要额外配置。两条链接内容相同，只添加一条即可。

## 合并来源

| 来源 | 文件 | 定位 |
|---|---|---|
| `oklazeno/gkd-subscription` | `gkd.json5` | 旧版基线，始终优先级最低，保留其银行类补充规则 |
| `Lin-arm/GKD_subscription` | `dist/gkd.json5` | 上游规则 |
| `ganlinte/GKD-subscription` | `dist/ganlin_gkd.json5` | 上游规则 |
| `MengNianxiaoyao/gkd-subscription` | `dist/gkd.json5` | 上游规则 |
| `aoguai/subscription` | `dist/aoguai_gkd.json5` | 上游规则 |

来源列表和订阅元信息在 `sources.json` 中维护。

## 去重与覆盖规则

每次构建按以下顺序处理，规则是确定性且可测试的：

1. **来源优先级按上游文件最近提交时间排序**，从旧到新依次合并。旧版基线固定为最旧；新来源的规则覆盖旧来源。日期读取失败时按 `sources.json` 顺序兜底。
2. **同应用同规则组名：整组替换。** 新来源的同名规则组完整覆盖旧来源，包括组字段和规则列表，不合并两边的差异字段。
3. **应用内跨组去重使用行为签名。** 签名由选择器集合、`action`、`position`、`swipeArg`、`activityIds`、`actionCd`、`actionMaximum`、`matchTime`、`resetMatch` 等执行参数组成，避免把参数不同的变体误判为重复。
4. **只有更新来源已经包含完全相同的规则，才删除旧来源的单条规则。** 被 `preKeys`、`actionCdKey`、`actionMaximumKey` 引用的规则不会删除，避免破坏多步规则链和“三选一/四选一”类变体组。
5. **整组剩余 0 条规则时删除该组；应用剩余 0 组时删除该应用。** 没有选择器的占位规则会被丢弃。
6. **清理断链引用并重新编号。** 组内 `scopeKeys` 按原来源的组映射重算，`preKeys`、`actionCdKey`、`actionMaximumKey` 指向不存在规则时移除；应用内规则组 key 重新按分类与名称排序编号为 `0..n-1`。
7. **全局规则组按同名覆盖。** 同名全局组由更新来源整组替换；跨全局组完全重复的整组删除；只有名称以「开屏广告」开头的全局组默认启用，其余全局组写入 `enable:false`，需要时可在 GKD 中手动开启。
8. **分类固定为官方 11 类。** 默认只开启「开屏广告」分类，其余分类默认关闭。GKD 中分类开关优先级高于单组开关，因此其他分类需要用户在 GKD 内按需开启。
9. **版本号自动递增。** 生成结果（不含 `version`）与上次不同时 `version + 1`，同步写入 `gkd.json5` 和 `gkd.version.json5`；内容未变则不改版本号、不产生提交。

## 自动更新

`.github/workflows/update.yml` 每天 UTC 03:17 运行，也支持手动触发（Actions → Update subscription → Run workflow）以及修改构建脚本后触发。

流程：

1. `npm ci`
2. `npm test` 运行合并规则单元测试
3. `npm run build` 拉取上游、合并并写出 `gkd.json5` / `gkd.version.json5`
4. `npm run validate` 用官方 `@gkd-kit/selector` 做选择器语法与类型校验，并检查结构、重复 key、断链引用、分类前缀等
5. 有变化时由 `github-actions[bot]` 自动提交并推送

## 本地构建

需要 Node.js 22 及以上：

```bash
npm ci
npm test
npm run build
npm run validate
```

`GITHUB_TOKEN` 可选，用于提高 GitHub API 速率限制；构建只需要读取公开仓库。

## 目录

```text
sources.json              来源与订阅元信息
scripts/lib/merge.mjs     合并、去重、引用清理核心逻辑
scripts/build.mjs         拉取上游、生成订阅与版本文件
scripts/validate.mjs      生成结果校验
test/merge.test.mjs       合并规则测试
gkd.json5                 生成的订阅文件
gkd.version.json5         生成的版本检测文件
```

## 署名与许可

规则内容来自上表各上游作者，本项目只负责整理与合并，详见 [LICENSE.md](LICENSE.md)。`Lin-arm/GKD_subscription` 与 `MengNianxiaoyao/gkd-subscription` 未声明许可证，`ganlinte/GKD-subscription` 为 MIT，`aoguai/subscription` 为 GPL-3.0。仅建议个人学习与非商业使用；商业使用前请自行取得原作者授权。
