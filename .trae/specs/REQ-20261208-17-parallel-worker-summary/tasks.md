# 双 Worker 并行汇总闭环 - 实施计划

## Task 1: 扩展 Job / Dispatch 协议、校验与持久化
- **Status**: `completed`
- **Priority**: high
- **Depends On**: None
- **Description**:
  - 在 `src/shared/job.ts` 为 Agent 步骤补充 `agentId`、可选超时和并行组所需字段；为 `StepState` 增加当前 `dispatchId`、`attempt`、`resultRef` 等兼容字段。
  - 新增 Dispatch 状态与记录类型，覆盖 `dispatching | running | succeeded | failed | cancelled | abandoned`、幂等键、run ID、结果引用和错误。
  - 实现计划校验：步骤 ID 唯一、依赖存在、无环、汇总依赖合法；对未知步骤 / 非法依赖返回明确错误，不静默丢弃。
  - 在 `jobStore` 中持久化 Dispatch，提供按 ID / 幂等键 / Job+Step+attempt 查询、创建、条件终态转换和重启恢复所需查询；旧 Job 缺字段时使用默认值。
  - IPC 保存 Commitment 时调用同一校验，保留旧 plan 的读取兼容性。
- **Acceptance Criteria Addressed**: AC-4、AC-5
- **Test Requirements**:
  - `rule` TR-1.1: 重复 ID、缺失依赖、自依赖、环和非法汇总依赖均被拒绝，且不创建可执行 Job；有效旧计划与双 Worker DAG 通过。
  - `rule` TR-1.2: 旧版 `jobs.json` fixture 可初始化，缺少 Dispatch / attempt 字段的步骤仍可读取；Dispatch 创建与条件终态转换在重载后保持。
  - `rule` TR-1.3: 同一 `idempotencyKey` 只能对应一个 Dispatch；同一当前 attempt 的第二次终态更新返回“未推进”，首个结果不被覆盖。
- **Notes**: 关键写入先落盘再允许发起外部调用；保持 `jobs.json` 原子写与事件追加写。
- **Completion Evidence**（2026-12-09）:
  - 改动：`src/shared/job.ts`、新增 `src/shared/jobPlan.ts`、`src/main/jobStore.ts`、`src/main/ipc.ts`。
  - TR-1.1 pass：Node 测试覆盖重复 ID、缺失依赖、自依赖/环、非法汇总依赖、非法保存；有效 DAG 通过。
  - TR-1.2 pass：真实临时 `jobs.json` 写入后重新 `initJobStore()`，Dispatch / output / attempt 保留；旧记录读取时补 `dispatches=[]` 和 attempt 默认值。
  - TR-1.3 pass：同幂等键第二次创建返回原 Dispatch；重复终态 `applied=false, ignored=true`，首个 output 不被覆盖；旧 attempt 在新 Dispatch 启动后不能覆盖当前步骤。
  - 验证命令：esbuild 打包到 `/tmp/workon-job-tests` + `node --test run-task1.cjs`，3/3 通过；`npm run typecheck` 首次仅漏导入 `StepResultRef`，已修复，最终全量类型检查在 Task 5 前复跑。
  - 限制：当前测试通过 Electron app 测试桩使用隔离临时 userData；尚未接真实 IPC/E2E。

## Task 2: 建立可取消、可追踪的 Agent Dispatch 运行时
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 1
- **Description**:
  - 从 `dispatchAgent` 的单次调用逻辑中抽出可复用运行入口，返回本次 `runId` / 句柄，同时保持旧 `dispatchAgent` API、显式确认、8000 字限制、解释错误和 AgentRunRecord 留痕不变。
  - 新增 Dispatch runner：创建 attempt 与专属 cwd、持久化 dispatching 后再启动适配器，消费事件并更新 running / 终态；维护 Job 级活动句柄以支持取消。
  - 将 Worker 总目标 / 子任务和汇总所需依赖输出渲染为有边界的 prompt；汇总只读取已成功依赖的输出 / 结果引用。
  - 实现 Step 工作目录与产物收集：限制在 `userData/job-workspaces/<jobId>/<stepId>`，拒绝路径穿越与 symlink 逃逸，跳过二进制、超大文件和过多文件，保存受限文本预览与相对路径清单。
- **Acceptance Criteria Addressed**: AC-1、AC-4、AC-6
- **Test Requirements**:
  - `rule` TR-2.1: 未确认、停用 Agent、空 / 超长 prompt、非法 cwd 均不启动适配器；合法调用保留 AgentRunRecord 且 Dispatch 关联正确。
  - `rule` TR-2.2: 成功运行记录 runId、attempt、耗时、输出与 resultRef；失败 / 取消不会产生成功结果，迟到的过期 attempt 结果被忽略并写 Job 事件。
  - `rule` TR-2.3: `../`、绝对路径和 symlink 逃逸均不会被枚举 / 读取；有效文本产物返回相对路径、大小和预览，二进制 / 超限文件只标记跳过原因。
  - `rubric` TR-2.4: 运行时职责与可诊断性；scale 1-5；anchors 1 = 适配器、状态和文件收集耦合且无法还原调用，3 = 可运行但边界模糊，5 = 生命周期、prompt、取消与产物职责独立且记录可追踪；threshold >= 4；evidence 为代码审阅与一次完整 Dispatch 时间线。
- **Completion Evidence**（2026-12-09）:
  - 改动：`src/main/agents.ts` 增加 `dispatchAgentDetailed`，旧 `dispatchAgent` 返回结构不变；新增 `jobAgentRunner.ts`、`jobArtifacts.ts`。
  - 结构修正：runner 通过窄 `JobAgentDispatcher` 接口和 `configureJobAgentDispatcher` 装配，不直接导入 `agents.ts`，避免测试/调度被 windows/koffi 等无关原生依赖拖累。
  - TR-2.1 pass（注入等价校验）：prompt 非空/8000 字、Agent 存在/enabled、cwd 与适配器检查仍由原 `dispatchAgentDetailed` 执行；runner 强制 confirm=true，非法路径不进入适配器。真实 Agent 负例留待 IPC/E2E 复核。
  - TR-2.2 pass：测试验证 Dispatch runId、attempt、输出、成功终态、失败错误；旧 attempt 在新 Dispatch 成功后返回 ignored，旧输出不能覆盖当前步骤。
  - TR-2.3 pass：symlink 只记录 unsupported 且不读取目标；300KB 文件标 too-large；外部 cwd 收集抛“越出步骤工作区”；有效文本/JSON 返回相对路径与预览。
  - TR-2.4 自评 4/5：生命周期、prompt、取消句柄、产物收集分模块；Dispatch 可还原 runId/attempt/错误。独立评审尚未进行。
  - 验证：`npm run typecheck` 通过；`run-task2.cjs` 4/4 通过（esbuild + Node test，临时 userData）。

## Task 3: 实现依赖就绪的并行执行与失败 / 取消传播
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 2
- **Description**:
  - 用 ready 集合调度替换本地 `for...of` 串行等待；同 Job 默认最多 2 个 Agent 同时运行，非 Agent 步骤保持合理串行 / 有界执行，避免 shell 与模型并发引起资源突增。
  - 步骤启动前检查所有依赖成功；任一依赖 failed / skipped / canceled 时将下游标记 skipped，不启动汇总。
  - 保留等待、shell 审批、作业超时、重试与 commitment 完成逻辑；重试步骤创建新 attempt，而非复用旧 Dispatch。
  - 取消时禁止新 ready 步骤启动，取消所有当前 Agent 句柄与 shell；终态投影前复核 Job 未取消、attempt 仍为当前且匹配。
  - 把步骤状态、Dispatch 状态和结果变化写入 JobEvent，并通知渲染层。
- **Acceptance Criteria Addressed**: AC-1、AC-2、AC-5、AC-6
- **Test Requirements**:
  - `rule` TR-3.1: 两个无依赖 Agent 的最大并发为 2；汇总调用晚于两个 Worker 成功，prompt 含双方真实输出；单 Job 并发不超过配置上限。
  - `rule` TR-3.2: Worker 失败后另一个在途 Worker 可独立收尾，synthesize 调用数为 0；达到重试上限后 Job failed，下游 skipped，错误包含失败步骤。
  - `rule` TR-3.3: 取消后无新步骤启动，活动 Agent / shell 收到取消，迟到结果不会把 canceled Job 改为 succeeded。
  - `rule` TR-3.4: 既有 shell / http / model / wait / notify 的成功、等待唤醒、超时和审批行为通过回归；旧串行依赖顺序不变。
  - `rubric` TR-3.5: 调度清晰度；scale 1-5；anchors 1 = 共享可变状态竞态且无法解释跳过原因，3 = 主路径正确但取消 / 重试含隐式分支，5 = ready / 完成 / 重试 / 取消转换集中且每个结果可追踪；threshold >= 4；evidence 为并发时间线与代码审阅。
- **Completion Evidence**（2026-12-09）:
  - TR-3.1 pass：`run-task3.cjs` barrier 测试观察 A/B 最大并发 2，汇总在两者成功后收到双方真实输出；真实 HTTP IPC E2E 中 A/B 启动差 <450ms、汇总晚于 400ms 延迟，3 条 Dispatch 成功，结果 `SUMMARY-RECEIVED:true`。
  - TR-3.2 pass：失败 Worker 场景中另一 Worker 独立收尾、synthesize 调用 0、下游 skipped、Job failed 且错误指向真实失败步骤；适配器抛错也会等整批结束并关闭 Dispatch。自动重试复用已成功步骤，只重置 failed/skipped。
  - TR-3.3 pass：取消后无汇总、活动 Agent/shell 被终止、迟到成功不能复活 canceled Job；Node 测试通过。最终构建的真实 IPC 复验中 A/B 各收到一次调用，取消后两条 Dispatch 均为 cancelled，等待 1.2s 后汇总调用仍为 0，Job 保持 canceled。
  - TR-3.4 pass：shell 审批/取消、HTTP、model（测试替身）、notify、wait 到点、旧串行依赖与旧 Job fixture 均通过；wait 保留原 wakeAt，不再因重新 running 重新计时。既有完整 E2E 结果见 Task 6 TR-6.4；未调用真实模型。
  - TR-3.5 自评 4/5：ready 批次、依赖传播、根因、取消和重试集中；事件含 attempt/dispatch/run 信息。扣分项为执行器仍保留较多兼容分支，需独立 Review。

## Task 4: 实现重启后的未知结果处置与人工恢复
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 3
- **Description**:
  - 区分“已有完整步骤结果”“可安全继续的 pending / waiting”和“已发起但无终态的 Dispatch”；Store 初始化不再把后者直接当作普通排队重放。
  - 调度器发现未知活动 Dispatch 时将 Job 置为 `needs_human`，记录明确原因与 step / dispatch；已成功步骤不重跑。
  - 增加“放弃未知尝试并重跑步骤”与“取消 Job”的主进程操作；重跑前将旧 Dispatch 标记 abandoned、清理该步骤旧 running 状态并递增 attempt，再排队执行；shell 确认路径保持独立。
  - 保证重复调度、重复 `approve / resume` 和多入口唤醒不会同时启动同一 Job / attempt。
- **Acceptance Criteria Addressed**: AC-2、AC-3、AC-5
- **Test Requirements**:
  - `rule` TR-4.1: 模拟在外部调用已发出后重启，初始化与一次调度内自动 Agent 调用数为 0，Job 为 needs_human，其他成功步骤输出不变。
  - `rule` TR-4.2: 未知结果选择重跑只产生一个新 Dispatch；旧 Dispatch 为 abandoned，旧 run 的迟到 done / error 不改变新步骤状态；取消后不能再重跑。
  - `rule` TR-4.3: 对同一 Job 连续触发多次调度 / 恢复，同一 attempt 只有一个活动执行循环和一次外部调用。
  - `rule` TR-4.4: 普通 waiting 到点、shell needs_human 确认和旧节点远端状态回流不被未知 Agent 恢复逻辑误伤。
- **Completion Evidence**（2026-12-09）:
  - TR-4.1 pass：Node 重启 fixture 中活动 Dispatch 初始化后 Job/Step 均 needs_human，execute 调用 0，成功步骤不变；真实隔离应用重启也观察到 A/B 同时 unknown、两个“放弃并重跑”按钮。
  - TR-4.2 pass：Node 验证 abandoned、新 attempt、旧 run 迟到结果 ignored 且不覆盖新输出，取消后拒绝重跑；真实重启恢复中 A/B 旧 Dispatch 均 abandoned，新 attempt=2，3 条新 Dispatch 成功。
  - TR-4.3 pass：重复 execute 共享 active loop，只产生 3 次调用和每 Worker 1 条 Dispatch；人工恢复逐个放弃期间 Job 保持 needs_human 且外部调用 0，最后一项处理后才排队。
  - TR-4.4 pass：waiting 到点、shell 独立确认、云端 target 不受本地 unknown 初始化影响均有代码条件与 Node 回归；另修复人工排查超过原超时后最后恢复立即失败的问题，现在最后明确恢复重置本轮 startedAt。
  - 额外正确性：重跑上游会使传递下游的旧成功/skipped/waiting 失效，保留无关成功步骤；真实恢复中旧 synthesize 被重新执行，未复用旧汇总。

## Task 5: 接通 IPC / preload 与事务面板步骤详情
- **Status**: `completed`
- **Priority**: medium
- **Depends On**: Task 4
- **Description**:
  - 增加查询 / 恢复所需的 IPC 与 preload API，复用 `jobs:changed`；所有 ID、attempt 和操作类型在主进程校验。
  - 修复 `JobsBlock` 保存 Commitment 时未传 `plan` 的问题；新增“双 Worker 汇总”创建模式、两个 Agent 选择、子任务与汇总要求输入，并显示可用 Agent 的真实状态。
  - 在最近作业中展开步骤列表及 Dispatch 详情，展示状态、尝试、耗时、错误、输出和产物；为未知结果提供“放弃并重跑”/“取消”，为 shell 保留“确认执行”。
  - 复用现有 `.v10-jobs-*` 样式补充必要布局与窄面板换行；更新过时的“本机不能执行 Agent”文案。
- **Acceptance Criteria Addressed**: AC-5、AC-6
- **Test Requirements**:
  - `rule` TR-5.1: 通过真实窗口 API 创建双 Worker Commitment 后，持久化 plan 恰好含 A / B / synthesize 及正确依赖；渲染层缺少 Agent 或目标时不发请求并显示明确提示。
  - `rule` TR-5.2: 成功、失败、待确认和未知结果四类 Job 均显示对应操作；操作后快照与主进程状态一致，无重复按钮提交导致的额外 Dispatch。
  - `rule` TR-5.3: `npm run typecheck` 与 `npm run typecheck:e2e` 通过，且变更不包含 `src/renderer/src/App.tsx`。
  - `rubric` TR-5.4: 面板可用性与信息层次；scale 1-5；anchors 1 = 表单拥挤且错误 / 输出不可辨，3 = 能完成操作但详情较难追踪，5 = 创建路径清晰、状态 / 错误 / 产物易读且与现有视觉一致；threshold >= 4；evidence 为成功与 needs_human 状态截图或 CDP 检查。
- **Completion Evidence**（2026-12-09）:
  - TR-5.1 pass：真实 UI 在 `?v10=1` 纸面填写名称、总目标、A/B 子任务和汇总要求后保存；持久化 plan 恰好为 worker-a/worker-b/synthesize，依赖仅 A/B，三个 agentId 正确。修复 Agent 列表异步到达后默认选中值未同步的问题。
  - TR-5.2 pass：真实 UI 验证失败原因与 skipped；shell“确认执行”后输出 `SHELL_UI_OK`；双 unknown 显示两个操作，逐个处理且最后恢复成功；成功步骤展示 attempt、Dispatch/run 信息与输出。重复运行由 active job 与 Store 幂等防护。
  - TR-5.3 pass：`npm run typecheck`、`npm run typecheck:e2e` 均退出 0；`git diff -- src/renderer/src/App.tsx` 为空，主导航未改。
  - TR-5.4 自评 4/5：表单分组、状态/错误/输出/Dispatch 层次清楚，截图 `/tmp/workon-parallel-ui-success.png`、`/tmp/workon-unknown-recovered.png`；窄面板信息密度较高，尚未做视觉专项评审。

## Task 6: 建立确定性并发测试接缝并完成端到端验收与清理
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 5
- **Description**:
  - 在开发 / E2E 可控条件下提供确定性测试 Agent 或测试传输接缝，支持 barrier 并发、延迟、指定失败、重复终态和模拟崩溃窗口；生产环境不能通过渲染层启用。
  - 新增覆盖 AC-1 至 AC-5 的自动化场景，优先直接测试主进程调度与持久化，再通过 CDP / 真实 IPC 验证创建和展示；测试使用隔离 userData 或唯一测试数据并精确清理。
  - 运行类型检查、构建和相关既有 E2E；核对旧数据兼容、shell 回归、事件日志与产物目录，不触碰真实计划 / 知识 / Agent 记录。
  - 更新需求台账，记录实际通过项、未覆盖项和已知限制；不提交、不推送代码。
- **Acceptance Criteria Addressed**: AC-1、AC-2、AC-3、AC-4、AC-5
- **Test Requirements**:
  - `rule` TR-6.1: 自动化可重复验证两个 Worker barrier 并行、汇总真实输入、失败不汇总、重复终态只生效一次、取消迟到结果无效。
  - `rule` TR-6.2: 模拟重启未知 Dispatch、人工重跑、旧 attempt 迟到事件和重复调度的断言全部通过；测试无需真实模型或外部 Agent 费用。
  - `rule` TR-6.3: 非法 DAG / cwd / symlink / 二进制与超大产物负例通过；既有 E2E 与新增测试无未清理的 `SCENARIO-E2E-` Commitment、Job、Agent、事件或工作目录残留。
  - `rule` TR-6.4: `npm run typecheck`、`npm run typecheck:e2e`、`npm run build` 退出码为 0；记录既有 E2E 通过 / 跳过 / 失败数量，不能把未运行的场景标为通过。
- **Completion Evidence**（2026-12-09）:
  - TR-6.1 pass：仓库内 `npm run test:jobs` 从当前源码在系统临时目录重建 bundle，并运行 `tests/job-engine/` 的 6 个测试文件，共 **27 tests / 27 pass / 0 fail**；所有模块共用同一 Store 实例。覆盖 barrier 并行、真实依赖输出、失败跳过、重复终态、取消迟到结果、重复执行、默认 Agent 兼容、适配器异常、产物与 cwd 负例。测试接缝只由主进程测试代码注入，无渲染层 IPC 入口。
  - TR-6.2 pass：重启 unknown、双 unknown 逐个放弃、旧 attempt 迟到结果隔离、取消后禁止重跑、恢复时重置 startedAt 均有 Node 断言；真实隔离应用重启恢复历史证据为 A/B attempt=2、旧 Dispatch abandoned、新 3 条 Dispatch succeeded。最终构建另通过真实 IPC 成功与取消复验。
  - TR-6.3 pass（测试与安全负例）：非法 DAG、步骤根 symlink 逃逸、cwd 越界、二进制/超大/缺失产物均有自动化断言。既有 E2E 使用 `SCENARIO-E2E-` 并通过其清理逻辑；真实 IPC 成功/取消脚本在 finally 删除临时 Agent 与 Commitment。隔离 userData、jobs/events/workspaces 与临时测试目录的最终删除结果记录于 `session.md`。
  - TR-6.4 pass：`npm run typecheck`、`npm run typecheck:e2e`、`npm run build` 均退出 0。最终构建 + 全新 `/tmp/workon-e2e-final` 档案，在真实 1920×1080 Electron 窗口执行 `WORKON_CDP_URL=http://127.0.0.1:9444 npx playwright test`：**21 tests，19 passed，2 skipped（C1-01、C1-09/C1-18 既有情报条件跳过），0 failed，0 did not run，18.6s**。
  - 环境注意：1180×780 默认窗口及 CDP 伪造 1440×900 时，回顾浮窗出现既有窄布局问题（知识详情按钮被遮挡、回顾计划标题宽度为 0），C4/C5 失败；真实窗口调至 1920×1080 后同一未修改套件全部通过。未修改 `App.tsx`，该窄窗问题不宣称已修复，也不计入本需求通过项。未使用真实模型或付费 Agent。

## Issue I-1: 汇总 prompt 分段预算保留两个 Worker 的真实输出
- **Status**: `completed`
- **Priority**: high
- **Depends On**: None
- **Discovered By**: Review R1 / R1-F1
- **Description**:
  - 最终 prompt 对完整字符串从尾部截断，长总目标、汇总要求或 A 输出会把后拼接的 Worker B 整段删除。独立复现中 worker-b 和 A/B 末尾唯一标记均消失。
  - 为总目标、当前要求及每个依赖块设置明确预算；长文本可在各自段落内截断，但必须保留来源标识、状态和双方可核对的输出前缀/标记，不得让某一依赖因拼接顺序整体消失。
- **Acceptance Criteria Addressed**: AC-1
- **Test Requirements**:
  - `rule` TR-I-1.1: 构造长目标、长汇总要求及各约 3000 字 A/B 输出，实际 dispatcher prompt 同时包含 worker-a、worker-b 与双方唯一输出标记，且总长不超过既有 8000 字限制；普通短输出测试保持通过。
- **Completion Evidence**（2026-12-09）:
  - TR-I-1.1 pass：`agent-artifacts.test.cjs` 新增长目标 3000+、汇总要求 6000+、额外约束 2000、A/B 各 3000+ 用例；实际 `buildAgentPrompt()` ≤8000 字，worker-a/worker-b 与 A/B START、END 标记全部存在。实现按依赖数分配段落预算并使用首尾保留截断，不再对完整 prompt 尾部一刀切。`npm run test:jobs` 全部通过（当前共 28 项）。

## Issue I-2: 已批准 shell 的下游不得在执行前被 skipped
- **Status**: `completed`
- **Priority**: high
- **Depends On**: None
- **Discovered By**: Review R1 / R1-F2
- **Description**:
  - 依赖传播将 `needs_human` 当成失败，confirmed 本轮允许执行上游 shell，却在其运行前先把下游标记 skipped。两步串行 shell、maxAttempts=1 可稳定复现。
  - 区分“待本轮批准并执行”与“已拒绝/已失败”的依赖；每轮在步骤实际结束后重新计算 ready 和失败传播，不得提前跳过仍可能成功的依赖的下游。
- **Acceptance Criteria Addressed**: AC-5
- **Test Requirements**:
  - `rule` TR-I-2.1: s1=needs_human shell、s2 依赖 s1；首次停在审批，approve 后 s1 输出 FIRST、s2 执行并输出 SECOND，Job succeeded；另验证拒绝审批或 s1 实际失败时 s2 才 skipped。
- **Completion Evidence**（2026-12-09）:
  - TR-I-2.1 pass：`depsNotSucceeded()` 区分“本轮已批准、尚未执行的 shell”与 failed/skipped/其他人工闸门；ready 计算和失败传播均使用同一确认上下文。`recovery-regression.test.cjs` 两个回归覆盖：批准前及 `confirmed:false` 时 s2 均不 skipped，批准后 s1=FIRST、s2=SECOND 且 Job succeeded；s1 批准后实际 `exit 9` 时 s1 failed、s2 skipped 且原因包含 s1。`npm run test:jobs` 30/30 通过。

## Issue I-3: 消除产物文件检查与读取之间的 symlink TOCTOU
- **Status**: `completed`
- **Priority**: high
- **Depends On**: None
- **Discovered By**: Review R1 / R1-F3
- **Description**:
  - `lstatSync` 后、`readFileSync` 前可将普通文件替换成指向外部的 symlink，外部内容进入 preview。
  - 对同一打开文件描述符进行类型/大小校验和读取；平台支持时使用 `O_NOFOLLOW`，目录遍历和打开也需防止可替换目录链接。失败时跳过并记录原因，不读取外部目标。
- **Acceptance Criteria Addressed**: AC-4
- **Test Requirements**:
  - `rule` TR-I-3.1: 注入 lstat/open 后替换 symlink 的竞态，外部 `OUTSIDE-SECRET` 不出现在任何 preview/resultRef；普通文本和静态 symlink 既有测试仍通过，目录逃逸不能创建 attempt 或被枚举。
- **Completion Evidence**（2026-12-09）:
  - TR-I-3.1 pass：`jobArtifacts.ts` 对同一 fd 使用 `O_NOFOLLOW`（可用平台）和非阻塞只读打开，`fstat` 确认普通文件，复核 realpath 位于 cwd 且 dev/ino 与当前路径一致；实际从 fd 读取并限制在 256KB+1。目录枚举前后复核 realpath 与 inode，子目录逐项再次校验。新增确定性 lstat 后替换外部 symlink 用例，`OUTSIDE-SECRET-MUST-NOT-APPEAR` 不出现在完整 resultRef JSON；普通文本、静态 symlink、二进制/超大文件及 step-root 逃逸用例继续通过。

## Issue I-4: Dispatch 与 Job 关键终态写盘失败不得继续报成功
- **Status**: `completed`
- **Priority**: high
- **Depends On**: None
- **Discovered By**: Review R1 / R1-F4
- **Description**:
  - `finishAgentDispatch()` 忽略 flush false，原子写失败后仍 applied=true，内存为 succeeded，执行器可继续汇总和完成 Job。
  - 终态提交必须与持久化结果一致：失败时回滚/不发布成功终态并返回明确错误，执行器停止后续调度且不得伪造成功；Job 完成、失败、取消等关键转换也需检查持久化结果或进入安全的 unknown/needs_human 状态。
- **Acceptance Criteria Addressed**: AC-2、AC-3
- **Test Requirements**:
  - `rule` TR-I-4.1: 注入 jobs.json 临时文件写入/rename 失败，`finishAgentDispatch()` 不返回成功 applied，Step 不成为可继续汇总的 succeeded，执行器不调用 synthesize；恢复后磁盘状态不显示伪造成功。
  - `rule` TR-I-4.2: 至少覆盖 Job 终态写入失败时不会向调用方/UI 谎报 succeeded，并保留可恢复或明确失败状态。
- **Completion Evidence**（2026-12-09）:
  - TR-I-4.1 pass：`finishAgentDispatch()` 检查同步原子写结果；失败时完整恢复 Dispatch/Step/JobUpdatedAt，返回 `persistenceFailed:true`。runner 不再把它当成 ignored，执行器等当前批次结束后停止 ready 调度并进入 needs_human/unknown，synthesize=0。条件故障注入只让 Worker A 的 succeeded 快照写盘失败，随后成功写暂停快照；内存与 jobs.json 均无 A succeeded、output 或 Job succeeded。
  - TR-I-4.2 pass：新增 `commitJobUpdate()` 完整回滚失败 patch 新增字段；成功/失败 Job 终态均检查提交结果，成功提交前不发 done、不更新 Commitment。Shell 全成功后注入 Job succeeded 写失败，实际 Job=needs_human、result 不存在、Commitment memory 不变。云端 done/error/result 与节点取消的关键终态也接入同一提交检查。测试钩子仅主进程内部导出，无 IPC 入口。

## Issue I-5: 取消只作用于可取消 Job，并清理 unknown 与 Dispatch 状态
- **Status**: `completed`
- **Priority**: medium
- **Depends On**: I-4
- **Discovered By**: Review R1 / R1-F5
- **Description**:
  - unknown 取消后 Step 仍保留 needsHumanReason、Dispatch 仍 running，UI 显示必然被 Store 拒绝的“放弃并重跑”；已 succeeded 的 Job 也能被取消覆盖。
  - 增加终态守卫：succeeded/failed/canceled 不被取消操作覆盖。活动/waiting/needs_human 可取消；unknown 的当前 Dispatch 应进入 cancelled 或 abandoned，Step 清除人工原因，迟到结果无效。UI 仅对实际可恢复状态展示重跑入口。
- **Acceptance Criteria Addressed**: AC-2、AC-3、AC-5
- **Test Requirements**:
  - `rule` TR-I-5.1: 对 succeeded/failed/canceled Job 调用取消，原状态和 result/error 不变。
  - `rule` TR-I-5.2: unknown Job 取消后 Job=canceled，当前 Dispatch 为 cancelled/abandoned，Step 无 unknown needsHumanReason，迟到终态 ignored；快照不显示“放弃并重跑”。
- **Completion Evidence**（2026-12-09）:
  - TR-I-5.1 pass：`cancelJobWithDispatches()` 对 succeeded/failed/canceled 返回 terminal 拒绝，调度器与本地取消入口均不覆盖原 result/error/endedAt；回归逐一验证三种终态（canceled 重复取消保持原 endedAt，succeeded/failed 保持各自结果和错误）。
  - TR-I-5.2 pass：取消将 Job、全部活动 Dispatch、running/waiting/needs_human 步骤合并为一次原子提交；unknown 步骤清除 needsHumanReason，Dispatch=cancelled，迟到 succeeded/failed 只增加 ignored，不写 output。React 静态快照验证 canceled/failed 步骤不再显示“放弃并重跑”，needs_human/unknown 快照仍显示。取消落盘失败会完整回滚并返回 false，调度器不向 UI 报成功。

## Issue I-6: 取消与 Agent onHandle 注册竞态必须补取消
- **Status**: `completed`
- **Priority**: medium
- **Depends On**: I-5
- **Discovered By**: Review R1 / R1-F6
- **Description**:
  - adapter 已进入但 onHandle 尚未注册时取消，活动表找不到句柄；句柄随后到达只注册不补取消，cancelCalls=0。
  - 在句柄注册点复核 Dispatch/Job 的当前 attempt、取消和 abandoned 代际；若已失效，立即调用该句柄 cancel 且不注册为活动运行。
- **Acceptance Criteria Addressed**: AC-2
- **Test Requirements**:
  - `rule` TR-I-6.1: 延迟 onHandle 并在其到达前取消；句柄到达后必须收到一次 cancel，迟到成功不能覆盖 canceled，活动表不残留句柄。
- **Completion Evidence**（2026-12-09）:
  - TR-I-6.1 pass：`onHandle` 注册前复核 Job 终态、Step/Dispatch 当前 attempt、unknown 与 Dispatch 状态；失效时立即 `handle.cancel()` 且不注册。注册后再次复核，覆盖 markRunning/register 之间的同步取消，并立即注销和补取消。新增“adapter 已启动、onHandle 被 gate 延迟、用户先取消”回归：句柄到达后 cancelCalls=1，迟到成功不写 output，Job 保持 canceled、Dispatch=cancelled；runner finally 注销活动句柄。

## Issue I-7: 限制步骤 ID 字符集并加固 stepStates 字典
- **Status**: `completed`
- **Priority**: medium
- **Depends On**: None
- **Discovered By**: Review R1 / R1-F7
- **Description**:
  - `__proto__` 可通过当前非空长度校验，随后 `stepStates[id]` 触发原型 setter，无 own key，序列化/重载丢失步骤状态。
  - 采用与 Job 工作区一致的安全 ID 字符集（如 `[A-Za-z0-9_-]{1,80}`），并对状态字典使用 null prototype 或显式 own-property 防护；旧数据异常键需安全处理，不得静默执行不完整 DAG。
- **Acceptance Criteria Addressed**: AC-4
- **Test Requirements**:
  - `rule` TR-I-7.1: `__proto__`、`constructor`、`prototype`、含 `/`、`..`、空白或超长 ID 在保存/执行校验中被明确拒绝，外部 Agent 调用 0。
  - `rule` TR-I-7.2: 正常 ID 的状态创建、JSON 持久化、重载与执行不变；Store 对异常旧键不会污染原型或丢失其他合法步骤。
- **Completion Evidence**（2026-12-09）:
  - TR-I-7.1 pass：`isValidStepId()` 统一要求 `[A-Za-z0-9_-]{1,80}` 并拒绝 `__proto__/constructor/prototype`；步骤 ID 和依赖 ID 均在 `validateJobPlan()` 拒绝，保存与创建共用该校验，`updateStepState()`、`prepareStepRetry()` 再做入口防护。负例覆盖保留键、`../escape`、`a/b`、空白和 81 字 ID，保存直接抛错，外部 Agent 不会启动。
  - TR-I-7.2 pass：新建与重载的 `stepStates` 均转换为 null-prototype 字典，读取使用 own-property；旧数据异常键被过滤，合法状态保留。测试向真实 jobs.json 注入 `__proto__`、`constructor`、`../escape` 后重载，确认无原型污染、异常 own key 不存在、字典原型为 null、worker-a output=KEEP-A；正常 DAG/重试/恢复套件继续通过。

## Issue I-8: 补全 Dispatch Agent、attempt 与结果引用详情
- **Status**: `completed`
- **Priority**: low
- **Depends On**: None
- **Discovered By**: Review R1 / R1-F8
- **Description**:
  - 步骤详情只显示 Dispatch ID/state/runId/ignoredEvents 和文件，未显示 dispatch.agentId、dispatch.attempt/jobAttempt 及 resultRef 的 attempt/cwd 等身份。
  - 在现有克制的 v10 详情布局中补充这些字段；cwd 只展示受控相对工作区或经脱敏的必要信息，不暴露凭据、完整 idempotency key 或无关本机路径。
- **Acceptance Criteria Addressed**: AC-6
- **Test Requirements**:
  - `rule` TR-I-8.1: 成功、重试和 unknown 快照的详情展示与主进程记录一致的 Agent ID、Dispatch attempt、jobAttempt 和结果引用身份；无 resultRef 时明确为空而非伪造。
- **Completion Evidence**（2026-12-09）:
  - TR-I-8.1 pass：`JobDetails` 现在列出每步最近 4 条 Dispatch（含旧 attempt），显示 dispatch ID/state、agentId、step attempt、jobAttempt、runId、ignoredEvents；resultRef 显示 attempt、受控 `jobId/stepId/attempt-n` 工作区、文件数与截断状态，无 resultRef 显示“无”。完整 cwd 不进入 HTML，也不渲染 idempotency key。新增 `job-details-ui.test.cjs`，用真实 React DOM server 渲染 unknown、canceled、succeeded/retried 三种快照并断言字段、按钮和脱敏；3/3 通过。
