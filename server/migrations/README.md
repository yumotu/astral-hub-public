# SQLite 迁移

`index.mjs` 按登记顺序同步执行 SQLite 迁移，以 `PRAGMA user_version` 记录已提交版本。应用启动时由 `createStore` 执行。账号、社区和探索模块也支持直接使用外部传入的 SQLite 连接。版本为最新值时只读版本标记。存在待执行步骤时，先用 `BEGIN IMMEDIATE` 取得写锁，再读取一次版本。迁移和版本更新一起提交，失败时整体回滚。未知版本会在应用启用 WAL 或修改数据前报错。

## 001 基线

`001_core_baseline.mjs` 维护 store、accounts、community 和 explore 的 28 张表、索引及 `pi_turns` 补列。其他模块仍按原初始化方式建表。由 v0.12.1 提交 `e803a2fd1941845cba6a31bc48fffda019c24ba9` 启动的完整应用有 123 张应用表，另有 SQLite 自管的 `sqlite_sequence`，共 306 个 schema 对象，其中包含 182 个索引。

旧应用未设置 `user_version`。从版本 0 进入时，迁移补齐缺失的核心表、索引和历史 `pi_turns` 列，并保留 `migrations(name)` 表及其中的已有记录。没有 `private-v1` 回执时，补录缺失的 `legacy` 私有数据并写入回执。旧库中同键的私有记录和删除标记优先。已有回执时跳过补录，已删除的私有数据不会复活。

`startup.mjs` 保存每次启动仍需运行的恢复逻辑。账号构造时会恢复中断的任务状态，社区构造时会为缺失的助手历史补录生命周期。

`tests/fixtures/sqlite-v0.12.1.sqlite.gz` 由旧版应用实际启动生成，包含合成行。测试仅解压此文件，浅克隆也可以校验新库完整 schema、旧库升级及再次启动后的 schema 和全表行内容。拥有对应 Git 提交时，可以在 Node 24 环境重新生成数据库和可读的完整 schema 清单：

```sh
baseline_output="$(mktemp -d)"
node tests/fixtures/capture-sqlite-v0.12.1.mjs "$baseline_output"
```

## 添加编号迁移

- 新建下一个编号文件，例如 `002_add_example.mjs`，导出同步 `up(db)`。按编号追加到 `index.mjs` 的 `migrations` 数组。编号连续且已发布的迁移保持原样。
- runner 管理事务和版本。迁移使用传入的连接执行 SQLite 操作，避免自行提交事务、改写版本、异步执行或调用外部服务。
- 新表、列、索引和一次性数据转换都放在迁移中。迁移只依赖此前编号步骤准备的 schema。接管其他模块的旧表时，先处理新库与历史库的建表路径。保留已有的行和约束，使用明确列名，并测试从真实旧库到新版本的行为。
- 发布回退使用升级前的 SQLite 一致性备份，或经演练确认兼容的旧版应用。避免手动回拨 `user_version`。对于同一版本的故障恢复，修复失败条件后可重新启动，未提交的步骤会重新执行。

```sh
node --test tests/migrations.test.mjs
```
