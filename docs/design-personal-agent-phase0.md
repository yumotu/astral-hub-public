# 星屿 Personal Agent 与双端设计系统 · Phase 0 设计契约

**阶段记录** Phase 0 设计契约已获审查通过。以下保留原有设计、验收门槛和分阶段实施范围。

## 1. 范围与分支隔离

PA 接替原管家的可见入口和日常体验。其首页有 Dot 式极简对话、Chronicle 记忆时间线入口和可追溯的关怀卡片。「助手」继续提供完整的 Pi／DSH 工作区，工作台继续承载项目与日程。全站共用色调、排版和操作反馈体系。

PA 的开发从独立工作树开始，由 Leader 按基础契约、PA、全站精修的顺序收口。公开仓库以 `develop` 承接开发成果。

构建与运行时优先用 GitHub Actions；适合浏览器或 Node 隔离验收的部分可用 Colab。Electron Windows／macOS 和 Android 模拟器用各自 runner，实体机走获准测试设备和合成账号。生产和本机 Docker 不参与。

**跨阶段保护**。既有 SQLite 表、列、索引、主外键、触发器和历史记录原样保留。方案要求零 DDL、零回填、零双写；服务端若需新存储单独审查。原写入口继续管理幂等键、revision、租约、状态和回执。`unknown` 始终提示结果待核对，恢复、刷新、断线和旧链接都不重放操作。客户端按服务端、账号、登录世代隔离；切号/退出取消请求、订阅、音频和动画，丢弃迟到响应。新旧 UI 共用事实源，同一窗口只挂一个可写控制器，回退只切 UI。

## 2. 全局设计系统与双端壳层

### 2.1 色调、排版与反馈

| 层级 | 用途 | 浅色样值 | 深色样值 |
| --- | --- | --- | --- |
| L0 底板 | 应用画布、侧栏基底 | `#F4F7FC` | `#101318` |
| L1 内容面 | 阅读区、列表、编辑器外围 | `#FFFFFF` | `#171B22` |
| L2 分组面 | 输入区、卡片组、低强调衬底 | `#EDF2F9` | `#202631` |
| L3 状态面 | 选中、浮层和局部强调 | `#E4EBF8` | `#2B3445` |

先增加 `--surface-canvas/content/group/state` 四个语义令牌，逐模块映射原变量。继续使用独立的遮罩和高程令牌。[ThemeProvider](../web/src/Theme.tsx) 会把 `shared/theme-presets.mjs` 的颜色写为根元素行内样式，新语义色也走这条链，保留系统浅深、主题预设、旧设置键、跨窗口同步、Android 状态栏和 `theme-color`。

用四级色面和编辑式标题、留白替代装饰边框。PA 状态位和少量主动入口使用低强度蓝紫青微光；正文、金融涨跌、危险与错误各用语义色。大内容区圆角建议 24–28px，紧凑卡片 16–20px，普通控件 12–16px，芯片用胶囊形。密集区用 4/8/12px 间距，长阅读区用 16/24/32px；手机水平内边距 16px，桌面视空间用 24–32px。正文 14–16px、行高约 1.55，长文限制行宽，数字对齐，标题、状态和辅助文案各有用途。

保留输入边界、表格关键分隔、拖拽柄、焦点环和危险确认的可识别性。普通文本对比度目标 ≥4.5:1，大字和必要界面边界/焦点目标 ≥3:1。主要触控目标约 44 CSS px，文档关键入口获焦时应完整可见。数值是待验收的样值，须在浅深和所有预设上测量。 [WCAG 2.2](https://www.w3.org/TR/WCAG22/)

### 2.2 文件级改造清单

| 入口 | 改造和必须保留的行为 |
| --- | --- |
| `theme.css`、`Theme.tsx`、`shared/theme-presets.mjs` | 四级色面、微光、字阶、圆角、焦点和高程；先桥接旧令牌并保留原预设、平台同步及涨跌/危险语义 |
| `style.css` | 更新左栏、顶栏、主画布、图标栏和常驻动作的视觉；冻结现有 240px 侧栏、64px 图标栏、52px 顶栏，保留 769–1100px 图标栏、≤768px 抽屉，再按真实几何验收 |
| `page-kit.css` | 统一按钮、输入、列表、卡片、统计、空态和错误；按页或组件迁移，终端、编辑器、插件 iframe 自有语义不被全局样式覆盖 |
| `motion.css` | 统一面板入场、按压与焦点反馈；保留 CSS 及 `html[data-motion=reduced]` 减动效兜底，Canvas 自己停帧，焦点恢复不依赖单一动画事件 |
| `desktop-window.css`、`DesktopWindowBar.tsx` | 统一栏色与窗口按钮焦点，保留 drag/no-drag、关闭/最小化/全屏 IPC 和失败提示，不提高 Electron 原生最小尺寸 380×620 |
| `mobile-navigation.css`、`MobileBottomNav.tsx` | 三个主入口加「更多」，更新 PA 标签、底色、角标，保留 `aria-current` 与 `aria-expanded` 区分、56px 底栏、safe-area、IME 隐藏和 16px 系统边缘预留 |
| `main.tsx` | PA 目标解析、标签、角标、惰性加载和轻量侧栏入口。保留 session/resource scope、现有启动页、插件架折叠键和所有通知/捕获入口 |
| `PageSectionPanel.tsx` | 统一栏目抽屉和选中样式。手势提交后才聚焦，关闭后返回触发器，目的地已获焦时不抢回；离屏裁剪、隐藏态不可 Tab、减动效焦点恢复 |
| `CommandPalette.tsx` | 统一搜索与分组，PA 可通过“管家／SuperAgent”搜索。保留 Cmd/Ctrl+K、combobox/listbox、方向键/Enter、Tab 循环、Esc/系统返回、共享滚动锁与焦点恢复 |

**首屏硬门槛**。现有紧凑工作台为真实 Electron 且内容视口高度 ≤640px。保留 1024×640 与 380×620 原生窗口中，长中文项目名和两行摘要下，`scrollTop=0` 时“下一步”或阻塞入口完整可见、Tab 可达、Enter 打开原编辑器、Esc 恢复原入口。无动作项目不能残留上一个动作。关怀卡不占工作台紧凑首屏，工作台若需入口放在原动作之后。窄栏/移动抽屉无根横向溢出，插件按钮沿用可访问名称、无原生 title 提示。 [短窗 Electron 用例](../scripts/verification/workbench-first-screen-electron.mjs) · [插件架断言](../tests/shell-navigation-ui.test.mjs)

## 3. SuperAgent → PA 体验、接口和兼容

### 3.1 用户体验

- **Dot 对话**。PA 首页首屏以对话和输入为主，附件、执行器、停止、授权、任务详情通过相关按钮或栏目可达。手机进阶控制在原键盘和 Android 返回层之内，桌面用侧栏展开，切换保留草稿和焦点。PA 取代原管家 tab，既有 Pi/工作台启动偏好保留。可选 PA 首页作为后续显式设置，通知直达无需经过首页。
- **保持历史和持续会话**。Phase 1 合成原型及 Phase 2 早期用现有委派流程。保留 `astral.superagent.chat:<scope>` 的最多 60 条本地历史，以及任务 ID/修订号的报告去重。本机历史仍可读，无自动上传或导入。持续对话通过现有 `/api/assistant/conversations` 和 Pi 会话、turn、流及 outbox 控制器，由用户发起会话或选择原会话。一次提交只走对话或委派中的一条链。跨设备聊天可通过已有会话列表找到，跨设备“默认 PA 会话”暂无专用持久契约，不按会话标题猜测或创设新表。
- **Chronicle**。日期分组、类型过滤、来源、可见范围、创建/更新时间和“打开原记录”。记忆直接复用原列表/详情/编辑/删除与 revision。时间线只呈现可证实的创建、最后更新和已落账事件，当前库没有完整记忆修订历史。项目记忆、引文和正文仅进入已授权原详情；关闭记忆后仍可显式管理旧条目，继续禁止自动召回和首页主动消费这些记忆。
- **主动关怀**。PA 首页最多三张可溯源卡，顺序为真实等待用户、临近或逾期的未完日程、已生成且待查看的简报或雷达。显示原因、来源、时间和一个主要行动，同源待办与通知合并。首页读取不上模型、不扫描、不创建任务、不改变已读；停用关怀可先存在设备内账号范围，不替代业务已读或归档语义。

### 3.2 前端逐项替换与下线

| 现状 | PA 对应位置及下线路径 |
| --- | --- |
| `SuperAgentCaretaker.tsx`、`superagent-caretaker.css` | 拆为轻量壳层入口、PA 首页、Dot 对话和单一任务控制器。当前主壳层有轻入口及全页实例，未读订阅与定期刷新收敛为一个。旧全页在灰度期间保留回退，验收后退出默认入口 |
| `SuperAgentPersonalPanel.tsx`、`superagent-personal.css` | Chronicle 与「计划与执行」入口，保留目标、雷达、日程、简报，以及 `tab/reportId/agendaItemId/legacyReport` 定位，移动沿原栏目/返回层 |
| `SuperAgentAgenda.tsx`、`superagent-agenda.css` | PA 日程与待办，维持日历/待办视图、时区、revision 和原生通知。工作台继续打开同一对象 |
| `SuperAgentBriefings.tsx`（复用个人栏目样式） | 旧简报的报告和设置，保留 `legacyReport` 分流及旧通知定位，不能把历史 run 当新周期 |
| `SuperAgentCycles.tsx`、`superagent-cycles.css` | PA 周期计划和历史回执，修改、归档、立即运行、授权撤销及幂等键沿用 |
| `SuperAgentDphExecution.tsx`、`superagent-dph.css` | PA 执行详情，状态、用量口径、停止保护与打开原会话不变 |
| `SuperAgentCaretakerDemo`、`superagent-demo.ts`、`superagent-demo.css` | 合成演示与旧链接兼容。保留 `?demo=superagent` 和 `?demo=personal-agent`；按行为更新离线脚本，生产不使用演示数据 |
| `shared/superagent-presentation.mjs`、`shared/superagent-demo.mjs`、`shared/personal-agent-core.mjs` | 复用状态/用量与测试夹具；当前 `personal-agent-core` 是内存演示，生产继续使用已有任务和会话账本 |

旧 CSS 删除前核查仓库引用和视觉回归，尤其 `main.tsx` 仍使用的 `sa-` 通知类和旧报告样式。Phase 3 下线只收掉旧视觉入口，旧 API、表名和 wire 字段继续可用。

### 3.3 后端和数据复用

| 能力 | 现有接口、模块与持久数据 | PA 接入 |
| --- | --- | --- |
| 委派与状态 | `server/community.mjs` 的 `/api/superagent/tasks` 及单任务路由；`server/superagent*.mjs`、`superagent_tasks`、`superagent_task_events` 与 Pi/DPH/电脑各子账本 | 包装原请求 ID、revision、停止、待确认、未知结果、附件和能力降级。保留真实运行时数据 |
| 配对电脑与受限工具 | `/api/superagent/computer/tasks`、`/api/superagent/computer/authorize`、`/api/superagent/dph/tasks/{id}` 和原打开会话操作；`server/relay.mjs`、`personal-dph-*`、`personal-app-tools.mjs` 和 app functions | 同一个所有权、目录、租约和执行范围，UI 说明风险、对象和到期。读取聚合不会提升权限 |
| 日程与简报 | `/api/superagent/agenda` 及日历同步/report，`/api/superagent/briefing` 和 `/api/superagent/briefing/run`；`superagent_agenda_*` 和 `personal_briefing_*` | 描述和摘要来自现有条目，编辑继续用原时区、通知 ID、revision |
| 周期与目标 | `/api/superagent/cycles` 和子路由、`/api/goals`；`personal_schedules`、`personal_schedule_runs`、`personal_schedule_requests` 和目标表 | 旧编辑、撤销、执行和回执留在原入口；首页只读已落账投影 |
| 记忆与雷达 | `/api/memory`、`/api/memory/settings`、`/api/focus-radar`、`/unread`；`account_memories`、`memory_settings`、`focus_radar_*` | 复用 owner、scope、revision、分页、记忆开关和原收藏/已读入口。无需为 PA 重采集数据 |
| 捕获、项目与插件 | `CaptureInbox`、`shared/capture-inbox.mjs`、`/api/assistant/project-progress` 的 `/captures` 及日程 POST、`assistant_progress_projects`、`assistant_progress_captures`；`/api/plugin-packages`、`plugin_packages`、`plugin_storage` | 保留本机收件箱、原文、操作冻结、重放和项目证据。插件继续按账号授权、预览/确认、沙箱和原执行通道 |
| 原聊天和通知 | `/api/assistant/conversations`、Pi 会话/turn/流控制；`shared/app-entry.mjs`、`shared/notification-target.mjs` 与 `/api/notifications/{id}` | 保留现有深链和账号身份、会话恢复、DM/通知投递、原生桥与回退 |

### 3.4 聚合决策

**首页关怀需要一个轻量只读投影。Chronicle 的记忆子视图可直接用 `/memory`，跨来源合并时间线才需要第二个投影。** Phase 1 用夹具验证，Phase 2 可按以下候选契约实现。现有任务列表 GET 会刷新 DPH，周期列表 GET 会 reconcile，不能作为纯读取聚合的上游。投影访问业务模块已落账的纯读路径，执行详情按原行为刷新。 [任务 GET](../server/community.mjs) · [周期 GET](../server/personal-schedules.mjs)

| 候选接口 | 最小回传及约束 |
| --- | --- |
| `GET /api/personal-agent/home` | `{ asOf, cards, sources }`。最多 3 张卡，含 `id/kind/occurredAt/title/reason/sourceRef/action`。源失败给局部不可用，可保留另一来源。action 对应受控原详情/操作，不传任意 URL 或命令 |
| `GET /api/personal-agent/timeline?kind=…&before=…&limit=…` | `{ items, next, asOf, sources }`。默认 20、最多 50，按时间、事件类型和稳定 ID 全序排序、去重和分页；游标绑定账号及筛选。发生旧记录更新或删除时提示刷新；状态快照不伪造旧版本。来源详情仍走原接口 |

聚合只取登录 actor，账号/项目 scope 与权限逐一核对。首页只投影必要摘要，项目级内容须有现行权限。私有 no-store，无跨账户缓存。前台按数据变化事件、重新可见或手动刷新合并请求，后台无轮询。加双账号、撤权、边界分页、部分源失败和新 GET 前后无表/行变化、无调度或模型调用的回归。

### 3.5 已发布输入兼容

- 继续接受 `astralhub://page?page=superagent`，映射到 PA；内部可加 `personal-agent` 标识，早期外发仍用旧值。保留 `focus-radar` 页面别名、`?notification=<uuid>`、`?piConversation=<uuid>` 与旧 demo 地址。保留严格白名单、长度、重复参数及恶意来源检查。
- 保留通知 payload `superagent-briefing` 和 `superagent-cycle` 及 runId 前者的旧简报分支；邮件、联系人、聊天继续打开原目标和原 ID。通知按登录 owner 读，切号弃用迟到结果。Web Push、Android 本地提醒以及原生入口走同一解析。
- Android ACTION_SEND/PROCESS_TEXT、基于 UUID 的回放保护、8,000 字符边界与代理对保护延续。预填原 Pi 草稿；待整理须明确保存、交付与重试。保留服务端/账号隔离的本机收件箱及原捕获 ID/agenda id，禁止自动发送、读链接或请求额外权限。未登录待处理项仅在原服务端登录后接续。验证冷启动/回收、系统返回、切号、权限撤销和离线。

## 4. Canvas 2D 五态引擎

引擎负责 PA 主状态位，可选给关怀卡静态提示；其余页面只复用色彩和基础过渡。Canvas 装饰层 `aria-hidden`、`pointer-events: none`，输入、可聚焦按钮和有意义状态文字在 DOM；读屏不逐帧、逐 token 播报。

~~~ts
type PaVisualState = 'idle' | 'listening' | 'thinking' | 'speaking' | 'proactive'
type PaParticlesProps = {
  state: PaVisualState
  activity?: number  // 已有状态给出的 0..1
  foreground: boolean
  quality?: 'auto' | 'low' | 'static'
}
~~~

| 状态 | 触发证据及退出 | 视觉 |
| --- | --- | --- |
| idle | 无当前交互；空态、已完成、未知等用文本区分 | 静态柔光，可有有限时长的入场 |
| listening | 用户明确启动且现有 `VoiceInput`、`speech-input.ts`／Android `AstralSpeech` 已确认识别；停止、拒绝、失败或切后台立即退出 | 内收微光。不为了动画读取麦克风或波形 |
| thinking | 已提交、确实排队或选中任务执行；成功、失败、待确认或停止时收束，保留未知结果文案 | 缓慢聚拢，文字区分排队和执行 |
| speaking | 文本流确有输出推进，或已验证的音频正在播放；停流/播放结束即退出 | 短扩散。文本显示「正在回复」，实际音频才显示「正在朗读」。首期可仅用文本，不默认播放，不新增音频权限 |
| proactive | 已存在的卡片在前台首次出现且没有当前交互；按卡片 ID/修订去重 | 青紫单次 ≤600 ms，随后停帧，无持续闪烁 |

优先处理隐藏/减少动效。前台重叠时按录音、当前回复、当前执行、关怀、空闲选择。新 scope/请求世代使旧回调失效。所有事件都从现有宿主控制器进入；图形组件不请求接口、不轮询业务、不改输入焦点。

- 单实例、单 rAF，数组和渐变复用；每帧无 React setState、DOM 查询、布局或全屏滤镜。用 rAF 时间戳步进，恢复清空时间差；用种子重放合成演示。无 WebGL、第三方运行依赖或全站常驻引擎。
- 用 `ResizeObserver` 缓存尺寸，DPR 上限桌面 2、移动 1.5，装饰 backing store 约 512×512 上限。粒子桌面 ≤64、移动 ≤28、低耗 ≤12；帧率上限桌面 60、移动 30、低耗 15–20。连续慢帧降档，稳定较久才恢复，避免抖动。不依赖机型字符串或电池 API。
- `visibilitychange`、`pagehide`、路由卸载、IntersectionObserver 离屏或可用的原生应用/窗口隐藏信号任一触发即取消 rAF 和短计时器。复用 `html[data-motion=reduced]` 并即时订阅 `matchMedia`；改为静态 CSS 后必须 0 个 rAF，依然保留状态文字。无 Canvas context 直接呈静态。实测 Android 切后台/进程回收、Electron 最小化、Web 换标签，必要的原生桥由真实入口核实。
- 建议预算 JS gzip ≤10 KiB（引擎与状态），CSS gzip ≤2 KiB，新增运行时依赖 0。模块按 PA 路由加载，非 PA 首屏无该 chunk。连续 30 秒合成状态场景，Canvas CPU p95 建议桌面 ≤2ms、约定中低端 Android 实机 ≤3ms；在 60/30fps 档分别记录 >25/>50ms 慢帧，目标各 ≤5%。输入和滚动无新增可归因的 >50ms 长任务。隐藏、离屏、减动效 0 帧为硬门槛。CI 用脚本核实状态和帧计数，帧率成果用实际设备和 Electron trace 验收。 [Page Visibility API](https://developer.mozilla.org/en-US/docs/Web/API/Page_Visibility_API) · [prefers-reduced-motion](https://developer.mozilla.org/en-US/docs/Web/CSS/@media/prefers-reduced-motion)

## 5. 全站页面精修矩阵

同一套数据和交互状态，按空间选择分栏或单栏。不同端共用色阶、按键语义和错误处理，保留焦点及返回位置。以下均为拟改造。

| 页面 | 桌面 / Web | Android / 窄屏 | 回归保护 |
| --- | --- | --- | --- |
| `MailSchedulePage` | 今日待办、项目和日程，动作先于统计 | 紧凑摘要与原任务抽屉 | 短窗下一步、阻塞、空态、Tab/Enter/Esc |
| `MailPage` | 邮箱、列表和阅读器用色面分隔 | 列表/阅读切换，非活动栏 inert | 通知 UID/revision/uidValidity、草稿、发送和业务确认 |
| `ProjectProgressPanel` | 项目、阶段、证据三区 | 下一步优先，证据/确认抽屉 | 409/404、证据和版本、编辑焦点、捕获分页 |
| `CaptureInbox` | 全局单入口和受控对话框 | 系统分享/划词仍预填 Pi 草稿，待整理显式入口 | 账号隔离、去重、失败重试和幂等，权限不增加 |
| `PiPage` | 深度会话、项目、输入和右栏分层 | IME 出现仍可输入和看最后消息，返回原上下文 | Pi/DSH、流恢复/中止、文件、outbox 和授权 |
| `RemoteAgentsPage` | 设备列表和详情，在线、范围与最近回执清楚 | 设备→详情，可用操作集中 | 配对、断线、设备/账号隔离、权限撤销 |
| `ComputerAssistantView` | 会话、项目、文件和授权分组 | 继续使用现有手势面板和返回层 | 切项目与设备、读/编辑/执行分权、未知结果 |
| `TerminalPanel` | 原 xterm 界面独立可读，保留尺寸与控制 | 全宽、局部滚动与虚拟键盘适配 | 不拦截终端输入、复制和原授权，保持会话 |
| `FileWorkbench` | 项目树、编辑与 diff 分层 | 文件→预览，保存操作可达 | 未保存、恢复/确认、文件权限、焦点和回退 |
| `FocusRadarPage` | 规则、结果、已保存分层，支持独立和 PA 内入口 | 筛选与操作靠可达栏目，长标题折行 | 只读不扫描、显式扫描、未读/归档/来源跳转 |
| `InvestmentPage` | 图表、数据表与研究结果语义一致 | 表格内部横滚、文字替代与分段摘要 | 涨跌可辨、时效/来源、授权和交易预览 |
| `LearningPage` | 学习目录、正文、题目和解析清晰 | 单列作答、栏目与焦点保留 | 草稿、生成/失败重试、答案与历史 |
| `SocialPage` | 联系人与会话分层、未读清楚 | 列表/详情和申请区域独立，返回原位置 | 账号隔离、通知直达、发送及好友申请确认 |
| `PetPage` / `PetOverlay` | 保留场景，关闭与设置可见，避让弹层 | 缩小场景，减动效，拖动不抢系统手势 | 桌宠避让、静默、播报及账号范围；不与 PA 争常驻帧 |
| `YushePage` | 概览、连接、只读内容和聊天分区 | 按功能进详情，明确演示/真实状态 | 健康、来源与外发确认，无自动授权/外发 |
| `SettingsPage` | 保留设置分组、命令面板定位与层级 | 原栏目抽屉、分组定位和 IME 避挡 | 跨部位主题同步、分组与连接回归 |
| `AccountPage` | 登录和资料表单控制行宽，状态可读 | 登录键盘、待处理通知/捕获提示 | 访客、登录失败、换账号／服务器清理旧 scope |
| `AppUpdates` | 本机、频道、服务器、标签四事实清楚 | 单列事实与下载动作，320px 适配 | 混版/旧客户端、票据和 SHA，安装继续确认 |
| `UsagePanel` | 筛选、时区、数据范围、统计和明细分层 | 短摘要和可达表格视图 | 账户分账，真实来源和数值，刷新和错误状态 |
| `PluginPackages`、`PluginRequests`、`ComputerPlugins` 与插件容器 | 聚焦权限预览、原顺序和入口 | 预览→确认保留返回，警示明确 | 权限、装卸和拒绝、沙箱 CSP/iframe、插件 ID 和发布回执 |
| `tarot`、`gallery`、`history`、全局登录／通知／空错态 | 复用四级色面、字阶、焦点和壳层 | 保留卡牌互动和原返回位置 | 原深链、图文内容和结果切换可达；外部插件自有内容沿原沙箱 |

## 6. Phase 1 → Phase 3 落地与验收

### Phase 1 · 基础契约和可交互原型

第一批在获批 worktree 记录老版截图和性能点，迁主题/壳层令牌、固定几何和兼容路由决策。第二批做 PA 起始页、五态和两端导航的可交互 Demo，使用正常、空、异常、离线、长中文、减少动效合成数据。主观设计先审，功能入口和生产契约保持。

- Web 320/375/1360、浅深和预设、手机横屏与键盘，以及真实 Electron 1024×640/380×620。根无横向溢出、窄栏无原生 tooltip、首屏原动作可见且 Tab 可达、命令面板键盘闭环、Android 返回和固定栏避挡。
- 增补 `tests/{theme-presets,shell-navigation-ui,mobile-navigation,mobile-panels-ui,mobile-viewport,desktop-window}.test.mjs`，计划新增 `pa-motion.test.mjs` 与 PA 原型浏览器脚本。复跑 `shell-ui-browser.mjs`、`desktop-shell-browser.mjs`、`workbench-first-screen-electron.mjs`、`phone-layers-browser.mjs`、`phone-section-accessibility-browser.mjs`。保留截图、真实入口及帧/包体测量方法。

### Phase 2 · PA 功能、兼容与只读聚合

先接原委派、附件、租约、回执和旧本地历史，替换壳层入口并统一未读。再接有真实会话身份的持续对话、Chronicle 与首页两条投影，先在隔离环境以双账号试点。原 deep link 和通知/投递入口可回放历史 fixture，写入均走原接口。

- 双账号与切号、弱网/离线、原生冷启动/返回、原 Pi 草稿、重复捕获、停止/未知结果、电脑授权撤销、旧简报与周期定位均通过。对比隔离 DB 的 SQLite schema 和行快照，聚合 GET 不触发运行器、扫描或额外持久写入。文本/语音状态以真实事件驱动；弱网和拒绝权限可回到键入。
- 增补 `tests/{app-entry,capture-inbox,project-progress,notifications,notification-client,native-notification-delivery,web-notification-delivery,agenda-reminders,memories,focus-radar,superagent-api,superagent-tasks,superagent-computer,superagent-dph,superagent-pi,superagent-presentation,superagent-caretaker-ui,personal-agenda,personal-briefings,personal-schedules,pi-stream-recovery,speech-session}.test.mjs`。复跑 `app-entry-browser.mjs`、`share-entry-browser.mjs`、`capture-delivery-browser.mjs`、`project-progress-browser.mjs`（含现有 `--live` 合成路径）、`agenda-reminder-browser.mjs`、`superagent-composer-ui.mjs`、`superagent-cycles-browser.mjs`、`conversation-ui-browser.mjs`。计划新增 `pa-home.test.mjs`、`pa-timeline.test.mjs` 及旧链接→PA 的原生/浏览器验证。

### Phase 3 · 其余页面、灰度切换与收口

按“工作台/邮件/会话/文件”，“雷达/投研/学习/社交/宠物/鱼社”，“账号/设置/更新/用量/插件和其余入口”三个页面批次。可并行时两组各有文件归属，避免同改壳层/令牌。先账户试点再默认替换视图，保留回退门，停用旧视觉实现前查净引用并通过旧 API/深链合同。

- 每页正常、空、权限/错误三类，关键路径在桌面及手机实操作。重复 320/375/1360、原生短窗、浅深、IME、系统返回、减少动效、200% 文字/缩放和焦点完整可见。允许终端/表格内部受控滚动，页面根不得横向溢出。Android 真机的分享/系统通知/IME，Electron 原生窗口和实际 DPH/Pi 受限执行分别取证或写明待验。旧数据和写入协议不变、性能符合预算才首发。
- 完整 `npm run build` 和 `npm run pretest` 后 `node --test --test-concurrency=4 tests/*.test.mjs`。额外覆盖 `tests/{ui-content-pages,ui-management-pages,ui-settings-groups,mail-schedule-ui,mail-actions,terminals,relay-request,investment-ui,learning,yushe,pet,usage,plugin-packages,plugin-pi-confirmation,app-updates}.test.mjs`。复跑 `workbench-acceptance-browser.mjs`、`pages-browser.mjs`、`misc-pages-browser.mjs`、`settings-groups-browser.mjs`、`plugin-packages-ui-browser.mjs`、`pet-avoidance-browser.mjs`、`app-updates-browser.mjs` 及 Phase 1/2 高优回归。

## 审查决策

确认是否从 `67f4484` 建独立 worktree 并先做 Phase 1 合成演示；是否同意保留原启动偏好、PA 可选首页及文本态先落地；是否同意 Phase 2 的两条只读投影、四级色调、粒子预算与上述门槛。批准前停止在 Phase 0。

Phase 0 的交付是源码调研和设计契约。后续实施阶段各自记录构建、浏览器和真机结果。
