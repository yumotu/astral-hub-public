# 前端孤立模块清理

基线为公开仓 `yumotu/astral-hub-public` 的 `e803a2fd1941845cba6a31bc48fffda019c24ba9`。本次删除 `web/src/` 下 26 个文件，共 5,715 行。

## 引用证据

- 用 `rg` 检索整个仓库的文件名、导出名和关联样式，覆盖 HTML、Vite 配置、懒加载、脚本、测试和 JSDoc。部分组件名仍出现在历史设计文档里。
- 对所有 Git 跟踪文件建立本地依赖图，检查静态导入、再导出、字面量动态导入、类型引用、CSS 导入及 HTML 脚本。沿 `web/index.html` 和 `web/capture-inbox-demo.html` 追踪得到 391 个可达节点。`web` 内未发现计算式模块导入或 glob 入口。对仓库中其他计算式导入及源码文件名引用逐条核查。
- 七个候选 UI 加 `pi-stream.ts` 的入边为零。附属组件和样式的所有入边均来自同一删除集合。`ComputerAssistantView.tsx` 独占电脑聊天、文件、终端和插件的旧 UI。`RemoteAgentsPage.tsx` 独占旧本机连接设置组件。独占样式以文件是否从入口加载为准，部分通用选择器仍有活跃样式负责覆盖。
- `pi-stream.ts` 只定义旧浏览器流读取器。`PiPage` 的使用路径及独立的 Pi 流写入、恢复测试仍在。

## 删除清单

| `web/src/` 下的路径 | 删除行数 |
| --- | ---: |
| `ApprovalControl.tsx` | 233 |
| `AssistantComputerProjects.tsx` | 341 |
| `AssistantMode.tsx` | 46 |
| `AssistantSettings.tsx` | 124 |
| `ComputerAssistantView.css` | 28 |
| `ComputerAssistantView.tsx` | 323 |
| `ComputerChat.tsx` | 860 |
| `ComputerFiles.tsx` | 344 |
| `ComputerOnlinePackages.tsx` | 360 |
| `ComputerPlugins.css` | 16 |
| `ComputerPlugins.tsx` | 306 |
| `ComputerTerminal.tsx` | 411 |
| `FileChanges.tsx` | 183 |
| `LocalComputerSettings.tsx` | 243 |
| `MessageOutbox.tsx` | 82 |
| `RemoteAgentsPage.css` | 23 |
| `RemoteAgentsPage.tsx` | 236 |
| `SandboxNetworkControl.tsx` | 294 |
| `TerminalPanel.css` | 29 |
| `TerminalPanel.tsx` | 342 |
| `TodoCard.tsx` | 73 |
| `approval-control.css` | 104 |
| `assistant-computers.css` | 173 |
| `computer.css` | 385 |
| `pi-stream.ts` | 68 |
| `sandbox-network.css` | 88 |

## 保留项

- `CaptureInboxDemo.tsx` 由 `web/capture-inbox-demo.html` 加载，两个文件都由真实浏览器验收脚本覆盖。
- `PetPage.tsx`、`pet.css` 和 `PetPage.css` 保留。0.12.1 发布说明明确写明桌宠入口保持暂停。前两个文件顶部标注 `@deprecated`，桌宠避让测试继续覆盖原有形态。
- `explore/MindUniverseCanvas.tsx` 和 `explore/FeynmanModal.tsx` 标注 `@deprecated` 并保留。提交 `824d7f1` 移除了探索页上的调用，浏览器验收继续核查两个组件不随活跃探索页加载。费曼校验等已有能力及服务端测试保留。
- `pi-commands.ts` 对应的旧工作台 Pi 命令入口已停用，文件顶部标注 `@deprecated`。保留模块及 `tests/pi-commands.test.mjs`，继续验证命令补全、草稿保护和技能命令。
- `assistant-computers.ts` 仍为 `shared/computer-catalogue.mjs` 提供 JSDoc 类型，`computer-api.ts` 为前者提供类型。共享终端样式 `terminal.css` 仍由 `DshTerminal.tsx` 导入。`desktop-bridge.d.ts` 和 `env.d.ts` 继续提供桌面桥接及环境声明。

## 样式检测

仓库自带的 `unused-css-classes.mjs` 在基线扫描 94 个样式文件，报 0 个失效类。删除孤立文件后，在仍存的样式中发现 32 个失效类，全部来自被删组件。逐条检查 11 个样式文件，移除 116 条全失效规则，并在 9 条混合规则中只删除失效分支，包括 2 条带 `:is()` 的规则。共享的编辑器、键盘、文本预览及降低动效等选择器继续生效。最终扫描 86 个样式文件，失效类及规则均为 0。验收证据 `css-attribution.json` 和 `css-cleanup-changes.json` 记录来源与规则改动。

## 远端分支盘点

以当前本地 `origin/main` 和 `git ls-remote --heads origin` 返回的实时 `main` 核对基线，再用提交祖先关系检查 36 条线上 `fix/*`、`codex/*`。28 条能在 main 历史中找到。排除仍挂载的 Leader 分支和 6 个发布记录分支，余下 21 条待人工确认。分支指针、保留项及使用完整 SHA 的建议命令已独立交付。本次盘点只读。

## 验收

- `npm run build`、`npm run pretest`、`node --test --test-concurrency=3 tests/*.test.mjs` 及 CSS 失效类检查均退出 0。全量测试 1,446 项通过，0 跳过。
- `pages-browser.mjs` 最终 17 条结果全部通过，涵盖 15 个常规、长内容及空状态组合和 2 条独立检查。基线显式关闭远程目录会导致当前助手访问列表返回 503。修订的离线夹具使用真实处理器和空连接表，禁止向外部主机发起请求。
- `shell-ui-browser.mjs` 最终 110/110，通过 320 和 375 像素窄屏的明暗主题校验，脚本错误、HTTP 错误和外部请求均为零。分别检查星屿页的「待整理」与助手的目录、对话信息和标题状态，消除基线对停用布局的依赖。
- 一次复跑中插件内存上限用例超时。合成插件分配的 224 MiB 静止页面在采样前全部离开了常驻集。测试改为反复访问同一批页面，生产逻辑、192 MiB 触发阈值和 60 秒超时均保持原样。单例连续 3 次及全量复验均通过。
- `capture-inbox-demo-browser.mjs` 退出 0，输出 4 张截图。已覆盖空状态、离线、重放去重、账号隔离、项目确认、提醒回执丢失后的重试和超限限制。
