# 探索引用的离线回退演练

新版在 SQLite 的 `anchor` 和 `quote` 中保存带 `sourceOffset` 的引用对象。直接恢复原版 `9549898` 时，旧网页会收到对象，尽管数据库完整性检查仍可通过。应为旧网页单独准备兼容源码。

[旧版补丁](../deploy/compat/explore-9549898.patch)只改旧服务的三个读取位置。子卡、摘录以及复述模型输入取对象的 `text`，历史字符串和空锚点按原值返回。当前服务和表结构保持不变。

## 导出和实测

在公开仓根目录运行。使用 Node 24.24.0、支持 `--no-lazy-fetch` 的 Git、已安装的项目依赖和本地完整的固定提交对象。临时目录与输出目录须位于 Git 工作区之外。工具不会联网补齐历史、切换分支、安装依赖或读取已有数据库。

```sh
set -eu
work="$(mktemp -d)"
node scripts/verification/explore-rollback.mjs \
  --base 9549898eff0c3cb6b408bf6416c92423dc479819 \
  --output "$work/rollback"
printf '%s\n' "$work/rollback/source" "$work/rollback/evidence.json"
```

仅使用命令成功退出且包含 `evidence.json` 的结果。输出目录的父目录必须已存在。已有文件、目录、悬空链接都会被拒绝。中断后请换用全新目录，工具不会清理调用者的路径。

- `source/` 为后续独立构建旧服务准备的源码目录，沿用其中的 `deploy/Dockerfile`。只修改了 `server/explore.mjs`，不包含当前检出的其他文件、工作区依赖、合成库或 Git 元数据。
- `evidence.json` 记录固定提交、Git tree、补丁、前后模块及全树摘要、当前模块摘要、运行环境、引用类型、位移和各阶段 SQLite 校验结果。
- 在同一终端再次核对导出目录可运行下列命令。校验读取全部文件，与工具内固定的摘要比对，无需读取旧提交。

```sh
node --input-type=module -e '
  import { checkExport } from "./scripts/verification/explore-rollback.mjs";
  checkExport(process.argv[1]);
' "$work/rollback/source"
```

| 项目 | SHA-256 |
| --- | --- |
| 补丁 | `5e0a34db53af46b3e7555f9ee470a9a2578385bc092432952407c49045ce5e68` |
| 旧模块 | `089b68c781ec3f58f84cb4bf6bfac1d6a4d805535d84b80d787d0dbe42c32b91` |
| 兼容模块 | `8d49666465735c518e1eddfec27a956a5c63b0340769e7cc110ec8118cb792c4` |
| 旧全树 | `3c28f5ad64df1e7cedaa764112aee4f0559d45468a7c573f25eb0a4b977ce3d8` |
| 兼容全树 | `d609ed6d17a59cba1c67f79de2c05549ea2889f8ad306cc9d2cf66c69cdc91e9` |

全树摘要使用 1,188 个文件的 `[相对路径, Git 模式字符串, 内容 SHA-256]` 数组，按相对路径升序排列，对紧凑 JSON 的 UTF-8 字节计算 SHA-256。模式为 `100644` 或 `100755`。文件时间与机器路径不参与计算。

## 验收边界

完整命令调用三个实际版本的 `createExplore().handle`，使用临时 SQLite 文件、两个合成账号和本地模型替身。每个阶段关闭数据库，再由下一阶段重新打开。

1. 原版旧服务写入旧字符串和空锚点。当前服务读回并写入同词多段、用户消息、助手消息的引用和摘录，同时检查账号隔离。
2. 用只读连接复现未修补旧版返回对象。兼容旧版须返回字符串，并与去掉位置的新版快照逐项一致。新版重开须恢复原快照，包括四个 UTF-16 位移 `0、10、13、11`。
3. 核对前向写入后、原版回读后、兼容回读后和新版重开后的数据库文件 SHA-256 全部相同。合成记录使用随机编号与时间，数据库摘要只在同一次演练内比较。
4. 在另一个一次性副本上检查聊天与复述请求的实际输入及跨账号拒绝。每个阶段要求 `foreign_keys=1`、`quick_check` 和 `integrity_check` 为 `ok`，且 `foreign_key_check` 无记录。

浅检出可直接运行 `node --test tests/explore-rollback.test.mjs`。这些用例覆盖参数、拒绝覆盖、摘要异常、缺少旧提交时退出，以及当前模块写入新旧格式的合成数据。真实旧模块往返只由上面的显式导出命令执行。

**维护期间应暂停写入。** 补丁只处理读取，旧服务仍允许修改或删除摘录，旧版编辑可能丢掉位移。当前工具只验证隔离源码和合成数据库，未构建镜像、运行旧网页或验证任何真实服务切换。
