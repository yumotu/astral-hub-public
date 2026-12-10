# 发布验收插件

直接用浏览器打开 [ui/index.html](ui/index.html)。页面初始为空，可以选择本地 JSON，也可以载入合成回执、旧版合成样例或不匹配样例。导入的数据只保存在当前页面内存里。

在仓库根目录生成插件包，随后在隔离本机宿主的「插件」页由管理员导入并确认。

```sh
node scripts/pack-plugin.mjs examples/plugins/release-acceptance /tmp/release-acceptance.astral-plugin
```

打包工具要求输出路径尚未存在。清单不申请权限。SDK v1 要求有服务端入口和至少一个功能，因此清单里保留一个只对页面声明、始终拒绝执行的功能。页面不调用该功能或其他宿主能力。

## JSON 回执 v2

回执使用 UTF-8 JSON，每份最多 64 KiB。`repo` 使用 `owner/repo`，`runId` 是 CI 运行 ID。`target` 沿用 v1 摘要的版本、完整 commit 和可选安装包字段。回执和旧摘要均可标记 `synthetic: true`，合成回执独立存放。

```json
{
  "schemaVersion": 2,
  "synthetic": true,
  "repo": "example/astral-hub",
  "runId": "1202",
  "target": {
    "version": "0.0.1-demo",
    "commit": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
  },
  "receipts": [
    {
      "attempt": 1,
      "jobs": [{ "id": "311", "name": "Android", "state": "success" }],
      "stages": {
        "build": {
          "version": "0.0.1-demo",
          "commit": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          "jobId": "311",
          "ref": "DEMO-BUILD-311",
          "state": "completed"
        }
      }
    },
    { "attempt": 2, "jobs": [{ "id": "312", "name": "Android", "state": "in_progress" }] },
    { "jobs": [{ "id": "399", "name": "未记录 attempt 的作业", "state": "success" }] }
  ]
}
```

- 选择仓库和 run，再选择明确编号的 attempt。缺少 `attempt` 或值为 `null` 的记录显示在「未知 attempt · 未核验」下。回执按仓库、完整 commit、run 和 attempt 归属。`runId`、作业 ID、产物 ID 可以使用十进制字符串或安全整数。长 ID 请用字符串。作业状态可用 `queued`、`in_progress`、`success`、`failure`、`cancelled`、`skipped`。
- `artifacts` 包含 `id`、可选 `name` 和 `sha256`（64 位十六进制，缺少时只能查看记录）。构建完成记录须通过 `jobId` 指向本次 attempt 的成功作业。安装包阶段须用 `artifactId` 指向本次 attempt 的产物，且产物、阶段与目标的包摘要一致。签名完成仍须匹配证书指纹。
- `publish` 和 `deploy` 分别提供阶段证据。各自须填写 `repo`、`runId`、`attempt`、`version`、`commit`、`artifactId`、`artifactSha256`、`state` 和独立证据编号 `ref`。同一 attempt 中，这两个 `ref` 须彼此不同，也须分别不同于构建 `ref`。同一文档的不同锚点或编号可以分别使用。构建通过只计入构建阶段。页面按照导入的记录核对归属，原始发布或部署记录须由摘要制作者核验。
- 同一 attempt 可以从多个本地文件补充证据。相同条目只展示一次。同一 ID、同一阶段或同一 attempt 的目标出现不同记录时，该 attempt 标为「未核验」，界面保留可对照的记录。点击「清空」或刷新页面会清除本次导入。

## JSON 摘要 v1

- UTF-8 JSON，最多 64 KiB。顶层需要 `schemaVersion: 1`、`target` 和 `stages`。合成摘要可带 `synthetic: true`，页面会显示合成样例提示。
- `target.version` 是目标版本，`target.commit` 是完整 40 位 Git commit。目标安装包可填写 `target.artifact.name`、`target.artifact.sha256`（64 位十六进制）和 `target.artifact.signerSha256`（预期证书指纹，64 位十六进制）。每份摘要对应一个目标安装包。
- `stages` 的键是 `build`、`signature`、`emulator`、`device`、`publish`。每条记录需要对应的 `version`、`commit`、`ref`（原始证据编号或本地记录标识，最多 240 字符）和 `state`（`running`、`manual` 或 `completed`）。
- 除构建外，每条阶段记录还需要与目标包相符的 `artifactSha256`。签名完成记录另需 `signerSha256`，与目标预期证书指纹相同。不同包分别制作摘要。
- 版本按原字符串比较，十六进制 commit 和摘要忽略大小写。缺项和不匹配的阶段显示「未核验」。有效证据按摘要显示「运行中」「待人工确认」或「已完成」。证据编号以纯文本展示。
- 页面检查的是输入摘要的字段和关联。核对正式发布时，摘要制作者仍需用原始证据确认版本、安装包、实际证书和各阶段结果。

下面是仅有构建结果的最小样例。

```json
{
  "schemaVersion": 1,
  "synthetic": true,
  "target": {
    "version": "0.0.1-demo",
    "commit": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
  },
  "stages": {
    "build": {
      "version": "0.0.1-demo",
      "commit": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      "state": "completed",
      "ref": "DEMO-CI-012"
    }
  }
}
```

## 本地验收

专项脚本先用 Chrome 打开本机 Demo，再用现有的 `dist/` 和临时 SQLite 数据启动真实本地宿主。它通过管理界面导入插件包，检查空权限、iframe 隔离，以及回执的重复、冲突、未知 attempt 和 v1 摘要兼容。`ASTRAL_PLAYWRIGHT_MODULE` 指向本机已有的 Playwright 入口。可用 `ASTRAL_CHROME_PATH` 指定其他 Chrome 路径，使用 `ASTRAL_RELEASE_ACCEPTANCE_SCREENSHOTS` 指定截图目录。

```sh
env -i PATH="$PATH" TMPDIR="${TMPDIR:-/tmp}" \
  ASTRAL_PLAYWRIGHT_MODULE=/path/to/playwright-core/index.mjs \
  node --test scripts/verification/release-acceptance-browser.mjs
```

在测试命令中加 `--test-name-pattern='Mock Demo'` 可单独运行离线 Demo，无需 `dist/`。
