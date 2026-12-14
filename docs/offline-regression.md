# 星屿离线浏览器验收

在仓库根目录使用 Node 24 和已安装的项目依赖。运行前准备 Chrome 或 Chromium 及 Playwright 驱动。若未在当前项目安装 `playwright-core`，请将 `ASTRAL_PLAYWRIGHT_MODULE` 指向已有的 `playwright-core/index.mjs` 绝对路径。按需用 `ASTRAL_CHROME_PATH` 指定浏览器可执行文件，缺省使用 macOS 标准 Chrome 路径。

```sh
npm run build && npm run verify:offline
```

默认 `core` 顺序覆盖 PA 对话、Explore、连接隔离 HTTP 与 SQLite 的项目进度和浏览器内的全站演示。全站演示使用普通构建的 `?demo=full`。构建强制演示版仍需单独运行 `npm run build:demo` 和 `node scripts/verification/full-demo-browser.mjs dist-demo <新输出目录> --forced`。

## 选择验收组

```sh
npm run verify:offline -- --list
npm run verify:offline -- --build core
npm run verify:offline -- --build all
npm run verify:offline -- conversations
npm run verify:offline -- pa inbox plans
npm run verify:offline -- explore learning workbench
npm run verify:offline -- settings shell pages
npm run verify:offline -- --build delivery mobile
```

- 同时选择多组时按首次出现的顺序运行。同名检查只执行一次。`project-progress` 覆盖模拟矩阵，`project-progress-live` 里的 live 表示隔离的本地服务和合成账号。
- `pa` 包含持续对话的历史阅读与草稿保护。首屏和向前翻页分别模拟 503，核对滚动定位和切换会话时的迟到响应。另用隔离服务核实丢失创建回执后只建立一个会话，离开页面后重新选择附件才会提交。
- 发件箱用例分别模拟服务未收到请求和服务已收到但回执中断，检查查询不重发、重试保留原编号、已读到的对话历史能确认送达并解除后续消息的排队。
- `conversations` 检查 Pi 消息查找、命令面板选区、分支草稿和附件，以及不同尺寸和主题下的会话布局。Pi 和配对电脑的历史翻页按消息编号核对阅读位置，覆盖延迟、重试和等待时滚动。配对电脑使用合成的 DSH 响应，验证后台轮询和翻页请求交错返回时的表现。分享入口使用模拟 Android 桥和隔离的 SQLite，覆盖切到工作台再回来时草稿和来源提示的恢复。测试不连接真实电脑或调用外部模型。
- `workbench` 同时验证项目查找与重名识别、项目摘要复制、待整理筛选。项目查找也会进入当前构建，连接临时本地服务验证。
- 项目捕获可从正文或投递回执带到探索。验收会核对手动确认前没有写请求、替换与保留草稿两条路径、切页后工作台进度草稿仍在，以及确认时只提交所选标题和正文。
- `learning` 包含错题自测单。脚本会在隔离的浏览器上下文中检查预览、复制失败恢复及实际下载的 Markdown，下载件只含合成题目。
- `plans` 包含单条已保存日程的本地日历导出。三个时区分别检查全天与定时日程、备注选择、冲突保护及实际下载的 .ics 文件。验收不调用系统日历。
- `plans` 还会在临时 SQLite 中装入 103 条同一时刻的周期报告，检查翻页、打开未核对的历史报告、后台刷新和读取失败恢复。翻页不触发新任务。
- `settings` 检查设置分组、模拟渠道更新及示例插件的导入、权限和管理。插件在隔离服务中打包和启用，示例目录和打包脚本也纳入源码摘要。
- `shell` 检查导航、窄栏和单色图标。整组运行会忽略单项调试用的页面、尺寸、种子和精简检查开关。
- `pages` 分别执行正常数据、密集与异常数据、空数据三轮。对应 10、3、2 个视口与主题组合，每轮独立运行和记录。缺少结果时，即使脚本退出码为 0 也会停止。
- `electron` 组或 `all` 需要设置 `ASTRAL_ELECTRON_PATH` 指向本地 Electron 可执行文件。它验证 1024×640 和 380×620 窗口的深浅主题。
- 每个任务仍在独立子进程中启动各自的浏览器和合成数据。有些直接运行 `dist`，有些在内存中构建真实组件。请在相同检出上先构建，再跑验收。期间不要改动源码或重新打包。命令不会安装依赖、连接生产、启用设备或调用付费模型。

### 消息投递与手机栏目

- `delivery` 复查星屿与 Pi 之间的投递核对、附件取回、等待前一条回执、拒绝及原编号重试。合成电脑会话检查触屏和键盘、设备及项目回执。与 `pa` 一起运行只执行一次相同脚本。 星屿与 Pi 的 16 种场景在 320px 与 1024px 各验证一次，覆盖刷新取回和并发核对的两种回包顺序。报告中的 A、B、C 按首次出现的不同请求编号分配。同一字母表示沿用原编号。验收会比对实际提交序列和查询次数，重复记录或缺少任一场景均失败。
- `mobile` 检查 4 组移动层级、4 组栏目键盘与动效设置，以及 3 种尺寸的浅深主题在常规和空数据下的表现。验收过程忽略 `ASTRAL_SECTIONS_EMPTY` 和 `ASTRAL_LAYERS_MATRIX` 的单项调试覆盖。
- 两组均读取子进程报告，缺少必测的视口、主题或交互组合会判失败。报告的 `combinations` 记录组合数，栏目和层级另列 `checks`。

## 单项浏览器验收

领域入口接受场景名及原来的参数，使用 `--list` 可查看场景。

```sh
node scripts/verification/pa-suite.mjs pa-chat dist /tmp/astral-pa-chat
node scripts/verification/explore-suite.mjs explore-local-find /tmp/astral-local-find --demo
node scripts/verification/learning-social-suite.mjs learning-review dist /tmp/astral-learning-review
node scripts/verification/mail-schedule-suite.mjs agenda-calendar-export dist /tmp/astral-agenda-export
node scripts/verification/platform-shell-suite.mjs settings-groups dist /tmp/astral-settings '375x812:dark'
```

PA、Explore、内容页、Shell、图标、应用更新、工作台和全站演示的常用命令仍可直接运行。社交页的正常、密集与空数据轮次仍通过 `pages-browser.mjs` 执行。发布领域用 `release-suite.mjs` 串行执行候选升级、更新界面和回执验收，具体参数见[本地发布验收套件](candidate-deploy-drill.md#本地发布验收套件)。

以下命令均从仓库根目录运行，表内命令前加 `node scripts/verification/`。省略可选位置参数时沿用各场景原来的默认值。

| 原脚本 | 当前调用 |
| --- | --- |
| `pa-chat-browser.mjs` | `pa-suite.mjs pa-chat dist <输出目录>` |
| `pa-archive-browser.mjs` | `pa-suite.mjs pa-archive dist <输出目录>` |
| `pa-conversation-history-browser.mjs` | `pa-suite.mjs pa-conversation-history dist <输出目录>` |
| `pa-agentcore-browser.mjs` | `pa-suite.mjs pa-agentcore dist <输出目录>` |
| `pa-unsent-drafts-browser.mjs` | `pa-suite.mjs pa-unsent-drafts dist <输出目录>` |
| `pa-resources-browser.mjs` | `pa-suite.mjs pa-resources dist <输出目录>` |
| `pa-material-focus-browser.mjs` | `pa-suite.mjs pa-material-focus dist <输出目录>` |
| `pa-material-agenda-browser.mjs` | `pa-suite.mjs pa-material-agenda dist <输出目录>` |
| `pa-material-recovery-browser.mjs` | `pa-suite.mjs pa-material-recovery dist <输出目录>` |
| `pa-excerpts-browser.mjs` | `pa-suite.mjs pa-excerpts dist <输出目录>` |
| `pa-plan-browser.mjs` | `pa-suite.mjs pa-plan dist <输出目录>` |
| `pa-plan-dates-browser.mjs` | `pa-suite.mjs pa-plan-dates dist <输出目录>` |
| `choice-search-browser.mjs` | `pa-suite.mjs choice-search dist <输出目录>` |
| `briefing-editor-browser.mjs` | `pa-suite.mjs briefing-editor dist <输出目录>` |
| `pa-links-browser.mjs` | `pa-suite.mjs pa-links dist <输出目录>` |
| `pa-recall-browser.mjs` | `pa-suite.mjs pa-recall dist <输出目录>` |
| `pa-recall-sources-browser.mjs` | `pa-suite.mjs pa-recall-sources dist <输出目录>` |
| `explore-excerpt-export-browser.mjs` | `explore-suite.mjs explore-excerpt-export <输出目录> [--demo]` |
| `explore-reading-outline-browser.mjs` | `explore-suite.mjs explore-reading-outline <输出目录> [--demo]` |
| `explore-local-find-browser.mjs` | `explore-suite.mjs explore-local-find <输出目录> [--demo]` |
| `explore-reading-position.mjs` | `explore-suite.mjs explore-reading-position <输出目录>` |
| `explore-open-lesson-browser.mjs` | `explore-suite.mjs explore-open-lesson <输出目录>` |
| `explore-open-memory-browser.mjs` | `explore-suite.mjs explore-open-memory <输出目录> [--demo]` |
| `explore-insight-draft-browser.mjs` | `explore-suite.mjs explore-insight-draft <输出目录>` |
| `explore-question-drafts-browser.mjs` | `explore-suite.mjs explore-question-drafts <输出目录>` |
| `explore-memory-link-browser.mjs` | `explore-suite.mjs explore-memory-link dist <输出目录>` |
| `mail-compose-draft-browser.mjs` | `mail-schedule-suite.mjs mail-compose-draft <输出目录>` |
| `agenda-draft-browser.mjs` | `mail-schedule-suite.mjs agenda-draft dist <输出目录>` |
| `agenda-resume-browser.mjs` | `mail-schedule-suite.mjs agenda-resume dist <输出目录>` |
| `agenda-find-browser.mjs` | `mail-schedule-suite.mjs agenda-find dist <输出目录>` |
| `agenda-limit-browser.mjs` | `mail-schedule-suite.mjs agenda-limit dist <输出目录>` |
| `agenda-calendar-export-browser.mjs` | `mail-schedule-suite.mjs agenda-calendar-export dist <输出目录>` |
| `cycle-editor-browser.mjs` | `mail-schedule-suite.mjs cycle-editor dist <输出目录>` |
| `cycle-confirm-browser.mjs` | `mail-schedule-suite.mjs cycle-confirm dist <输出目录>` |
| `cycle-history-browser.mjs` | `mail-schedule-suite.mjs cycle-history dist <输出目录>` |
| `cycle-receipts-browser.mjs` | `mail-schedule-suite.mjs cycle-receipts dist <输出目录>` |
| `learning-attempt-browser.mjs` | `learning-social-suite.mjs learning-attempt dist <输出目录>` |
| `learning-grade-order-browser.mjs` | `learning-social-suite.mjs learning-grade-order dist <输出目录>` |
| `learning-library-find-browser.mjs` | `learning-social-suite.mjs learning-library-find dist <输出目录>` |
| `learning-next-question-browser.mjs` | `learning-social-suite.mjs learning-next-question dist <输出目录>` |
| `learning-review-browser.mjs` | `learning-social-suite.mjs learning-review dist <输出目录>` |
| `learning-practice-sheet-browser.mjs` | `learning-social-suite.mjs learning-practice-sheet dist <输出目录>` |
| `learning-wrong-find-browser.mjs` | `learning-social-suite.mjs learning-wrong-find dist <输出目录>` |
| `learning-wrong-receipts-browser.mjs` | `learning-social-suite.mjs learning-wrong-receipts dist <输出目录>` |
| `learning-wrong-source-browser.mjs` | `learning-social-suite.mjs learning-wrong-source dist <输出目录>` |
| `lazy-page-browser.mjs` | `platform-shell-suite.mjs lazy-page dist <输出目录>` |
| `settings-groups-browser.mjs` | `platform-shell-suite.mjs settings-groups dist <输出目录> [视口:主题,...]` |
| `pet-avoidance-browser.mjs` | `platform-shell-suite.mjs pet-avoidance dist <输出目录> [视口:主题,...] [--legacy]` |

### 桌宠暂停与旧版交互

`pet-avoidance` 默认使用当前构建，覆盖 7 个视口与主题组合。检查对话、工作台、邮件、设置以及写入旧桌宠位置与启动页后重新加载的状态。每种组合使用独立的合成账号。

传入暂停桌宠前的构建目录并加 `--legacy` 可以复跑旧版桌宠的浮动、拖动避让、停靠和召回，以及旧版手机上的隐藏检查。可用 `4da3555cd42b1d7ca947804f6cb2543bd17ea526` 的构建作为旧版输入。

```sh
node scripts/verification/platform-shell-suite.mjs pet-avoidance dist /tmp/astral-pet-paused
node scripts/verification/platform-shell-suite.mjs pet-avoidance /path/to/legacy/dist /tmp/astral-pet-legacy --legacy
```

## 判读结果

整组验收固定使用当前检出和完整矩阵。子进程会忽略 `ASTRAL_CONV_APP_ROOT`、`ASTRAL_CONV_MATRIX`、`ASTRAL_WORKBENCH_SCENARIO` 和 `ASTRAL_PROGRESS_SCENARIO/THEME/WIDTH`。报告中的 `ignoredOverrides` 仅列出被忽略的变量名。浏览器和驱动路径仍有效。若只想调试一个场景，可直接运行相应的浏览器脚本。

每次运行会创建独立临时目录并打印路径。可在命令末尾加 `--out /绝对路径/全新目录`，父目录须存在。输出应放在构建和受检源码目录之外，也不能复用旧的结果目录。

加 `--build` 时会先执行普通 `npm run build`，覆盖原有 `dist` 和相应的本地生成资源。它会将强制演示开关设为关闭，构建记录保存在同目录的 `build.log`。构建失败或未重写入口时不会启动浏览器。省略此参数可继续复用已有构建。`all` 按列出的顺序执行全部验收组，包含 Electron。

`report.json` 记录启动时的 Git HEAD、工作树是否有未提交改动、Node 版本、源码与构建目录摘要和每项运行状态。非 Git 源码包的检出信息为空。每项的输出在同名目录和同名日志中。

源码摘要覆盖前端入口与源码、共享模块、服务端、验收脚本、管家演示数据及根部的 package、锁文件、TypeScript 和 Vite 配置。每个子进程结束后再次核对，内容变化会终止验收。该检查不追踪依赖目录、环境变量、所有生成资源，也不能识别在两个检查时点之间改动又恢复的内容。复用已有构建时，摘要无法单独证明构建来自哪份源码。

单项超时上限为 10 分钟。一旦脚本失败、构建摘要或检出提交发生变化，本次验收以失败退出。后续项目保留为 `pending`。进程意外中断留下的 `running` 也不能计入通过。仅当总状态为 `passed` 且进程退出码为 0 时，所选脚本均已通过。真机、签名、生产部署与全量单测需另行验收。
