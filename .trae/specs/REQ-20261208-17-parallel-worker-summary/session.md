# 会话交接记录：双 Worker 并行汇总

> 用途：让其他 Agent 可从当前实际状态接管。每完成一个代码里程碑更新；记录事实、命令、改动和下一步，不记录密钥或私人数据。
> 需求编号：REQ-20261208-17。最新用户指令：「你的工作内容在本地 ai 工作区沉淀一下，所有操作都沉淀会话，以便随时有其他 agent 接管」「继续」。
> **当前状态以第 9 节为准**：Task 1–5 已有完成证据，Task 6 仍在进行；26/26 确定性测试通过，完整既有 E2E 尚未取得全绿结果，独立 Review 尚未开始。第 5–8 节保留早期现场，其中“safeCwd 阻塞 / 双 unknown 未修复 / 测试包可能陈旧”均已过时。

## 1. 接管入口

- 项目根：`/Users/wangyu/AI/WorkOnMain/workon`
- 已批准规格：`.trae/specs/REQ-20261208-17-parallel-worker-summary/spec.md`
- 任务队列：`.trae/specs/REQ-20261208-17-parallel-worker-summary/tasks.md`
- 本交接：`.trae/specs/REQ-20261208-17-parallel-worker-summary/session.md`
- 总台账：`.cursor/task-ledger.md`（只保留最近 10 条）
- Git 基线：`dbc0aad fix: harden local integrations and packaging`；未 commit / push。
- 开始实现前工作区已有 `.cursor/task-ledger.md` 修改，是本轮调研/需求记录；没有业务代码改动。

## 2. 用户已批准的范围与约束

- 首个闭环：两个无依赖 Agent Worker 真正并行，均成功后运行汇总步骤，汇总使用二者真实输出。
- 每 Worker 独立工作目录；只收集文件清单与文本预览，不自动修改/合并真实仓库。
- 重启时，已发出但无终态的 Agent Dispatch 不盲目重放；Job 进入 `needs_human`，用户可“放弃未知尝试并重跑”或取消。
- 不做 Git worktree、Changeset 行级审查、自动 merge、持久会话、Mailbox、Webhook/RRULE、Computer Use。
- 不修改 `src/renderer/src/App.tsx` 的 Today 主界面；不改主导航。
- 不 commit、不 push，除非用户另行明确要求。
- 测试不使用真实 Agent 费用、真实凭证或业务数据；测试数据精确清理。
- 使用中文简洁汇报。

## 3. 已核实的代码事实（实现前）

### 协议 / 存储

- `src/shared/job.ts`
  - `JobAgentStep` 已有 `goal/system/tools/maxTurns/cwd`，没有 `agentId/timeoutMs`。
  - `StepState.status` 只有 `pending/running/succeeded/failed/skipped`；没有 `needs_human`，也没有 dispatch/attempt/resultRef。
  - `JobRecord` 有 `attempts`（实际为执行循环次数）、`stepStates`，没有 Dispatch 集合。
  - `JobEvent.type` 为 `state/step/log/notify/done/error`。
- `src/main/jobStore.ts`
  - 单例 `store={commitments,jobs,eventSeq}`；`jobs.json` 原子写，`job-events.jsonl` 追加写。
  - `initJobStore()` 将所有重启前 `running/leased` 改为 `queued`，这是未知 Agent 结果重复执行风险点。
  - `updateStepState()` 是 merge patch，但传 `undefined` 也会覆盖旧值，调用方需显式保留/清理。
  - `createJob()` 初始化所有步骤 pending；不校验 plan。
  - `saveCommitment()` 不校验 plan。
- `src/main/jobScheduler.ts`
  - 15 秒 tick；只调度 `queued`，`waiting` 到期改 queued；本地调用 `executeJobLocally()`。
  - `runCommitmentNow()` 对已有活动 Job 会复用；本地 confirmed 时直接执行，否则 `dispatch(job)`，而 local dispatch 也会执行（confirmed=false，所以 shell 会等待审批）。
  - `approveJob()` 不区分 shell 审批与未知 Agent 恢复。

### 执行器

- `src/main/jobExecutor.ts`
  - `orderSteps()` 仅拓扑排序；缺失依赖被当作完成，非法环最后仍追加，需改为严格校验。
  - 主循环 `for...of` + `await`，实际串行。
  - 本地 `agent` 直接抛“需要云作业服务器”。
  - 只有 `running: Set<jobId>` 防重入和 `shells: Map<jobId, ChildProcess>`；不能取消 Agent。
  - 步骤输出截断 4000；作业超时基于 `startedAt`，但每次重试沿用首次 startedAt，需保持或明确修正。
  - 任一步失败会中止整个循环；没有单步失败后的下游 skipped 传播。
  - 重试通过整个 Job queued 后重新执行，已成功步骤跳过；没有 step attempt / Dispatch。
- `src/main/jobBridge.ts` 处理云端事件，不应被本地 Dispatch 字段破坏。

### Agent 调用

- `src/main/agents.ts`
  - `dispatchAgent(id,prompt,cwd,confirm)` 强制 confirm、非空、<=8000 字、Agent 存在且 enabled、`safeCwd`。
  - 内部通过 adapter `start()`，消费 `run_started/text_delta/run_done/run_error/run_cancelled`，更新 Agent 调用统计并写 `agent-runs.json`。
  - `activeRuns: Set<AgentRunHandle>` 仅支持全部停止，没有按 Job 取消。
  - 现有 API 不返回 runId；需抽出详细运行入口并保持旧 `dispatchAgent()` 行为。
- `src/shared/agentAdapter.ts`
  - `AgentRunHandle` 已有 `runId/sessionId/events/cancel/approve`。
  - `AgentRunRequest.timeoutMs` 可传；现有 dispatch 固定 180000。
- `src/main/agentAdapters/httpAdapter.ts` 等适配器没有请求级幂等键，不能宣称跨进程 exactly-once。

### IPC / UI

- `src/main/ipc.ts` 已有 `jobs:snapshot/saveCommitment/patchCommitment/removeCommitment/run/cancel/approve/events`。
- `src/preload/index.ts` 的 `saveCommitment` 类型已经包含 `plan`；`src/preload/index.d.ts` 只把 `Window.api` 指向 `WorkOnApi`，无需另写全局接口。
- `src/renderer/src/v10/JobsBlock.tsx`
  - 已组装 `plan`，但 `saveCommitment({...})` 实际漏传 `plan`，需修复。
  - 当前 local+agent 被 UI 禁止，文案称只能云端。
  - needs_human 一律显示“确认”，需按原因区分。
  - 最近作业只显示状态和按钮，没有步骤详情。
- 样式在 `src/renderer/src/v10/v10.css`，已有 `.v10-jobs-*`。

### 测试条件

- 没有 Vitest/Jest；有 Node 26、npm、esbuild（间接依赖）和 Playwright。
- 优先 Node 内置 `node:test` + esbuild 打包主进程测试，临时 userData 目录；不引入大型框架。
- 现有 E2E 可通过真实 HTTP Agent 验证，`e2e/external-agent.spec.ts` 已有注册/清理模式。
- 从 IDE 内嵌终端启动 Electron 前清 `ELECTRON_RUN_AS_NODE`、`ELECTRON_FORCE_RENDERER_ACCESSIBILITY`（macOS 同样注意）。

## 4. 实施决策（当前）

1. Dispatch 记录保存在 `JobRecord.dispatches` 数组，随 `jobs.json` 持久化；UI 直接从 JobSnapshot 读取，不新增数据库。
2. 幂等键使用 `${jobId}:${stepId}:${jobAttempt}:${stepAttempt}`；每次重试新建 Dispatch。
3. `StepState` 增加 `attempt`、`dispatchId`、`resultRef`、`needsHumanReason`，状态扩展 `waiting/needs_human`（与 Job 状态区分展示）。
4. 严格 DAG 校验放到无 Electron 依赖的 `src/shared/jobPlan.ts`，保存 IPC、创建 Job、执行前共用。
5. 并行调度采用每 Job 一个执行循环 + ready 步骤 `Promise` 集合；Agent 并发上限 2，其他步骤不与其他步骤并发（保持旧行为）。
6. 重启恢复只针对 local Agent 的活动 Dispatch；`dispatching/running` 且无终态时 needs_human。旧版没有 Dispatch 的 running 步骤按旧记录兼容，不凭空判定为未知外部副作用。
7. 产物目录：`userData/job-workspaces/<jobId>/<stepId>/attempt-<n>`；`resultRef` 保存受限清单/预览，完整文本仍只在工作目录。
8. 主进程内部提供测试 runner 替换点，不通过 IPC/渲染层暴露；生产仍走真实 Agent 注册表与适配器。

## 5. 实际进度（2026-12-09 接续）

规格已批准。Task 1、2 已按真实 Node 测试证据标记 `completed`；Task 3–6 的代码已大量实现，但在全部 TR 核验前仍保持 `pending`。尚未进入 Review，尚未创建 `review.md`。

### 已改业务文件

- `src/shared/job.ts`：步骤 `agentId/timeoutMs`，计划 `template/version`，`waiting/needs_human`，`JobArtifact/StepResultRef`，步骤 `attempt/dispatchId/resultRef/needsHumanReason`，`AgentDispatchRecord` 及 Job `dispatches`。
- `src/shared/jobPlan.ts`（新增）：唯一 ID、依赖存在、无自依赖/环、类型与字段校验；parallel-workers 强制 A/B 无依赖、synthesize 仅依赖 A/B；最多 50 步。
- `src/main/jobStore.ts`：计划校验、旧数据兼容、Dispatch 持久化与条件终态转换、幂等键、未知结果查询/放弃、步骤重试准备。Dispatch 先同步落盘再允许外部调用。
- `src/main/agents.ts`：新增 `dispatchAgentDetailed()`，返回 runId/cancelled，支持 timeoutMs/onHandle；旧 `dispatchAgent()` 兼容。
- `src/main/jobArtifacts.ts`（新增）：attempt 工作目录、realpath 边界、文件数/深度/大小/预览限制、跳过 symlink/二进制/依赖目录、渲染汇总上下文。
- `src/main/jobAgentRunner.ts`（新增）：窄 dispatcher 接口、prompt 与依赖输出、活动句柄/取消、先持久化 Dispatch 再调用、成功产物收集、旧 attempt 隔离。
- `src/main/jobExecutor.ts`：DAG ready 批次；Agent 并发 2、非 Agent 串行；失败下游 skipped；根因错误；取消 shell/Agent；重试保留成功步骤；内部测试钩子。
- `src/main/jobScheduler.ts`、`src/main/ipc.ts`、`src/preload/index.ts`：装配真实 dispatcher、`jobs:retryAgentStep`、保存校验。
- `src/renderer/src/v10/JobsBlock.tsx`、`v10.css`：双 Worker 创建表单、修复保存漏传 `plan`、步骤/Dispatch/产物详情、shell 确认和未知结果放弃重跑。
- `src/renderer/src/App.tsx` 未修改；`git diff -- src/renderer/src/App.tsx` 为空。

### 已通过验证

- 最近完整源码状态下 `npm run typecheck`、`npm run typecheck:e2e`、`npm run build` 曾通过。
- `/tmp/workon-job-tests/run-task1.cjs` 3 组、`run-task2.cjs` 4 组、`run-task3.cjs` 5 组曾合计 12/12 通过：DAG/存储/重启未知结果；真实输出/runId/汇总上下文/旧 attempt/symlink；barrier 并行/失败不汇总/取消/未知不重放/重试复用成功 Worker。
- **重要**：最后一次 `jobStore.ts` 修改后只重建了 executor 测试包，未重新生成 `/tmp/workon-job-tests/jobStore.js`。Store 相关结果可能陈旧，下一步必须重新打包并全量复跑。

### 当前真实 E2E 阻塞

隔离应用 userData `/tmp/workon-parallel-e2e`，CDP 9444，日志 `/tmp/workon-parallel-e2e-app.log`，后台命令 ID `iwmxqzhgkx`。真实 IPC 脚本 `/tmp/workon-job-tests/e2e-parallel.cjs` 已能创建 HTTP 假 Agent 和 parallel Commitment，但两个 Worker 都失败于：

```text
工作目录必须位于当前用户主目录内
```

原因是 `agentAdapters/runtime.ts safeCwd()` 只允许 `os.homedir()`，而应用自己的隔离 userData 在 `/tmp`。生产默认 userData 通常在 HOME 内，单元测试未覆盖。修复方向：主进程尽早显式记录应用 userData 根；`safeCwd` 仅额外允许该根，使用 realpath + `path.relative` 边界检查，不能放开整个 `/tmp`。

### 已发现但未修复的恢复缺陷

`retryUnknownAgentStep()` 在仍有其他 unknown Dispatch 时直接拒绝；A/B 同时 unknown 会互相阻塞。`prepareStepRetry()` 又总把 Job 置 queued，且 `executeOne()` 未拒绝自身 `needs_human` 步骤，存在绕过其他人工闸门的风险。

正确语义：只放弃当前步骤旧 unknown；若还有其他 unknown，当前步骤可 pending，但 Job 保持 needs_human 且不启动任何步骤；最后一个 unknown 放弃后才排队执行。`executeOne()` 必须拒绝未明确批准的 needs_human 步骤。补双 unknown 恢复测试。

attempt 约定不要破坏：`prepareStepRetry()` 取旧最大序号并记录 `attempt=previous+1` 日志，但写回 `step.attempt=previous`；执行器 `nextStepAttempt()` 再 +1，最终新 Dispatch 只递增一次。

## 6. 下一步（接管顺序）

1. 修复 `safeCwd`/应用 userData 根，补“HOME 外的应用 userData 允许、其他 `/tmp` 拒绝”测试。
2. 修复多 unknown 恢复及 needs_human 绕过；重建最新 `jobStore.js`，跑全部 Node 测试并补双 unknown、shell 审批/取消、旧 fixture、waiting、重复调度/重复执行回归。
3. `npm run build`；只停止 9444 隔离实例，勿动用户日常实例；重启后运行真实 IPC E2E，再验证 UI 表单、详情和人工操作。
4. 运行既有 E2E/构建回归，记录真实通过/跳过/失败；精确清理本需求测试 Agent、Commitment、Job、事件和隔离目录。
5. 按证据更新 Task 3–6 和本文件；队列全部完成后才创建 `review.md`，启动全新上下文只读独立 Review。fail 则先把每个 finding 追加为 tasks.md pending issue。
6. 最终更新台账/session 并汇报；不 commit、不 push。

## 7. 验证记录

| 时间 | 命令/场景 | 结果 | 备注 |
|---|---|---|---|
| 2026-12-09 | 规格结构脚本 | 通过 | 6 AC（5 rule / 1 rubric）映射 6 tasks；台账 10 条 |
| 2026-12-09 | typecheck / typecheck:e2e / build | 曾通过 | 后续修复后必须复跑 |
| 2026-12-09 | Node task1/task2/task3 | 曾 12/12 通过 | jobStore 测试包可能陈旧，需重建复跑 |
| 2026-12-09 | 真实 IPC 双 Worker E2E | 阻塞 | safeCwd 拒绝隔离 `/tmp` userData；尚不能宣称真实 Agent 闭环通过 |

## 8. 已知遗留 / 风险

- 旧 `jobs.json` 读取兼容，但新执行必须明确拒绝非法计划，不能静默乱序。
- 旧版本地 Agent 若没有 Dispatch，不凭空认定为已发出的外部调用；云端节点状态回流不能被本地恢复逻辑误伤。
- HTTP Agent 无请求级幂等键；“放弃并重跑”可能产生第二次外部副作用，UI/日志必须明确无法证明远端结果，不能宣称跨进程 exactly-once。
- 测试钩子只能主进程内部使用，不得经 IPC/渲染层启用。
- 不修改 `App.tsx`；若发现必须改，先向用户说明并获得确认。

## 9. 2026-12-09 接续后的最新事实（接管先读）

### 已完成并复核

- `safeCwd()` 已允许 HOME 与显式应用 `userData/job-workspaces`，使用 realpath + `path.relative()` 边界；未放开整个 `/tmp` 或整个 userData。主进程入口尽早设置 `WORKON_USER_DATA_DIR`。
- 双 unknown 可逐个放弃：仍有其他 unknown / 人工步骤时 Job 保持 needs_human 且不启动步骤；最后一个闸门处理后才排队。`executeOne()` 与 `executeJobLocally()` 均有人工闸门检查，confirmed 不能绕过 unknown。
- 重试上游会使传递下游的旧 succeeded / skipped / waiting 失效，无关成功步骤保留；最后人工恢复会重置本轮 `startedAt`，避免排查耗时耗尽 Job 总超时。
- 单步 Agent 异常、缺 agentId、产物收集异常、超时均不能让 `Promise.all` 提前 reject；同批其他 Worker 可收尾，Dispatch 不会永久停在 running。
- wait 保留原 `wakeAt`；失败下游 skipped；取消会停止后续调度并尽力终止 Agent / shell；过期 attempt 不覆盖新状态。

### 2026-12-09 最新确定性回归

已从当前源码重新 esbuild 生成 `jobStore.js/.cjs`、`jobPlan.cjs`、`jobArtifacts.cjs`、`agentRuntime.cjs`、`jobExecutor.cjs`，随后执行：

```bash
node --test \
  /tmp/workon-job-tests/run-task1.cjs \
  /tmp/workon-job-tests/run-task2.cjs \
  /tmp/workon-job-tests/run-task3.cjs \
  /tmp/workon-job-tests/run-task4.cjs \
  /tmp/workon-job-tests/run-task5.cjs \
  /tmp/workon-job-tests/run-safe-cwd.cjs
```

结果 **26 tests / 26 pass / 0 fail / 0 skipped**。覆盖 DAG、Dispatch 幂等与重载、并发 barrier、真实汇总 prompt、失败跳过、取消迟到结果、重复执行、重启 unknown、双 unknown 逐个恢复、上游失效下游、shell 审批/取消、HTTP/model 测试替身/notify/wait、旧 fixture、适配器 reject、缺 agentId、symlink 与 cwd 边界。

注意：这些是主进程确定性测试，不产生真实模型费用；`model` 为测试替身，不能当成真实模型调用成功。

### 真实 IPC / UI 历史证据（最终构建前）

- 真实 HTTP 假 Agent + 真实 IPC：A/B 近同时启动，汇总收到 `A-UNIQUE`、`B-UNIQUE`，3 条 Dispatch succeeded，结果 `SUMMARY-RECEIVED:true`。
- 真实 UI `?v10=1`：表单保存完整 parallel DAG、运行、步骤/Dispatch 详情通过；截图 `/tmp/workon-parallel-ui-success.png`。
- 失败原因、下游 skipped、shell 确认后 `SHELL_UI_OK` 均通过。
- 真实重启双 unknown：逐个放弃期间无外部调用，最后恢复后 A/B attempt=2、旧 Dispatch abandoned、新 3 条 Dispatch succeeded；截图 `/tmp/workon-unknown-recovered.png`。
- 这些运行早于最后少量异常处理改动；最终构建后宜快速复验主闭环，至少不能把旧运行当成最终二进制证据。

### 既有 E2E 实际状态

- 曾误连 `?v10=1` 纸面，得到 1 passed / 3 failed / 17 did not run；该次目标错误，不计为产品回归。
- 恢复主窗口、1180×780 后：14 passed / 2 skipped / 1 failed / 4 did not run。C5-01 回顾项存在但 hidden；单独用 CDP 设 1440×900 后 C5-01 通过。
- 1440×900 完整运行：8 passed / 2 failed / 11 did not run。C4-01、C4-14 超时；C4-01 单独复测仍 60s 超时。trace 显示知识详情按钮点击被 `<div class="flex flex-col gap-3">…</div>` 拦截 pointer events 并反复滚动。
- 尚无 HEAD 基线对照，不能断言是环境、视口、既有知识弹窗问题还是本次回归。外部 Agent 相关既有测试多次通过。

### 待核实规格偏差

- FR-3 写“缺省沿用现有 Agent 选择”，`JobAgentStep.agentId` 注释写“由执行器选择默认 Agent”；当前实现缺 ID 时明确失败，且测试 `missing agent id fails closed instead of borrowing the other worker agent` 固化了该行为。
- 不能从其他 Worker 借选 Agent，但可通过独立的默认 Agent 解析器（显式默认 / 最近使用且 enabled+dispatchable）满足旧单步骤计划。需实现并补回归，或按 Spec 流程取得用户批准调整 FR-3；不得静默忽略。
- Task 3 evidence 中“真实 IPC 取消路径均有断言”缺少可见脚本证据。下一步补真实 IPC 取消，或将该句收窄为 Node 覆盖，避免 overclaim。

### 隔离环境与清理

- 9444 当前实例仍使用 `/tmp/workon-parallel-final`，后台 command `trndmihcdc`，日志 `/tmp/workon-recovery-final2-app.log`；进程启动早于最后一次 build。只可停止该隔离实例，严禁连接/关闭用户日常 9333。
- 最终 E2E 建议改用全新 `/tmp/workon-e2e-final`，启动最新 `out/main/index.js` 对应的 Electron 应用；测试前关闭欢迎弹窗并用 CDP 设置 1440×900。
- `/tmp/workon-unknown-fixture.json` 指向的 Agent/Commitment 已清理，不能直接重跑恢复脚本。
- UI unknown 恢复脚本曾把 HTTP GET 探测计入调用数；复用前只统计实际派发 POST。
- 停止隔离应用后可删除其整个临时 userData，以及本需求创建的 `/tmp/workon-parallel-*`、`/tmp/workon-task*`、`/tmp/workon-safe-cwd-*`、`/tmp/workon-e2e-final` 等自有目录；不要删除真实 `~/Library/Application Support/...`。

### 下一步（已被第 10 节取代）

1. 核实并处理 FR-3 默认 Agent 偏差；补/改对应测试与证据。
2. 最终 `typecheck`、`typecheck:e2e`、`build`，快速真实 IPC 成功/取消复验。
3. 全新隔离档案、1440×900 跑完整既有 Playwright；如实记录数字。若 C4-01/C4-14 仍失败，先做最小范围定位与基线对照；不得在无证据时标为环境问题，也不得擅自修改 `App.tsx`。
4. 按真实 TR 完成 Task 6，清理测试数据，更新台账。队列全部 completed / 用户批准 cancelled 后才创建 `review.md` 并启动全新上下文只读独立 Review。

## 10. 收尾事实（2026-12-09，最新）

### FR-3 已闭环

- `resolveDefaultAgentId()` 从本机已启用且 `dispatchable` 的连接器中按 `lastActive ?? updatedAt` 选择最近者；`jobAgentRunner` 仅在步骤没有 `agentId` 时使用它，并把实际 ID 写入 Dispatch。
- 该解析不读取其他 Worker 的配置。没有默认连接器时仍明确失败。普通本机单 Agent 表单现在显式提交所选 `agentId`；云节点步骤不要求本机 ID。
- 新增回归 `legacy step without agentId uses independent default resolver and persists actual agent`，验证旧 A 步骤使用独立 default resolver，B/S 不受影响，汇总 prompt 含默认 Agent 的真实输出。

### 可复现测试已入仓库

- 新增 `tests/job-engine/`：6 个测试文件、构建入口 `run.cjs`、electron/workflow/notify/windows 测试替身。
- `npm run test:jobs` 在系统临时目录重新 esbuild 当前源码并逐文件运行；所有模块共用同一个 `jobStore.js`，结束后删除 bundle。各测试自己的临时 userData / 外部目录由 `after` 删除。
- 最终结果 **27/27 pass / 0 fail**。`esbuild` 显式加入 devDependencies，版本沿用 lockfile 中已有 0.21.5，未新增依赖树。
- 此前 `/tmp/workon-job-tests` 及其中可能产生 Store 双实例的旧打包方式已删除；后续只以仓库命令为准。

### 最终真实应用验证

- `npm run typecheck`、`npm run typecheck:e2e`、`npm run build` 均通过（默认 Agent 与测试固化前的业务源码；测试固化只改 package/test 文件，随后又通过 `test:jobs`。独立 Review 前可再跑一次三项作为最终提交状态证据）。
- 全新 `/tmp/workon-e2e-final` 档案、最终构建、真实 HTTP 假 Agent + 真实 IPC：3 条 Dispatch succeeded，结果 `SUMMARY-RECEIVED:true`。
- 真实 IPC 取消：A/B 各一次调用，取消后两条 Dispatch=cancelled、各忽略 1 个过期事件，Job=canceled，等待后汇总调用 0。
- 最终真实 UI `?v10=1`：保存的 plan 为 A/B/synthesize 且三个显式 agentId 正确；运行成功，刷新后步骤与 Dispatch 详情可见。作业 `job_mxfecneu_37vewk` 三条 Dispatch 均 succeeded；临时 Agent/Commitment 已在 finally 删除，随后整个档案删除。
- 完整既有 Playwright（未修改测试）在真实 **1920×1080** Electron 窗口通过：**19 passed / 2 skipped / 0 failed / 0 did not run / 18.6s**。两个 skip 是既有情报用例的条件跳过。
- 1180×780 默认窗口下 C4/C5 曾失败，测量到知识详情按钮被相邻布局遮挡、回顾计划标题 `width=0`；CDP 伪造视口会使默认浮层的响应式与实际宽度不一致。真实窗口放大到 1920×1080 后全部通过。未修改 `App.tsx`，该窄窗问题仅作为既有/独立 UI 风险记录，不宣称已修复。
- 真实重启双 unknown 恢复的证据来自最后异常处理改动前的运行；其后的 Node 覆盖仍在，最终构建又复验了成功、取消和 UI。不要把旧截图或临时日志当作仍可打开的文件：它们已随 `/tmp` 清理；本段与 tasks.md 是结果记录。

### 清理与当前阶段

- 9444 隔离应用已停止；只针对 `/tmp/workon-e2e-final`、`/tmp/workon-parallel-final` 等本需求进程精确匹配，未连接或关闭 9333 日常实例。
- 已删除 `/tmp/workon-e2e-final`、`/tmp/workon-parallel-final`、`/tmp/workon-parallel-e2e`、`/tmp/workon-job-tests`、unknown fixture、task/safe-cwd/job-build 等自有临时路径；未删除真实 Application Support 数据。
- 仓库无 `SCENARIO-E2E-` 测试产物；E2E 的 test-results 被 gitignore。`git diff --check` 通过，`git diff -- src/renderer/src/App.tsx` 为空。
- Task 1–6 均已写 Completion Evidence 并标记 completed；队列无 pending issue。下一步更新台账为“实现与自验证完成，待独立 Review”，然后按 Spec Mode 创建 `review.md`，启动全新上下文只读 Review。只有最新 Review=pass 才能向用户宣称最终完成；不 commit、不 push。

## 11. Review R1 修复与复验（2026-12-10）

### R1 全部 actionable finding 已修复

- I-1 prompt 预算：按依赖数分配 goal/step/system 段落，依赖 > 6 使用紧凑块，尾部兜底 `clipSection`；长目标回归保留 worker-b 与 A/B 唯一标记。
- I-2 审批传播：`depsNotSucceeded()` 区分“本轮已批准、尚未执行的 shell”与其他失败；批准前及 `confirmed:false` 不跳过下游，批准后真实失败才 skipped。
- I-3 产物 TOCTOU：同一 fd 上 `O_NOFOLLOW` 打开、`fstat` 普通文件、realpath/ inode 复核、按 fd 限字节读取；目录枚举前后复核身份。lstat 后替换外部 symlink 的回归确认 `OUTSIDE-SECRET` 不进入 resultRef。
- I-4 终态持久化：`finishAgentDispatch()` 写失败回滚并返回 `persistenceFailed`；`commitJobUpdate()` 完整恢复失败 patch 新增字段；成功/失败 Job 终态与云端 done/error/result 均检查提交，失败进入 needs_human 且不更新 Commitment、不调用汇总。
- I-5 取消守卫：succeeded/failed/canceled 不可取消；`cancelJobWithDispatches()` 原子转换 Job/Dispatch/Step，unknown 清除 reason，迟到结果只 ignored；UI 仅在实际可恢复状态显示重跑/确认。
- I-6 onHandle 竞态：注册前后复核 Job/Step/Dispatch 代际，失效即 `handle.cancel()` 且不注册；延迟句柄回归 cancelCalls=1，迟到成功不覆盖 canceled。
- I-7 危险 ID：`isValidStepId()` 统一 `[A-Za-z0-9_-]{1,80}` 并拒绝 `__proto__/constructor/prototype`；stepStates 使用 null-prototype + own-property，旧数据异常键被过滤且不污染原型。
- I-8 详情：Dispatch 展示 agentId/attempt/jobAttempt/runId/ignoredEvents 与受控 resultRef 工作区，无结果明确“无”，不渲染完整 cwd 或幂等键。

### 测试与真实应用复验

- `npm run test:jobs`：**39/39 通过**（新增 6 条 R1 反例 + 3 条 React 详情快照）；`npm run typecheck`、`typecheck:e2e`、`npm run build`、`git diff --check` 通过；`git diff -- src/renderer/src/App.tsx` 为空。
- 全新隔离 `/tmp/workon-r2-final`（未采集、未使用真实 Agent/凭证）真实 Electron + CDP：
  - 完整既有 Playwright：**19 passed / 2 skipped / 0 failed / 18.7s**（1920×1080 真实窗口）。
  - 首次失败原因是首启“欢迎使用 WorkOn”采集授权遮罩拦截点击；选择“先不采集”后全量通过，与业务代码无关。
  - 真实 IPC：危险步骤 ID 在 `jobs:saveCommitment` 被拒；wait Job 运行后首次取消 true、再次取消 false，Job=canceled、Step=failed 且无 needsHumanReason。
  - 真实 UI `?v10=1`：事务面板渲染正常，取消作业详情显示“用户取消作业”，无“放弃并重跑/确认执行”，无 console/page 错误。
- 隔离应用已停止，`/tmp/workon-r2-final` 与截图/日志已删除；未连接或关闭日常 9333 实例；仓库无 `SCENARIO-E2E-` 残留，`test-results/` 被 gitignore。

### 当前阶段

- tasks.md 全部 Task 与 Issue 均为 completed，队列无 pending/in_progress/blocked。
- 下一步：发起全新上下文只读 Review R2；pass 才可最终汇报，fail 则把新 finding 追加为 pending Issue 修复后再换新 reviewer。不 commit、不 push。
