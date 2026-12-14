# 双 Worker 并行汇总闭环 - Independent Review

- [ ] CP-R1: 两个无依赖 Worker 在彼此结束前运行，汇总仅在二者成功后启动且使用真实输出；UI 能创建完整固定 DAG。
  - **Type**: `rule`
  - **Covers**: AC-1、TR-3.1、TR-5.1、TR-6.1、FR-1、FR-4
  - **Evidence**: **fail（R1-F1）**。正常并发和短输出通过；独立构造长目标/长要求/A/B 输出后，最终 7990 字 prompt 中 worker-b 及双方末尾唯一标记均被截掉。

- [ ] CP-R2: 失败、取消、重复终态与重复唤醒不会启动汇总、伪造成功或覆盖首个有效结果。
  - **Type**: `rule`
  - **Covers**: AC-2、TR-1.3、TR-2.2、TR-3.2、TR-3.3、TR-5.2、TR-6.1、FR-8、FR-9、FR-10
  - **Evidence**: **fail（R1-F4、R1-F5、R1-F6）**。重复终态主路径有效；终态写盘失败仍 applied=true、成功 Job 可被取消、取消早于 onHandle 时不补取消。

- [ ] CP-R3: 重启后的未知 Dispatch 不盲目重放；人工恢复使用新 attempt，旧结果失效，多个人工闸门不能被绕过。
  - **Type**: `rule`
  - **Covers**: AC-3、TR-4.1、TR-4.2、TR-4.3、TR-4.4、TR-5.2、TR-6.2、FR-11、FR-12
  - **Evidence**: **fail（R1-F4、R1-F5）**。重启 unknown 不自动重放和双闸门恢复通过；unknown 取消留下 running Dispatch 与 needsHumanReason，且终态持久化失败会破坏恢复依据。

- [ ] CP-R4: 非法计划、未授权/无效调用、越界 cwd、符号链接和不安全产物被拒绝；IPC 不能绕过 ID、attempt、prompt、依赖与超时限制。
  - **Type**: `rule`
  - **Covers**: AC-4、TR-1.1、TR-2.1、TR-2.3、TR-6.3、FR-2、FR-15、NFR-2
  - **Evidence**: **fail（R1-F3、R1-F7）**。静态 symlink、非法依赖和 cwd 负例通过；产物 lstat→read 可被替换为外部 symlink，`__proto__` 步骤 ID 可使 stepStates 丢失。

- [ ] CP-R5: 旧 Job 数据与既有 shell/http/model/wait/notify/串行计划保持兼容，创建参数完整，类型检查、构建和既有 E2E 通过，Today 主界面未改。
  - **Type**: `rule`
  - **Covers**: AC-5、TR-1.2、TR-3.4、TR-5.3、TR-6.4、FR-2、FR-3、FR-5、FR-15、NFR-4、NFR-6
  - **Evidence**: **fail（R1-F2）**。类型检查、构建、App.tsx 空 diff 通过；已复现 shell s1 审批后下游 s2 被提前 skipped，最终 maxAttempts=1 的 Job failed。

- [ ] CP-R6: 每次外部调用前持久化可追踪 Dispatch，记录 attempt、幂等键、Agent、cwd、run/error/resultRef；步骤与事件能解释当前状态和过期结果。
  - **Type**: `rule`
  - **Covers**: FR-6、FR-7、FR-8、FR-13、NFR-3、TR-1.3、TR-2.2、TR-5.2
  - **Evidence**: **fail（R1-F4、R1-F8）**。Dispatch 字段与创建前落盘齐全；终态写失败被忽略，UI 未展示 Agent 与完整结果引用身份。

- [ ] CP-U1: 调度、Dispatch 生命周期、产物与 Agent 调用边界清晰；终态、重试、忽略事件和界面记录足以诊断一次执行。
  - **Type**: `rubric`
  - **Covers**: AC-6、TR-2.4、TR-3.5、NFR-5
  - **Scale**: 1-5
  - **Anchors**: 1 = 并发与恢复继续堆在单个执行函数，错误无法定位到 Dispatch；3 = 已拆出主要函数，但仍有隐式状态或日志不足以还原执行；5 = 调度、Dispatch、Agent 调用与产物职责清晰，任一终态 / 重试 / 忽略过期结果均可通过事件与 Dispatch 还原，界面错误与记录一致。
  - **Pass Threshold**: >= 4
  - **Evidence**: **fail，3/5（R1-F2、R1-F4、R1-F5）**。模块已拆分且常规路径可追踪，但审批跳过、取消与写失败等隐式状态使终态不能可靠还原；未达阈值 4。

- [ ] CP-U2: 双 Worker 创建、状态/错误/输出/产物展示和人工恢复路径可用，并与现有事务面板视觉一致。
  - **Type**: `rubric`
  - **Covers**: AC-6、TR-5.4、NFR-7、FR-13
  - **Scale**: 1-5
  - **Anchors**: 1 = 表单拥挤且错误 / 输出不可辨；3 = 能完成操作但详情较难追踪；5 = 创建路径清晰，状态 / 错误 / 产物易读，窄面板换行合理且与现有视觉一致。
  - **Pass Threshold**: >= 4
  - **Evidence**: **fail，3/5（R1-F5、R1-F8）**。创建、输出和文件入口可用；取消后仍显示必然失败的恢复操作，Agent/结果引用信息不完整。本轮未独立复验视觉与窄面板。

## Review History

### Review R1
- **Result**: `fail`
- **Evidence**: 全新上下文只读 reviewer 独立阅读规格、diff、周边调用方与测试，并复跑 `npm run test:jobs`（27/27）、typecheck、build、diff 检查；另用临时目录故障注入复现以下反例。Reviewer 未修改代码或规格。
- **Uncovered**: 未重跑既有 Playwright 或真实 Electron/IPC/UI；未做全部崩溃点注入、真实 CLI/ACP 或云节点并行 E2E；HTTP 无请求级幂等键，不承诺远端 exactly-once。

#### R1 Findings

- **R1-F1 / actionable / high**：`jobAgentRunner.ts` 最终 prompt 从尾部统一截断，长目标/要求会整段丢掉后拼接的 Worker B。需按目标、要求和每个依赖分配分段预算，并补长上下文回归。映射 AC-1、FR-4、CP-R1；Issue I-1。
- **R1-F2 / actionable / high**：依赖传播把已批准但尚未执行的 `needs_human` 上游当成失败，审批后下游提前 skipped。需只对已 failed/skipped 或审批明确结束的依赖传播失败，并在每轮后重算 ready。映射 AC-5、FR-5/9、CP-R5；Issue I-2。
- **R1-F3 / actionable / high security**：产物收集 `lstatSync` 与 `readFileSync` 之间存在 symlink 替换 TOCTOU，外部内容可进入 preview。需对同一打开 fd 使用 `O_NOFOLLOW`（可用平台）、`fstat` 普通文件校验并从 fd 读取，目录遍历同样防替换。映射 AC-4、FR-7、NFR-2、CP-R4；Issue I-3。
- **R1-F4 / actionable / high**：`finishAgentDispatch()` 忽略 `flushJobStore()` false，写盘失败仍 applied=true，内存 succeeded，执行器可继续汇总并报告成功。终态提交必须与原子写结果一致，失败时回滚/不提交并让执行器安全停止；关键 Job 终态同样处理。映射 NFR-3、AC-2/3、CP-R2/R3/R6；Issue I-4。
- **R1-F5 / actionable / medium**：unknown 取消后 Job=canceled、Step=failed，但 needsHumanReason 未清、Dispatch 仍 running，UI 仍显示不可执行的“放弃并重跑”；同时已 succeeded 的 Job 可被取消覆盖。取消需终态守卫和 unknown 专用终态清理，UI 仅对可恢复状态显示操作。映射 AC-2/3/5、FR-10/12/13、CP-R2/R3/U2；Issue I-5。
- **R1-F6 / actionable / medium**：取消发生在 adapter start 与 onHandle 注册之间时，句柄到达后未补取消，cancelCalls=0。需在注册时复核取消/abandoned 代际并立即 cancel。映射 AC-2、FR-10、CP-R2；Issue I-6。
- **R1-F7 / actionable / medium**：`__proto__` 可通过步骤 ID 校验并触发普通对象原型 setter，stepStates 无 own key，持久化/重载后状态丢失。需限制安全 ID 字符集并使用 null-prototype/own-key 防护，补 IPC 与 Store 负例。映射 AC-4、FR-2/15、NFR-3、CP-R4；Issue I-7。
- **R1-F8 / actionable / low**：UI 未展示 `dispatch.agentId` 与完整 resultRef 身份（attempt/cwd 等），不满足 FR-13 的可诊断要求。需补 Agent、Dispatch attempt、jobAttempt 和结果引用身份/受控工作区展示。映射 FR-13、AC-6、CP-R6/U2；Issue I-8。
- **R1-F9 / advisory / medium**：Job 总超时不约束在途 Agent，Agent timeout 也未与 Job 剩余 deadline 取最小值；属既有总超时限制的放大。后续统一 deadline 并取消在途调用，不单独作为本次阻塞 Issue。

### Review R2

- **Result**: `pass`
- **Reviewer**: 全新上下文只读 reviewer（未参与实现），未修改代码、规格或记录；临时探针仅在 `/tmp`，结束已删除。
- **Commands re-run（真实输出）**:
  - `npm run test:jobs`：**39 tests / 39 pass / 0 fail**。
  - `npm run typecheck`、`npm run typecheck:e2e`、`npm run build`：退出 0（build `✓ built in 1.71s`）。
  - `git diff --check`：退出 0；`git diff -- src/renderer/src/App.tsx`：0 字节。
- **Independent probes**: 自建 14 项临时探针（独立 esbuild，未改仓库测试）**14/14 pass**，覆盖 I-4 终态写失败（无汇总、无 succeeded、Commitment 不变）、I-3 lstat 后 symlink 替换（外部标记不出现）、I-1 长 prompt（7985 字仍含 worker-b 与全部唯一标记）、I-2 审批前后下游状态、I-5 终态取消拒绝与 unknown 取消、I-6 延迟 onHandle 补取消（cancelCalls=1）、I-7 危险 ID 与重载、I-8 渲染身份与脱敏。
- **Uncovered**: 未独立重跑真实 Electron IPC/UI 与 Playwright（采信实现者的隔离档案记录）；未做全崩溃点注入、真实 CLI/ACP 或云节点并行 E2E；HTTP 无请求级幂等键。

#### R2 检查点结论（复核 R1 失败项均已转 pass）

- **CP-R1 / pass**：barrier 并发与汇总真实输入、长 prompt 分段预算均通过独立探针。
- **CP-R2 / pass**：失败、取消、重复终态、写盘失败均不启动汇总或伪造成功。
- **CP-R3 / pass**：重启 unknown 不重放；人工恢复新 attempt；unknown 取消清理 Dispatch/原因。
- **CP-R4 / pass**：非法 DAG、危险 ID、cwd、symlink TOCTOU、二进制/超大产物负例通过。
- **CP-R5 / pass**：旧 fixture、shell 审批回归、类型检查、构建、`App.tsx` 空 diff 通过。
- **CP-R6 / pass**：Dispatch 字段与创建前落盘齐全，UI 展示 Agent/attempt/jobAttempt/resultRef 身份。
- **CP-U1 / pass，4/5**：模块拆分清晰，终态/重试/忽略事件可由 Dispatch 与事件还原。
- **CP-U2 / pass，4/5**：创建、状态、错误、产物与恢复路径可用，取消后不再显示不可执行操作。

#### R2 Findings（均 advisory，不阻塞）

- **R2-F1 / advisory / low**：`jobStore.ts` 的 `prepareStepRetry()` 与 `abandonUnknownDispatches()` 忽略 `flushJobStore()` 返回值；写盘失败仍可能返回可推进，崩溃后磁盘回到旧 unknown（不会误报成功，但与 I-4 口径不一致）。
- **R2-F2 / advisory / low**：`jobBridge.ts` 云端 done/result 直接提交 succeeded，未校验本地是否已 canceled；迟到云端成功可覆盖 canceled。属既有云端回流路径，本期未改造云引擎。
- **R2-F3 / advisory / low**：非 Agent 步骤成功仍使用异步 `scheduleFlush`；实测写失败会因后续 `createAgentDispatch` 同步落盘失败而阻断外部调用，故无越权调用，仅记录。
- **R2-F4 / advisory / low**：`jobPlan.readySteps`、`stepWorkspaceDisplay`、`abandonUnknownDispatches` 为无引用死代码（维护性）。
- **R2-F5 / advisory / medium**：Job 总超时仍不约束在途 Agent，Agent timeout 未与剩余 deadline 取最小值（延续 R1-F9，未阻塞）。

#### 验收结论

- Review R2 = `pass`；无 actionable finding，无阻塞检查。
- AC-1～AC-6 均有独立证据；rubric 均达到阈值（AC-6 评 4/5）。
- 可向用户报告完成；仍未 commit / push（用户未要求）。
