# 普通助手采用 DeepSeek Harness

2026-12-13，本地开发基线 `0979555`，未部署。星屿界面把 DeepSeek Harness 称为 DPH，沿用网络协议和代码中的 `dsh`。选型只针对普通工作会话。PA 自有的目标分解、读取证据、比较方案、写入确认留在星屿，工作执行器不决定用户授权。

## 选择依据

第一要务是普通用户在手机和桌面发起同一项工作时，清楚地知道在哪个工作区执行、现在能否停止、断线后能否找到原任务。需要已有账号隔离与操作回执，不能把一次通信超时处理为换引擎再发。

| 候选 | 能力与出处 | 在星屿可直接验证的部分 | 集成成本与结论 |
| --- | --- | --- | --- |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) | [官方 SDK 协议](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/sdk/protocol/README.md)涵盖会话、提示提交、恢复和审批 | `server/dsh-session-channel.mjs` 已处理原生会话和交互，`server/dsh-conversations.mjs` 有账号归属、操作账本、断线与停止。两者是星屿现用协议，不能据上游主干假定新版协议兼容 | 选作普通工作唯一执行器。仍须验证远端具体版本及工作区可用性 |
| [openJiuwen agent-core](https://github.com/openJiuwen-ai/agent-core) | Python 工作流、ReAct、状态保存和中断恢复 | 真实 SDK 跑过合成并发图，不依赖模型。未接到现有 DPH 工作区 | 若需要自定义长流程可以独立评估。需要单独运行 Python 服务并接入身份、回执和取消 |
| [Codex TypeScript SDK](https://github.com/openai/codex/blob/main/sdk/typescript/README.md) | 由 Node 启动 CLI，支持流和线程恢复。[App Server](https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md)提供审批交互 | 本地 CLI 0.172.0 仅核版本 | 引入独立运行进程、工作区和审批适配。适合后续单独评估代码任务 |
| [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview) | 有 Python、TypeScript 接口和工具权限控制 | 本地 Claude Code 2.1.327 仅核版本 | 仍需多账号进程隔离、凭据配置和任务回执适配。暂不引入 |

选型针对本仓库的交付风险，没有比较付费模型的回答质量、价格或吞吐。没有启动用户的 Codex 或 Claude 推理，也没有登录第三方。

## 验证记录

- Node 24.24.0 合成回归 59/59，通过 `node --test --test-concurrency=3 tests/dsh-{chat,remote,workbench,display-cache,app-tools,extensions}.test.mjs` 复跑。覆盖停止等待终态、断线后未知结果不重发、权限询问一次性处理等。这里只验证既有实现，不证明生产实例在线。
- Python 3.12.13 分别加载本地 openJiuwen 0.1.16.post2 和 [PyPI 0.1.22](https://pypi.org/project/openjiuwen/0.1.22/) 的独立 wheel。后者 SHA-256 为 `57ae5b77fae757d1ef7091a6e0dccc460a265bdfc457bc8320a3ee0f7b9ec9ea`。在同一份依赖环境执行 Start → 合成任务筛选 → End，预算 40、20、5 分钟，三次调用使用三组独立会话 ID，禁止模型与网络。两版各自串行 3/3，按请求新建工作流并发 3/3，同一工作流实例并发 1/3。后者两次状态完成但输出为空。该结果仅描述本样例，用于指导实例隔离与结果核验，不推断框架对其他并发用法的保证。

## 实施门槛

1. 仅在已核实的 DPH 工作区接受新任务。无工作区、离线、权限撤销、历史偏好失效都要保留输入并显示恢复办法。新请求禁止隐式转投 Pi。
2. 旧 Pi 会话保留阅读与查找。切换执行上下文应显式发起，不能静默复制历史或自动投递旧草稿。专用业务适配器按各自独立契约验证。
3. 单个工作操作绑定账号、工作区、会话与请求编号。区分已接收、执行完成、停止中和未知。未知回执先核对，不能按“完成”处理。
4. 合流前用合成服务和真实客户端入口验证普通会话、旧偏好、断线、恢复与无 Pi 投递。上线前另验实际 DPH 版本、配置、双端重连和权限边界。
