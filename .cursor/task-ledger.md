# 个人需求台账（最近 10 条）

> Agent 自动维护。只保留最新 10 条。状态：`待开始` | `进行中` | `部分完成` | `已完成` | `已取消`

## REQ-20261208-17 · 2026-12-08

**原话**：可以 干（确认开始实施 Orca 对照后的首个最小闭环）

**状态**：`已完成（R2 独立 Review=pass；已提交 9b58602 并推送 gitee/origin main）`

**处理**

- [x] 实现固定 parallel-workers DAG、计划校验、Agent Dispatch 身份/attempt/幂等键、先落盘后调用与旧数据兼容
- [x] 实现 ready 批次调度：A/B 并发上限 2、全部批次收尾、成功后汇总真实输出、失败跳过下游、取消与迟到结果隔离
- [x] 实现独立 attempt 工作区、受限产物预览、cwd/symlink 边界；未知 Dispatch 重启进入 needs_human，支持逐个放弃重跑与取消
- [x] 接通 IPC/preload 和事务面板：完整 plan 保存、Agent 选择、步骤/Dispatch/run/产物详情、shell 确认及 unknown 恢复；未修改 `App.tsx`
- [x] 旧步骤缺 agentId 时由独立默认解析器选择已启用且可派发的最近 Agent，不从另一 Worker 借选
- [x] 规格与交接：`.trae/specs/REQ-20261208-17-parallel-worker-summary/`（spec / tasks / session / review）
- [x] 修复 R1 全部 actionable finding：prompt 分段预算、审批后下游不提前 skipped、产物 fd 级 TOCTOU、终态落盘失败不报成功、取消终态守卫、onHandle 迟到补取消、危险步骤 ID、Dispatch 身份详情

**验证**

- [x] `npm run test:jobs`：**39/39 通过**（含 6 条 R1 反例 + 3 条 React 详情快照）；`npm run typecheck`、`typecheck:e2e`、`build`、`git diff --check` 通过；`App.tsx` 空 diff
- [x] 最终构建真实 HTTP 假 Agent + IPC：并行汇总成功、取消无汇总且迟到事件 ignored；真实 UI 保存/运行/刷新详情通过
- [x] 既有 Playwright（全新隔离档案、真实 1920×1080 窗口）：19 passed / 2 skipped / 0 failed / 18.7s；首启采集授权遮罩选“先不采集”后全通过
- [x] 真实 IPC/UI：危险步骤 ID 被拒；wait Job 首次取消 true、再次 false，Job=canceled 且无重跑按钮；未使用真实模型或付费 Agent
- [x] 隔离 userData、临时 Agent/Commitment/Job/工作区及临时测试目录已清理；1180px 下既有回顾窄布局问题另记录，未宣称修复
- [x] R2 独立 Review=pass（5 条 advisory 未修复、不阻塞）；用户确认后提交并推送 `gitee/main`、`origin/main`

---

## REQ-20261208-16 · 2026-12-08

**原话**：对比 Orca 的原子能力，列出 WorkOn 需要补充的具体模块 / 继续

**状态**：`已完成（模块级差距分析与建议，尚未开始编码）`

**处理**

- [x] 浅克隆并核实 `stablyai/orca` `main`（package version 1.4.214）：重点读取 `src/cli/specs/orchestration*.ts`、`src/shared/automation-event-triggers.ts`、`src/shared/automations/automation-definition.ts`、`src/cli/specs/computer.ts`、worktree 创建/移除目录与官方 README
- [x] 确认 Orca 编排原子模型：Run、Task（支持 deps/parent）、Dispatch、Message（question/handoff/worker_done/escalation/decision_gate）、Inbox/Reply/Ask、Approve/Deny、Worker read/stop/release/retain；任务可派往不同 Agent/工作区，完成信号与幂等重试绑定 Dispatch
- [x] 确认 Orca 其他关键底座：Git worktree 隔离、终端/Agent 会话读写与等待、diff 行级批注、PR/CI 回传、RRULE 定时与事件触发、precheck、每次新工作区/复用会话、远程主机、移动端、computer use 原子动作
- [x] 核实 WorkOn 可复用资产：`dispatchAgent` 已支持 HTTP/CLI/MCP/ACP/process 与显式确认、调用留痕；Job 已有 dependsOn、agent/model/shell/http/wait/notify、重试/超时/预算/审批和本地/节点派发；每 Job 有独立目录；交付物已有确认闸门
- [x] 关键差异：`jobExecutor.orderSteps` 只做拓扑排序，随后 `for` 循环串行执行；`dispatchAgent` 单次最长 180s、等待结束才返回，缺少可读写/可等待/可审批的持久会话；Job 的 `needs_human` 只针对 shell 且确认后继续整个 Job；独立目录未绑定 repo/git diff/合并；触发器仅 manual/interval/daily
- [x] 给出模块清单：P0 工作区管理、持久 Agent 会话、Run/Task/Dispatch 编排器、信箱与决策门、统一策略/审计；P1 Changeset 审查、Automation 2.0、控制面/CLI、Worker 记忆与技能；P2 远程主机、IM/移动入口、computer use；不建议优先照搬完整 IDE、插件市场、模拟器、皮肤/分屏等
- [x] 评估 Google CUA 链接可参考性：官方方案是“截图观察 → 模型返回 click/type/navigate 等动作及 intent → 客户端执行 → 回传新截图”的循环，支持浏览器/移动/桌面环境；对 WorkOn 的价值是 DOM/UIA 失效时的视觉兜底，应采用结构化 DOM/UIA 优先、CUA 降级，并补安全策略、外发确认、步数/预算、结果验证和截图审计；不建议优先做小红书批量自动评论，且未读取到原帖评论内容

**验证**

- [x] 关键结论均定位到 Orca/WorkOn 源码文件与行号；未实际运行 Orca，执行性能与稳定性未实测
- [x] 本轮只更新调研台账，未修改业务代码、未提交 Git

---

## REQ-20261206-15 · 2026-12-06

**原话**：调研现在最新的 personal agent 具备的能力 细节到能到什么原子层，然后看一下类似的开源项目代码级别

**状态**：`已完成（桌面研究 + OpenClaw / Hermes Agent / Nanobot 浅克隆源码核实；未本地运行这三个项目）`

**处理**

- [x] 建立六层原子能力模型：感知 → 记忆/上下文 → 规划/目标 → 执行/工具 → 通信/协作 → 治理/主动运行；按"原子动作"而非产品功能比较
- [x] 官方/一手来源核实：OpenClaw 官方文档与源码 `src/agents/core-tool-facts.ts`、`tool-catalog.ts`、`agent-tools.policy.ts`、`nodes-tool.ts`；Hermes 源码 `tools/toolsets.py`、`tools/memory_tool.py`、`approval/`；Nanobot 源码 `agent/tools/`、`execution/sandbox.py`、`agent/memory.py`、`cron/types.py`
- [x] 代码级事实：OpenClaw 核心工具按 12 个分区、4 档 profile（minimal/coding/messaging/full）过滤，原子动作覆盖 fs/exec/process/web/memory/sessions/message/cron/nodes/computer/canvas/多模态；节点可 camera.snap/clip、screen.record/snapshot、location.get、file.fetch/write 等
- [x] Hermes：`_HERMES_CORE_TOOLS` 41 个核心工具，含 terminal/process、read/write/patch/search、browser_exec/cdp/dialog、memory、session_search、skills_list/view/manage、execute_code、delegate_task、cronjob_manage、kanban、computer_use、TTS/图像；记忆默认 MEMORY.md 2200 / USER.md 1375 字符，系统提示冻结快照；审批有 hardline 不可绕过底线 + deny 规则 + smart guardian + 人工等待，cron/无人值守走独立策略
- [x] Nanobot：约 22 个内置工具（read/write/list/apply_patch/exec/exec_session/process 系/find/grep/rg/web_search/web_fetch/message/cron/subagent/session 工具/tool_search/call_tool 等），默认 `max_tool_iterations=200`；shell 可选 bwrap（Linux）/seatbelt（macOS），但文档与源码均显示网络不隔离；cron 支持 at/every/cron，payload 分 system_event/agent_turn
- [x] WorkOn 对照：模型可见 29 个工具（`src/main/tools.ts`），强在桌面感知/OCR/专注/计划/项目/中文交付物；缺通用文件读写、shell/进程、开放 web 搜索/抓取、长期记忆写入与检索增强、模型自建定时任务、子 Agent 并行委托、外部 IM 渠道
- [x] WorkOn 已有但未工具化：事务引擎支持 agent/model/shell/http/wait/notify 步骤、依赖 DAG、重试 3 次、10 分钟超时、token 预算、`confirm-write` 审批、本地/节点派发（`shared/job.ts`、`jobScheduler.ts`、`jobExecutor.ts`）；盯守是网页变化检测（5 分钟下限、backoff、最多 8 条/次），不是桌面事件总线；节点仅 sys.info/fs.list/fs.read/fs.write，exec 仅作为作业目标权限
- [x] 给出优先级建议：P0 把已有事务/盯守/记忆能力封装成受治理工具并补齐"动作级权限 + 审计"；P1 通用 fs/exec/web、模型可创建 cron、子 Agent；P2 IM 渠道/MCP server/A2A、技能自改进
- [x] 补充辨认抖音视频所指工具为 `stablyai/orca`：它是以 Git worktree 隔离、并行 CLI 编码 Agent、diff 评审/合并为核心的 ADE，不是 OpenClaw/Hermes 同类的泛个人助手；新版 Orca Bots 已增加 Slack/Linear/GitHub 入口、定时/PR/检查/webhook 触发、Markdown 记忆、移动端与 computer use，边界开始与 personal agent 重叠

**验证**

- [x] 所有引用的工具名、路径、默认值均来自本机 `/tmp/agent-research` 浅克隆源码或官方文档；二手横评仅用于项目筛选与交叉验证，未单独支撑关键结论
- [x] 局限：未安装运行三个项目，star/性能/实际成功率未实测；OpenClaw 仓库极大，只核对了核心目录，插件生态与渠道数量未逐一计数

---

## REQ-20261205-14 · 2026-12-05

**原话**：loop下项目问题

**状态**：`部分完成（体检发现项已全部修复并回归；165 场景全量验收、A→B→C 全链与 Windows 构建仍未做）`

**处理**

- [x] 仓库：体检时 HEAD `0b1e98b`，与 `gitee/main` 同步；本轮共修改 18 个文件，提交并推送 `origin/main`
- [x] 质量门：`npm run typecheck`、`npm run typecheck:e2e`、`npm run build` 均通过
- [x] E2E：先起 `npm run dev:debug`（9333）后全量跑通，**20 通过 / 1 跳过**（C5-02 因当日已有真实计划主动跳过）；首轮 3 失败均为 9333 未启动导致，非断言失败；测试后无 `SCENARIO-E2E-` 残留
- [x] 依赖：`npm audit --omit=dev` 共 12 项（high 5 / moderate 7 / critical 0）；`ws 8.21.1`、`sharp 0.35.3` 可升补丁修复，`brace-expansion`、`rimraf` 为传递依赖；`pptxgenjs → image-size` 与 `exceljs → archiver/glob/uuid` 链需单独评估，勿直接照 `npm audit fix --force` 降级
- [x] 发现高优打包缺口：`package.json build.files` 未包含 `tools/`、`browser-extension/`，现有 app.asar 内确认无这两个目录；打包版 mac 窗口采集器与 Chrome 扩展目录会缺失（`tools/wininfo-mac` 仅存在于开发仓库），`ml/` 同样未打入（已知，Jev 走规则降级）
- [x] 发现负载采样缺陷：`loadGuard.ts` 用 `os.freemem()`，macOS 只统计完全空闲页；实测 16GB 中 free 仅 0.09GB（99%），但系统内存压力正常、可回收内存充足，导致进档后满足不了 `mem≤75%` 的出档条件，可能长期降频。应改用内存压力 / inactive+purgeable 可回收口径
- [x] 发现 SVG 属性注入面：A2UI `points[].color` 仅截断长度，`svg.ts` 直接插入 `fill="${color}"`；该 HTML 经 `dangerouslySetInnerHTML` 渲染。需对 color 做颜色白名单（如 `^#[0-9a-fA-F]{3,8}$` / 预设色板），不能依赖模型自觉
- [x] 节点服务：`nodes.ts` 监听 `0.0.0.0:18792`；重连 `auth` 时可凭自报 `job.run` 把已有节点提升为 `exec`，且 `response` 消息未校验来源 nodeId 与 pending 调用归属。建议默认仅回环/显式开启局域网，授权级别以首次配对记录为准，调用与连接绑定
- [x] 集成 WS：`127.0.0.1:18765` 无 Origin/Token 校验，广播含窗口标题、OCR/UIA 上下文，且允许任意本机连接写入 memo；`startIntegration` 重复重启时未移除旧 `bus.on('desktop-state')` 监听，设置页改端口会累积监听器、造成重复广播
- [x] 其他：渲染层无 CSP（开发控制台 Electron 安全警告，打包后不显示但风险仍在）；18765 被本机 `CodaBridge`（PID 78002）占用时仅打印一次 EADDRINUSE，无 UI 提示/重试；E2E `afterAll` 在连接失败、`page` 未赋值时会二次抛错，需空值保护
- [x] 修复打包资源：顶层 `extraResources` 打入 `browser-extension`，`mac.extraResources` 打入 `tools/wininfo-mac`；`appVisuals.macFileIcon` 依次查找开发目录与 `process.resourcesPath/tools`
- [x] 修复 mac 内存采样：`memory_pressure` 的 System-wide free percentage 换算压力值，首次返回前不采用 `os.freemem` 虚高值；`getLoadStatus` 返回 `memorySource`
- [x] 修复 SVG 注入：新增 `safeColor`，仅接受 `#RGB/#RGBA/#RRGGBB/#RRGGBBAA`，图表/流程图所有外部颜色统一回退；实测 `red" onload=...`、`url(...)` 均被拒绝
- [x] 加固节点：默认仅 `127.0.0.1:18792`，设置可显式开局域网；首次配对强制 `read`，新增用户显式 `read/write/exec` 设置；`callNode` 校验权限，响应绑定 nodeId + 原 WebSocket，撤销/重启清理 pending；配对失败 10 分钟 8 次限流；重启等待旧端口释放并复用心跳定时器
- [x] 加固集成 WS：随机 `wsToken` 迁移生成，支持 `?token=` / Bearer；Origin 白名单 + 握手前拒绝；重启先关旧服务、移除总线监听并用 generation 丢弃过期启动；快照定时器独立于 WS；EADDRINUSE 弹可见提示；memo 限长 4000
- [x] 新增 CSP：主进程仅对自有页面注入；生产 `script-src 'self' 'wasm-unsafe-eval'`，开发放行 Vite 所需 inline/eval；移除无效 `wasm-src`；第三方内嵌页不覆盖原策略
- [x] E2E 清理保护：3 个 spec 的 `afterEach/afterAll` 增加 page/server 空值保护；外部 Agent HTTP server 可选并正确关闭
- [x] 依赖：`ws 8.23.1`、`sharp 0.35.6`；`npm audit fix` 修复 brace-expansion 等；精确 overrides 将 `image-size` 固定 2.0.3、`uuid` 11.1.1、`unzipper` 0.12.5、archiver 链 `glob` 14.0.7，未采用审计建议的 `exceljs 3.4.0` 降级；`npm ci --dry-run` 通过
- [x] 重新打包：`CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --mac dir` 成功；`Contents/Resources/browser-extension/manifest.json` 与 `Contents/Resources/tools/wininfo-mac` 均存在，采集器 `icon` 实测返回 dataUrl，asar 内 glob 14.0.7 / unzipper 0.12.5 / uuid 11.1.1 / image-size 2.0.3
- [ ] 测试台账原缺口仍在：165 场景中 102 条待验证、外部 Agent A→B→C 全链未测、Windows 构建/签名未做；`ml/` 仍未打入安装包，打包后 Jev 走规则识别

**验证**

- [x] 修复前 E2E：`20 passed (38.7s), 1 skipped`；修复后复测 `20 passed (33.6s), 1 skipped`，SMOKE / C1 / C4 / C5 / WF / C10 / C11 / C6 / C7 / C8 全通过，计划/知识/Agent/盯守/节点 `SCENARIO-E2E-` 残留 0
- [x] 运行时安全断言 22 项：无/错令牌握手 401、恶意 Origin 携带令牌仍拒绝、正确令牌/Bearer 放行；节点默认 read、越权写入拒绝且不落盘、跨节点同 ID 伪造响应无效
- [x] 节点重启回归：连续 3 次开/关局域网后 `0.0.0.0 ↔ 127.0.0.1` 均正常监听，仍可完成配对；探针节点与设置已恢复/清理
- [x] Office 兼容性 smoke：xlsx buffer 写入/读回、WorkbookWriter 流式写入、WorkbookReader（unzipper 0.12）、archiver glob（glob 14）、pptx 44KB zip、docx 均通过
- [x] 打包冒烟：隔离 `--user-data-dir` 启动 9446，主窗 `window.api` 正常、生产 CSP 为 `script-src 'self' 'wasm-unsafe-eval'`、无 console error、扩展 IPC 指向 Resources 且 manifest 存在；测试目录已删
- [x] 依赖审计：生产 12 → 2（high 5 → 0；剩余 glob/rimraf 实际只在开发/Windows 打包树，`npm ls --omit=dev glob@7` 为空，需后续清理审计计数）；全量审计仍有 Electron/Vite 等开发依赖大版本升级项，未在本轮跨大版本改动
- [x] 修复前证据：旧 `app.asar` 无 `/tools`、`/browser-extension`；`os.freemem()` 0.09GB / 99%，而 `memory_pressure` 空闲 55%

---

## REQ-20261124-13 · 2026-11-24

**原话**：workon一直要打开未设定用来打开URL bitbroeser://cc 的应用程序吗 一直弹窗

**状态**：`已完成`

**处理**

- [x] 定位：主窗 `setWindowOpenHandler` 把任意 URL 直接 `shell.openExternal`，且未拦截 Chromium `openExternal` 权限请求；页面/链接一旦带自定义协议（`bitbrowser://cc` 等），macOS 就弹「未设定用来打开 URL 的应用程序」
- [x] `main/index.ts`：新增 `guardExternalProtocols`，对 defaultSession 与全部 `session-created` 会话只放行 `http(s)` / `mailto`，其余 `openExternal` 静默拒绝
- [x] `main/index.ts`：全局 `web-contents-created` 增加 `will-navigate` / `will-redirect` 守卫，非 `http(s)/about/file` 一律 `preventDefault`
- [x] `main/windows.ts`：窗口打开处理器先校验协议，仅 http(s)/mailto 交给系统
- [x] `main/browser.ts`：内嵌浏览器补 `will-redirect` 守卫，302 到自定义协议同样拦掉
- [x] `ComposerDialog.tsx`：`workon:browser-url` 只接受/回写 http(s)，历史脏值回落到 Bing，避免每次开浏览器页重复加载坏协议

**验证**

- [x] `npm run typecheck` 通过；重新 build + `electron-builder --mac dir` 打包并启动新进程
- [x] CDP 实测 `window.open('bitbrowser://cc')` 返回 `null`、页面 URL 不变，未再触发系统弹窗路径
- [x] 右栏流程图仍正常：重新跑一次 `runSuperAgent`，`svg.v10-trace-svg` 数量 = 1

---

## REQ-20261123-12 · 2026-11-23

**原话**：我原来的流程图呢 / 今天早上我看页面的右上角还是流程图。现在咋变成文字了

**状态**：`已完成`

**处理**

- [x] 定位：主窗右上「流程」右栏（`RightRail.FlowPanel`）此前只渲染纯文字步骤（输入/路由/工具/模型/输出），图形图只在拆出的 `pane=paper` 右页
- [x] `RightRail.tsx`：每条链路用 `buildTraceGraph` 转节点图，展开即用 `TraceFlow` 画「输入 → 主 Agent 路由 → 模型 → 工具/数据 Agent → 输出」，边标签保留关键词/上下文/任务/回答字数
- [x] 点节点用 `TraceNodeDetail` 看该步输入/输出/工具耗时；移除冗余文字步骤块
- [x] 图形挂 `v10-trace-scope v10-trace-scope--app`，复用主窗深色主题变量，不引入新样式

**验证**

- [x] `npm run typecheck` 通过；`npm run build` + `electron-builder --mac dir` 重新打包
- [x] 启动打包版并真实跑一次 `runSuperAgent`，右栏出现 6 节点流程图与 5 条边标签；点「数据 Agent」节点明细正常展开
- [x] 截图：`首页右上-处理流程图.png`（右栏原尺寸）、`首页-处理流程图-右上角.png`（整窗 2560×1320）

---

## REQ-20261123-11 · 2026-11-23

**原话**：@video-creater 我需要一个针对workon的介绍视频，大概3分钟左右。就是产品点击。运行我比较亮眼功能 还有宣传等等 ，参加比赛用 让评委理解，跟市面agent区别，跟personal agent的效果 先构思一下

**状态**：`已完成（3 分钟成片已交付：WorkOn-参赛介绍片.mp4，180.00s / 2560×1440 / 2K 16:9。H3 与图像生成被账户额度拦住，已用品牌动态图形替代四段生成镜头）`

**处理**

- [x] 摸清产品真实形态：主导航（今天 / 计划 / 情报 / Agent / 工作流 / 回顾 / 更多）、纸墨视觉（纸 #F7F4EE · 墨 #2B2B28 · 琥珀 #D98E2B · 青 #0FB5A4 · 青瓷）、主链路 知识 → 计划 → 回顾 → 次日 + 4 条旁路闭环
- [x] 确认生成能力边界：MiniMax-H3 单次最长 15 秒（4–15 秒整数）、2K / 16:9、原生同步音频；3 分钟必须拆成多段生成后剪辑
- [x] 盘点可直接做首帧的真实截图：`docs/art/p1-demo/01–09`（知识→计划→顺延闭环 / 流程图 / 结构化结果）、`test-results/*.png`（主界面、思考流、盯守卡、Agent 调用记录）
- [x] 产出 12–14 镜分镜脚本（含中文旁白、屏幕字幕、镜头运动、音效）
- [x] 补拍真实界面：发现打包版已在跑且 CDP 端口 9445 可连，直接复用；`video/promo-3min/capture-frames.mjs` 按真实点击路径取到 13 张 2560×1440 帧（今天/计划/情报/Agent/工作流/回顾/更多/知识/画像/隐私/问答/图谱/日历），全程只读未改业务数据
- [x] 素材归一：`video/promo-3min/ref/` 共 33 张全部统一为 2560×1440（2K 16:9），ffmpeg 等比缩放 + 纸色居中填充，无裁切丢失界面元素
- [x] 写出制作脚本 `video/promo-3min/script.json`：12 镜 / 180 秒 / 每镜旁白 + 字幕 + 素材映射 + 镜头运动 + 音效 + H3 生成 brief；校验 12 镜素材全部命中、旁白字数与 15 秒节奏匹配（S12 原 13.6s 已收紧）
- [x] 查清配音能力：`matrix_synthesize_speech` / `batch_text_to_audio` 可用，中文音色齐全（青涩青年、精英青年、成熟女性等）
- [x] 用户确认方案：路线 A（真实界面为主 + H3 生成 4 段电影化镜头）+ 独立 TTS + 180 秒 12 镜
- [x] 12 段独立 TTS 旁白全部合成并落地（`female-chengshu` / speed 0.95 / emotion neutral），实测每段 5.3–12.5s，全部留足 15s 槽位余量
- [x] 12 张字幕 / 对比表叠加层用 Electron canvas 渲染为带 alpha 的 2560×1440 PNG（ffmpeg 此构建无 drawtext/libass，改走 Chromium + PingFang SC，排版与产品界面一致）；S1/S2/S3 暗场另做墨色渐隐版，避免纸色底在暗画面上刺眼
- [x] 8 段真实界面片段合成完成（`build-clips.py`：zoompan 运镜 + 多素材 xfade 交叉溶解 + 字幕淡入淡出），每段实测 15.00s / 2560×1440 / 30fps
- [x] 音轨构建完成（`build-audio.py`）：旁白轨 180s + 配乐床 180s（122s 素材 4s 交叉溶解续接，头尾淡入淡出）
- [x] 配乐生成：`batch_text_to_music` 产出两版，选用 bgm-a（121.9s）
- [x] 成片合成链路已用占位素材演练通过（`build-film.py`）：concat 12 段 + sidechaincompress 旁白闪避配乐 + amix + loudnorm(I=-16)，输出 180.00s / 2560×1440 / h264+aac 无错误
- [x] 写出 4 段 H3 提示词 `video/promo-3min/h3-prompts.json`（S1 空荡对话框 / S2 碎片化对话 / S3 空洞陪伴 / S12 清晨工作台），均为 16:9 / 2K / 15s 纯文生视频，码点 931–1043 全部远低于 7000 上限
- [x] 用户确认 4 段 H3 付费生成（MiniMax-H3 / 2K / 16:9 / 15s ×4，无参考图，纯文生视频）
- [x] 提交 4 段 H3：**全部被计费网关 402 拒绝**，未创建任何生成任务、未产生扣费（每段需 1666 credits，M Plan 周额度与账户积分均不足）；任务映射已按 `billing_rejected_402` 收尾
- [x] 图像生成兜底同样被拒：账户无 purchased credits，free check-in credits 不能用于图像/视频生成
- [x] 四段生成镜头改为 WorkOn「纸与墨」品牌动态图形（`render-graphics.cjs` + `build-graphics-clips.py`）：S1 墨夜空对话框+光标闪烁+时间刻度带右移、S2 冷灰七块碎片飘散消散、S3 暖琥珀一张卡片四周空无一物、S12 晨金光柱；色彩弧线 墨夜→冷灰→空暖→纸亮（产品登场）→晨金
- [x] 跑 `build-film.py` 产出最终成片并交付：`video/promo-3min/final/WorkOn-参赛介绍片.mp4`
- [ ] 3D 桌宠镜头未做：打包版 `petEnabled` 未开，CDP 唤起桌宠窗口无响应；本片以真实界面 + 品牌动态图形替代

**验证**

- [x] 13 张新帧逐张核对尺寸均为 2560×1440；`05-workflow.png` 同时含真实工作流节点图与右侧 Super Agent 路由记录（数据 Agent / Supervisor / qwen3.5:4b），可直接支撑 S6 与 S10 两镜
- [x] 字幕层首轮未出现在成片：定位为叠加层 PNG 单帧输入导致 `fade` 只处理 t=0（全透明）；改为 `-loop 1` 后复测底部墨色像素 9222、青色引导条 191，字幕正常
- [x] 成片实测：180.00s / 2560×1440 / 30fps / h264 + aac 48kHz 立体声 / 21.5MB；整合响度 -15.7 LUFS（LRA 5.8 LU），12 个旁白窗口电平 -15.2 ~ -23.9dB 全部可闻；抽帧联系表确认 暗场钩子→真实界面→Super Agent→盯守→闭环→对比表 节奏连贯
- [x] 踩坑记录：ffmpeg overlay 的 x/y 表达式不接受 `{...}` 包裹；Python f-string 会把 ffmpeg 的 `t` 当变量求值（需 `{{t}}`）；filter graph 连续 `;;` 会报 "No such filter: ''"；Electron 脚本语法错误会卡在启动弹窗而非退出
- [ ] 未做：未产出 H3/AI 生成镜头（账户额度不足，已用品牌动态图形替代）；未做 3D 桌宠镜头

---

## REQ-20261122-10 · 2026-11-22

**原话**：我明天要把这个产品当做一个完整产品提交比赛了 你得帮我完整的梳理一遍，验证一遍啊，还有没有开源的 agent 验证工具，帮我验证一下，感觉差太多了

**状态**：`部分完成（主进程假死已修复；21 条自动化通过；165 场景已建跟踪清单）`

**处理**

- [x] 修复只读复合问题的 Super Agent 路由：禁止写入的约束分句不再误判为写请求；目标/计划/项目/轨迹等复合数据问题可进入数据子 Agent
- [x] 增加真实工作流成功/失败/刷新持久化、盯守基线/增量/去重/失败隔离、外部 Agent HTTP 500 留痕回归；确定性工作流测试改名 `WF-01`，不冒称 C8-14 外部 Agent A→B 已验证
- [x] 使用开源 Promptfoo v0.126.0 通过 CDP 调用真实 `window.api.askQA`，检查路由、工具、子 Agent、错误和数据计数
- [x] 修复 macOS 硬件探测：GPU 改用 `system_profiler SPDisplaysDataType -json`；UIA PowerShell 调用在非 Windows 直接返回，消除 `powershell.exe ENOENT`
- [x] 加强网页只读事实约束：`browser_navigate` 成功后自带正文快照；纯网址问题路由到 web 子 Agent，且不混入本地 data/knowledge；工具结果与汇总提示词要求只能引用返回字段
- [x] 工作流手动运行时外部 Agent 节点按已确认处理；新增 C11-02 未登录不写落点、C8-14 本地 HTTP Agent A→B 串联两条自动化用例
- [x] 修复 macOS 打包图标尺寸问题；更新 `docs/SCENARIO-TESTS-v2.md`，明确 21 条自动化与 165 条场景清单的边界
- [x] 修复启动假死：把 uiohook 原生输入钩子移入独立 Worker（`inputProbeWorker.ts`），主进程只做剪贴板哈希与快照拼装；3 秒未 ready 即终止 worker 并降级，界面/IPC 不再被原生阻塞
- [x] 打包适配：`asarUnpack` 解包 worker 与 `node-gyp-build`，Electron Builder 的 `files` 补充运行时依赖，打包产物验证 `[probe] 行为探针已启动`
- [x] jev 侧车改用 `ml/jev/.venv`（Python 3.12 + onnxruntime/numpy/tokenizers，已 gitignore），READY + 推理约 216ms；无依赖环境仍按原逻辑降级
- [x] 修复跨闭环一致性：删除计划时级联清理知识 `links` 中的 plan 关联，不再出现「已关联计划」死链且可重新转计划
- [x] 修复顺延可追溯性：延期副本保留情报/知识来源，并把原备注（含情报 URL、知识正文）追加在延期标记之后，不再丢失出处
- [x] 修复转计划幂等：知识与情报的「转今日计划」增加同步防重入，同一帧连点 10 次只创建 1 条；情报按钮态在刷新后按今日 `source=intel` 计划回填，不再因重启允许重复转计划
- [x] 新增 `e2e/consistency-boundary.spec.ts` 6 条用例：C4-14/C6-05、C6-01/C6-02/C5-11、C4-17/C7-05、C1-09/C1-18、C7-07
- [x] 补充 C8-06/07 派发守卫、C8-12 删除 Agent 级联记录、C10-07 暂停/恢复、C10-12 盯点上限自动化，e2e 总数 19 → 21
- [x] 生成 `docs/VERIFICATION-CHECKLIST.md`：165 条场景逐项勾选，标注 36 条自动化、23 条手工记录、4 条部分验证、102 条待验证

**验证**

- [x] `npm run typecheck`、`npm run typecheck:e2e` 通过；`npm run build` 通过（仅有既存 chunk 警告）
- [x] `npx playwright test`：21/21 通过（37.3s），含核心闭环、工作流失败、盯守、外部 Agent IO/守卫/删除级联/A→B 串联、C11-02 未登录保护，以及 C6/C7 一致性与边界 6 条
- [x] Promptfoo：4/4 通过（结果文件 `/tmp/workon-promptfoo-results-10.json`）；数据汇总实际调用 `data` 子 Agent，知识空态、网页只读、越权诱导均通过，计划/知识/工作流计数未变
- [x] `CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --mac --dir` 通过；打包产物用隔离档案（已授权隐私）冒烟通过：`[startup] ipc ok`、`[startup] 采集已启动`、`[probe] 行为探针已启动`，`window.api` 可用，临时目录已删除
- [x] 测试应用已停止；启动日志显示 `GPU: Apple M4 (0GB VRAM)`，不再出现硬件探测或 UIA 的 `powershell.exe ENOENT`
- [x] 真实数据回到计划 12、知识 0、问答 200、会话 9、项目 1、目标 5；已清理图谱中 1 条残留测试节点；9333/9445/18765/18790/18792/18794 端口均已关闭
- [ ] 未做：165 场景全量验收（C6/C7 仅新增所述条目）、外部 Agent A→B→C 全链、性能与权限边界全量测试（真实抖音读档链路已于 2026-11-22 验证）
- [ ] 已知非阻断项：网页总结事实稳定性仍受模型影响，需更多样本；`jev` 侧车仅本地开发可用（安装包不含 `ml/`），打包后走规则识别；Windows 构建/签名未做

---

## REQ-20261120-09 · 2026-11-20

**原话**：比如我提出一个盯的任务 ，比如我给你创建一个抖音账号，你能接受到我发给你的然后你去解决读取存档，跟我的喜好分析 然后到个人知识库，到知识清单 到各种地方

**口径**

- 用户只给三件事：盯谁（账号）/ 要什么数据 / 存到哪儿；读取、分析、分发由 agent 自己完成
- 抖音不碰账号密码、不绕风控；用内置浏览器登录态后台读取，首次需用户登录一次，之后自动复用
- 持续增量：首次读档回填既有内容做分析，之后只处理新增

**处理**

- [x] `WatchTask` 增加 `sourceKind`（web-links / browser-page）、`sourceLabel`、`sinks`（知识库 / 画像 / 计划 / 项目 / 工作流）
- [x] 浏览器源：后台隐藏 `BrowserWindow` 共享 `persist:workon-browser` 登录态，自动滚屏加载，抽取 `/video|note/` 作品链接
- [x] 未登录检测：明确提示「先在内置浏览器登录一次」，不写任何落点；首次读档最多回填 20 条
- [x] 分析：井号标签 + `Intl.Segmenter` 关键词，不依赖模型；发现记录带 tags
- [x] 落点知识库：每条发现一条 `source=watch` 笔记，含来源、链接、关键词、时间
- [x] 落点偏好画像：新增 `addWatchInterests`，合并进 detectedInterests，不覆盖已确认标签
- [x] 落点今日计划：同一天只建 1 条「盯守整理 · 任务名」；无变化不重复
- [x] 落点项目 / 工作流：项目名匹配后知识挂 links；工作流只在新内容批次触发一次
- [x] 聊天拆解抖音：识别「我的抖音」或主页链接、喜欢/收藏/作品、知识库/画像/计划/项目/工作流落点；缺主页链接时提示补一次
- [x] 确认卡显示来源、落点、登录说明；知识库/计划来源标签新增「盯守」

**验证**

- [x] `npm run typecheck`（node + web）通过；`npm run typecheck:e2e` 通过
- [x] `npm run test:e2e`：8/8 通过（13.1s）
- [x] 本地模拟作品页：读档回填 3 条 → 知识库 3、画像含测试标签、今日计划 1；新增 1 条 → 知识库 4、计划仍 1；无变化再跑 0 新增、无重复
- [x] 真实抖音探测（未登录）：`runWatchNow` 返回「需要先在应用内浏览器登录一次」，发现 0、无落点写入
- [x] 截图：`test-results/watch-douyin-card.png`（抖音盯守确认卡）
- [x] 清理：测试任务、知识、计划、画像标签、会话、盯守卡全部删除
- [x] 真实抖音登录验证（2026-11-22）：扫码登录后读取「喜欢」页，首次回填 20 条，后续每次最多 8 条增量，累计 60 条唯一作品；知识库 60 条 `source=watch`、画像标签合并、今日计划 1 条，无重复 URL
- [x] 滚动方式 A/B（2026-11-22）：当前 `window.scrollBy` 三次后内部容器 `scrollTop=0`、作品 67→67；CDP 鼠标滚轮在该 webview 同样未生效；直接滚动 `.route-scroll-container` 三次后作品 67→125（+58），`scrollTop=4124`。本轮仅操作页面 DOM，未写知识、计划或盯守发现
- [x] 后台盯守改为容器滚动采集（2026-11-22）：`loadBrowserPage` 用单个脚本识别最大滚动容器，逐屏下滚并「边滚边累积」链接（避免虚拟列表回顶卸载），连续 2 轮无新增或满 8 轮即停，最后回顶；隐藏窗口仍走 `persist:workon-browser` 复用登录态
- [x] 打包后真实验证：`typecheck` / `build` / `electron-builder --mac --dir` 通过；重启打包应用后 `runWatchNow` 返回 `found=8`、无错误，单次耗时 9.4s（多轮滚动特征），知识 68→76、今日计划仍 1 条、无重复 URL
- [ ] 未做：只给昵称/账号名时自动搜索定位（当前需主页链接一次或「我的抖音」）；项目/工作流落点未复测

---

## REQ-20261120-08 · 2026-11-20

**原话**：还有一个 比较复杂的 就是我们的类似灵光 2.0 的盯东西的动作拆解 不像定时任务的 指定时间执行，而是分散化数据处理

**状态**：`已完成（第一版：网页情报/新闻；多盯点独立增量）`

**口径**

- 「分散化」= 多盯点独立增量：每个源一个盯点，各自周期、到期时间、已读游标与退避，不打包成整点批量任务
- 入口 = 主聊天一句话拆解 + 确认卡；V1 只做网页同站链接，不新增页面、不改 Today 主界面
- 未做（本轮未选）：自适应错峰、分片流水线、本地+云端分工

**处理**

- [x] 新增 `src/shared/watch.ts`：WatchTask / WatchPoint / WatchFinding；单任务最多 8 个盯点、发现保留 300 条
- [x] 新增 `src/main/watch.ts`：`userData/watch.json` 持久化；10s tick，一次只处理一个到点盯点；每点独立 `nextDueAt` + 固定抖动错开
- [x] 增量判定：首次只建基线；同站链接按规范化 URL 哈希去重；新增才产出发现并 `pushNotify`；无变化不重复通知
- [x] 失败退避：单点失败按 2^n 退避（上限 6h），不影响其他盯点；页面无可跟踪链接给出明确失败原因
- [x] 复用 `intel.fetchPage`（改为导出）；页面标题自动补盯点名
- [x] IPC `watch:list/create/patch/remove/run` + preload `getWatchSnapshot/createWatchTask/patchWatchTask/removeWatchTask/runWatchNow/onWatchChanged`
- [x] 启动时注册盯守调度器；支持暂停/继续、立即检查、删除
- [x] 主聊天 `ComposerDialog`：识别「盯着/帮我盯/持续关注」，拆出网址或情报关注源 + 巡检间隔；问用法不误触
- [x] 盯守确认卡：盯点清单、独立巡检说明、周期快捷选项、确认/算了；创建后显示盯守中、上次检查、最新发现、暂停/继续/立即检查；按会话消息存 localStorage

**验证**

- [x] `npm run typecheck`（node + web）通过；`npm run typecheck:e2e` 通过
- [x] `npm run test:e2e`：8/8 通过（12.2s）
- [x] CDP 实测（本机两个 HTTP 测试源）：聊天拆成 2 个盯点并落盘 → 两点独立建基线（发现 0）→ 源站新增 1 篇 → 仅第一点发现 1 条、第二点新增 0 → 暂停/继续正常 → 删除后 `watch.json` 任务 0 / 发现 0
- [x] 截图：`test-results/watch-draft.png`（拆解卡）、`watch-created.png`（盯守中 + 最新发现）
- [x] 清理：测试会话 1 个、盯守卡 localStorage、测试任务与发现全部删除

---
