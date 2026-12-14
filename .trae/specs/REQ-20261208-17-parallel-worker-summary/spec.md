# 双 Worker 并行汇总闭环 - 产品需求文档

## Overview
- **Summary**：在 WorkOn 现有「事务 / 长任务」中增加一个可恢复、可审计的本地多 Agent 最小闭环：两个独立 Worker 并行处理同一目标的两个子任务，全部成功后由汇总步骤基于二者真实输出形成结果。
- **Purpose**：把当前串行、本地不能执行 `agent` 步骤、缺少派发身份与中断恢复的 Job 引擎，推进到 Orca 式 Run / Task / Dispatch 的最小可用形态，同时避免直接引入 Git worktree、自动合并和持久会话等更大复杂度。
- **Target Users**：使用已配置 HTTP / CLI / ACP 外部 Agent 完成资料分析、方案对照、文本处理等可并行任务的单一本机用户。

## Goals
- 两个无依赖 Agent 步骤真正并行，而不是仅调整拓扑排序后的执行顺序。
- 汇总步骤只在两个前置 Worker 均成功后运行，并能取得两个 Worker 的真实输出。
- 每次派发有稳定身份、状态、尝试序号和结果引用；重复完成事件不得重复推进同一派发。
- 应用重启、取消、失败和重试不会把未知结果误报为成功，也不会无界重复外部副作用。
- 用户能在现有事务面板看到每个 Worker / 汇总步骤的状态、错误、耗时和输出入口，并能取消运行中的作业。
- 每个 Worker 使用独立工作目录；本期只收集该目录中的文件清单与文本产物预览，不自动合并或修改真实项目。

## Non-Goals
- 不实现 Git worktree、分支创建、commit、diff 行级评论、approve/merge 或自动清理真实仓库。
- 不实现持久多轮 Agent 会话、中途发消息、问题信箱、decision gate、IM / 移动审批。
- 不实现通用模型自主建任务、子 Agent 工具、Webhook / RRULE / 邮件 / 日历触发。
- 不改造云端 `tools/workon-job-server` 的并行引擎；本期只增强本地执行路径。
- 不做通用 shell / fs / web 工具，不做 computer use，不做小红书自动互动。
- 不修改 `src/renderer/src/App.tsx` 的 Today 主界面，不改变主导航结构。
- 不承诺任意 CLI Agent 支持安全并发、取消或幂等；仅保证 WorkOn 自身的调度与状态语义。

## Background & Context
- 当前 `JobStep` 已支持 `agent`、`dependsOn`、重试、超时、审批和每步状态，但本地 `runStep` 对 `agent` 直接报错，只有云节点能执行。
- 当前 `orderSteps()` 只做排序，主循环使用 `for...of` 并逐个 `await`，因此即使两个步骤没有依赖也仍然串行。
- 当前 `StepState` 只有状态、输出、时间、等待时间、消息和用量；没有 `dispatchId`、`attempt`、幂等键、结果引用或运行身份。
- `dispatchAgent()` 已要求显式确认、校验 Agent 启用状态和工作目录，并统一适配器事件、调用留痕及错误翻译；它一次等待到运行结束，固定超时 180 秒，不暴露本次 `runId`。
- `agents.ts` 的活动运行集合支持取消，但 `jobExecutor` 只保存 shell 子进程；取消 Job 尚不能取消在途外部 Agent。
- `initJobStore()` 把所有重启前 `running / leased` 作业直接重新排队。对已经发出的外部 Agent 请求，这会形成重复执行且可能覆盖原有失败原因。
- `JobsBlock` 构造了 `plan`，但保存 Commitment 时没有传入；preload 和主进程 IPC 已接受 `plan`。
- 上一轮 Orca 对照确定首个闭环为“两个无依赖 worker 并行 + 一个汇总 Task + worker_done 绑定 dispatch/task/outcome/resultRef + 幂等恢复 + Changeset 审查”。本期以独立目录的产物清单 / 预览替代完整 Changeset 审查，Git 与合并留待下一期。

## Functional Requirements
- **FR-1：并行计划创建**：用户可在事务面板选择“双 Worker 汇总”，选择两个已启用且可派发的 Agent，填写总目标、两个子任务和可选汇总要求；创建由 `worker-a`、`worker-b`、`synthesize` 组成的固定 DAG，汇总依赖两个 Worker。
- **FR-2：向后兼容的计划校验**：保存和执行时校验步骤 ID 唯一、依赖指向存在的步骤、无环、汇总依赖完整；既有单步骤 / 多步骤串行计划继续可运行，未知或非法计划不得被静默修正后执行。
- **FR-3：本地 Agent 执行**：本地 `agent` 步骤通过已注册 Agent 适配器执行，沿用显式授权、8000 字 prompt 上限、cwd 安全校验、调用留痕和结果解释；步骤可配置 `agentId` 与超时，缺省沿用现有 Agent 选择 / 180 秒上限。
- **FR-4：上下文注入**：Worker 收到自己的目标与总目标；汇总步骤的 prompt 由系统追加两个前置步骤的成功输出和结果引用，明确标注来源。缺失、失败或被跳过的前置输出不得被伪装成成功结果。
- **FR-5：依赖调度与并发上限**：执行器按 ready 集合调度；无未完成依赖的步骤可并行，单 Job 默认最多 2 个同时运行的 Agent，汇总只能在两个 Worker 都成功后启动。既有 shell / http / model / wait / notify 行为不得回归。
- **FR-6：派发记录**：每次实际启动外部 Agent 前持久化 Dispatch，至少包含 `id`、`jobId`、`stepId`、`attempt`、`idempotencyKey`、`agentId`、`cwd`、`state`、`startedAt`；结束后记录 `runId?`、`endedAt`、`outcome`、`error?`、`resultRef?`。
- **FR-7：结果与产物引用**：成功 Dispatch 保存受限输出和 `resultRef`；若工作目录产生文件，则记录相对路径、大小、修改时间和文本文件预览。文件枚举不得越出该 Job / Step 专属目录，不读取二进制或超大文件。
- **FR-8：完成幂等**：同一 Dispatch 的重复完成事件、重复 `worker_done` 投影或重复执行唤醒只能生效一次；只有当前 attempt 且仍处于活动状态的 Dispatch 可以推进步骤，过期 attempt 的结果必须忽略并留审计事件。
- **FR-9：失败与跳过传播**：任一 Worker 失败或取消时，不得启动汇总；另一个 Worker 的结果独立保留。默认策略下可重试失败步骤，但重试必须创建新 attempt / Dispatch；达到上限后 Job 失败，依赖步骤标记为 skipped，并给出具体失败步骤。
- **FR-10：取消**：取消活动 Job 时停止调度后续 ready 步骤，尽力取消当前 attempt 对应的 Agent 运行；已完成步骤与产物保留。取消后迟到的完成事件不得把 Job 改回成功。
- **FR-11：重启恢复**：应用启动或 Job 再次被唤醒时，不得把状态为 `dispatching / running` 且结果未知的 Dispatch 当成已成功，也不得直接盲目重放所有外部请求。无法证明远端完成状态时，将 Job 置为 `needs_human`，说明“结果未知，可重新执行该步骤或取消”，由用户决定；已有完整结果的步骤不重跑。
- **FR-12：人工恢复入口**：`needs_human` 必须区分 shell 命令确认与未知 Agent 结果；未知结果支持“放弃未知尝试并重跑该步骤”和“取消 Job”。重跑使用新 attempt，旧 Dispatch 标记为 `abandoned`，不能再接收结果。
- **FR-13：可观察性**：事务面板展示每个步骤的 pending / running / waiting / needs_human / succeeded / failed / skipped、尝试次数、耗时、错误和输出；可展开查看 Dispatch ID、Agent、run ID、结果引用与文件预览。30 秒轮询与 `job:changed` 通知继续工作。
- **FR-14：测试与清理入口**：提供仅在开发 / E2E 环境启用的确定性测试适配器或等价测试接缝，用于控制并发、延迟、失败和重复回调；不得要求真实模型、真实 CLI 或产生外部费用。所有测试 Agent、Commitment、Job、事件与临时目录在结束后清理。
- **FR-15：创建参数完整**：修复事务面板保存时遗漏 `plan` 的问题，并在 IPC 边界验证 `plan`、Agent ID、prompt 长度、依赖和超时；渲染层不可信输入不能绕过限制。

## Non-Functional Requirements
- **NFR-1：低资源**：单 Job Agent 并发默认不超过 2；不引入新的常驻进程、数据库或网络端口；事件与输出继续受长度限制，避免把大文件 / 大输出写入 `jobs.json`。
- **NFR-2：安全边界**：Worker 工作目录位于 `userData/job-workspaces/<jobId>/<stepId>`；`cwd` 必须通过现有主目录安全校验并解析到允许的工作区，禁止 `..`、符号链接逃逸和任意读取文件作为产物。
- **NFR-3：状态可靠性**：关键状态转换与 Dispatch 创建必须先持久化再发起外部调用；`jobs.json` 继续原子写，事件日志追加写。崩溃窗口允许产生“结果未知”，不允许凭空成功或重复完成同一 Dispatch。
- **NFR-4：兼容性**：既有 `jobs.json` 缺少 Dispatch 字段时可读取；云端 Job 快照 / 事件字段保持向后兼容，不让旧节点因新增必需字段失败。
- **NFR-5：可维护性**：DAG 调度、Dispatch 生命周期、产物收集和 Agent 调用从 `jobExecutor.ts` 拆到边界清晰的模块；共享类型只放在 `src/shared/job.ts` 或独立的 orchestration 共享模块。
- **NFR-6：验证**：`npm run typecheck`、`npm run typecheck:e2e`、`npm run build` 通过；新增确定性自动化覆盖并行、汇总、失败、重复完成、取消、重启恢复和非法 DAG；既有 E2E 不出现回归。
- **NFR-7：界面克制**：复用 `.v10-jobs-*` 视觉语言，不新增独立页面或主导航；表单在窄面板内可用，不修改 Today 主界面。

## Constraints
- **Technical**：Electron 33 / TypeScript / React 18；主进程与渲染进程通过 contextBridge IPC；当前没有 Vitest / Jest，优先使用 Node 内置测试运行器或可被现有 TypeScript 构建检查的确定性 E2E 方案，不擅自引入大型测试框架。
- **Business**：不自动操作真实仓库，不自动发布外部内容；外部 Agent 调用必须沿用显式确认和调用留痕。
- **Dependencies**：依赖现有 Agent 注册表、适配器、`jobStore`、`jobScheduler`、通知与窗口 IPC；HTTP Agent 目前不支持请求级幂等键，因此不能承诺跨进程 exactly-once。
- **Environment**：当前工作区被标记为不受信任，但用户已明确要求开发；不执行仓库外脚本。测试不得使用真实 Agent 凭证或真实业务数据。

## Assumptions
- 首期两个 Worker 可以选择同一个 Agent 连接器，但进程级并发是否安全由该 Agent 自身负责；UI 给出提示。
- 汇总仍通过一个 Agent 步骤完成，而不是内置模型；若用户只有一个可用 Agent，可允许两个 Worker 共用，但至少需要一个可派发 Agent。
- “结果引用”首期指本机 Job 输出记录与工作目录中的相对产物，不是内容寻址的 Changeset。
- 重启后若适配器已经完整返回且状态已落盘，则该步骤按成功保留；只有“已发出但无终态”的 Dispatch 需要人工处理。
- 现有单 Job `policy.timeoutMs` 是整个作业的超时；本期保留语义，同时允许 Agent 步骤使用更短的显式超时。

## Acceptance Criteria

### AC-1: 双 Worker 真正并行且汇总使用真实输出
- **Type**：`rule`
- **Given**：两个可控制延迟的测试 Agent，Worker A 在收到请求后等待 Worker B 也被调用，两个 Worker 返回各自唯一标记，汇总 Agent 回显收到的两个标记。
- **When**：用户创建并运行“双 Worker 汇总”Job。
- **Then**：两个 Worker 在彼此结束前均已进入运行状态；汇总只在二者成功后启动，其输入包含 A / B 的真实输出和步骤 ID；最终 Job 成功且结果来自汇总输出。
- **Pass Condition**：自动化记录的最大同时运行 Worker 数为 2，调用顺序满足 A、B 均先于 synthesize，汇总输入含两个唯一标记，且没有伪造的“已完成”内容。
- **Evidence**：确定性测试事件时间线、Job / Step / Dispatch 快照、汇总 prompt 记录、E2E 或集成测试输出。

### AC-2: 失败、取消和重复回调不会误报成功
- **Type**：`rule`
- **Given**：一个 Worker 成功，另一个 Worker 失败 / 被取消，或同一 Dispatch 的完成回调被重复投递。
- **When**：Job 执行及重复唤醒发生。
- **Then**：汇总不启动，Job 最终失败或取消；成功 Worker 的输出保留，失败原因定位到具体步骤；重复回调不新增 Dispatch、不重复完成步骤、不覆盖首个有效终态。
- **Pass Condition**：失败 / 取消 / 重复三类断言全部通过；不存在 `synthesize` 调用；每个 attempt 至多一次有效终态投影；Job 不为 succeeded。
- **Evidence**：测试调用计数、事件日志、Dispatch 状态与步骤状态。

### AC-3: 重启后的未知结果可恢复且不盲目重放
- **Type**：`rule`
- **Given**：一个 Dispatch 已持久化为 dispatching / running，外部是否完成无法从现有记录证明；另一个 Worker 已成功。
- **When**：重新初始化 Store 并调度该 Job。
- **Then**：已成功步骤不重跑，未知步骤使 Job 进入 `needs_human`，且不会自动再次调用 Agent；用户选择重跑后创建新 attempt，旧 Dispatch 被 abandon，迟到结果无效；选择取消则 Job 取消。
- **Pass Condition**：重启后自动外部调用次数为 0；人工重跑只新增 1 个当前 attempt；旧 attempt 的伪造完成事件不能推进状态。
- **Evidence**：模拟重启测试、状态转换日志、调用计数、旧 / 新 Dispatch ID。

### AC-4: 依赖、工作目录和产物访问安全
- **Type**：`rule`
- **Given**：非法 DAG、重复步骤 ID、缺失依赖、越界 cwd、`../` 或符号链接产物路径、二进制 / 超大文件。
- **When**：保存或执行计划、收集 Worker 产物。
- **Then**：非法计划被拒绝且不执行；越界目录和文件不被读取；受限文件不出现在产物预览中；有效文本产物有相对路径、大小与预览。
- **Pass Condition**：安全负例全部返回明确错误，外部 Agent 调用次数为 0；有效目录隔离测试通过，产物路径均为相对路径且解析后仍位于对应步骤目录。
- **Evidence**：校验与路径安全单元 / 集成测试、错误消息、产物清单。

### AC-5: 既有 Job 主链路与界面保持可用
- **Type**：`rule`
- **Given**：已有旧版 Job / Commitment 数据，以及单步骤 shell、http、model、wait、notify 或既有串行计划。
- **When**：升级后读取数据并运行可行的回归场景，打开事务面板。
- **Then**：旧数据无需手工迁移；原保存流程会携带 plan；旧步骤行为与审批 / 取消语义不被破坏；新双 Worker 表单和步骤详情可见，Today 主界面未修改。
- **Pass Condition**：类型检查、构建与既有 E2E 通过；至少一个旧计划兼容性测试和一个 shell 审批 / 取消回归通过；`git diff` 不含 `src/renderer/src/App.tsx`。
- **Evidence**：测试命令输出、旧 fixture 快照、界面 E2E / 截图、变更文件清单。

### AC-6: 实现清晰度与故障可诊断性
- **Type**：`rubric`
- **Dimension**：模块边界、状态可解释性与运营可诊断性。
- **Scale**：1-5
- **Anchors**：1 = 并发与恢复逻辑继续堆在单个执行函数中，错误无法定位到 Dispatch；3 = 已拆出主要函数，但仍有隐式状态或日志不足以还原一次执行；5 = 调度、Dispatch 生命周期、Agent 调用与产物职责清晰，任一终态 / 重试 / 忽略的过期结果都能通过 Job 事件和 Dispatch 记录还原，界面错误与记录一致。
- **Pass Threshold**：>= 4
- **Evidence**：代码审阅、典型成功 / 失败 / 重启 Job 的事件时间线、界面详情与独立评审意见。

## Open Questions
- [ ] 是否同意首期不接 Git worktree / 自动合并，只用独立空目录与产物清单？本规格默认同意此收敛范围。
- [ ] 未知 Agent 结果重启后采用 `needs_human` 手动重跑，而非自动重试；本规格默认采用更保守策略。
