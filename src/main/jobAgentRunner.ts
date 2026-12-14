/**
 * Job Agent 步骤运行时：prompt 组装、Dispatch 生命周期、取消与产物收集。
 * 不负责 DAG 调度；由 jobExecutor 在 ready 时调用。
 */
import { app } from 'electron'
import path from 'path'
import type { AgentRunHandle } from '@shared/agentAdapter'
import type { AgentDispatchRecord, JobRecord, JobAgentStep, StepResultRef } from '@shared/job'
import {
  createAgentDispatch,
  finishAgentDispatch,
  getDispatch,
  getJob,
  markDispatchRunning
} from './jobStore'
import { collectStepArtifacts, prepareAttemptWorkspace, renderResultRef } from './jobArtifacts'

const MAX_PROMPT = 8000
const MAX_DEP_OUTPUT = 3000
const MAX_FIXED_GOAL = 1200
const MAX_FIXED_STEP = 1800
const MAX_FIXED_SYSTEM = 600

/** 保留首尾，长输出末尾的结论 / 标记也不会因截断全部丢失。 */
function clipSection(value: string, max: number): string {
  const text = value.trim()
  if (max <= 0) return ''
  if (text.length <= max) return text
  if (max < 24) return text.slice(0, max)
  const marker = '\n…（本段过长，中间已截断）…\n'
  const remaining = Math.max(0, max - marker.length)
  const head = Math.ceil(remaining * 0.65)
  const tail = remaining - head
  return `${text.slice(0, head)}${marker}${tail > 0 ? text.slice(-tail) : ''}`
}

export interface ActiveAgentRun {
  dispatchId: string
  cancel: (reason?: string) => Promise<void>
}

const activeRuns = new Map<string, ActiveAgentRun>()

function runKey(jobId: string, dispatchId: string): string {
  return `${jobId}:${dispatchId}`
}

export function registerActiveAgentRun(jobId: string, dispatchId: string, handle: AgentRunHandle): void {
  activeRuns.set(runKey(jobId, dispatchId), {
    dispatchId,
    cancel: (reason) => handle.cancel(reason)
  })
}

export function unregisterActiveAgentRun(jobId: string, dispatchId: string): void {
  activeRuns.delete(runKey(jobId, dispatchId))
}

export async function cancelAgentDispatch(jobId: string, dispatchId: string): Promise<boolean> {
  const active = activeRuns.get(runKey(jobId, dispatchId))
  if (!active) return false
  try {
    await active.cancel('作业已取消')
  } catch {
    // 适配器取消失败时仍保留取消状态；执行器会终止等待并标记。
  }
  return true
}

export async function cancelAllAgentRunsForJob(jobId: string): Promise<void> {
  const runs = [...activeRuns.entries()].filter(([key]) => key.startsWith(`${jobId}:`))
  await Promise.all(runs.map(async ([key, run]) => {
    activeRuns.delete(key)
    try { await run.cancel('作业已取消') } catch { /* ignore */ }
  }))
}

export async function cancelAllActiveAgentRuns(): Promise<void> {
  const runs = [...activeRuns.values()]
  activeRuns.clear()
  await Promise.all(runs.map((run) => run.cancel('应用退出').catch(() => undefined)))
}

export interface AgentPromptContext {
  job: JobRecord
  step: JobAgentStep
}

/** 汇总只注入已成功依赖的真实输出与产物引用；缺失即拒绝启动。 */
export function buildAgentPrompt({ job, step }: AgentPromptContext): string {
  const deps = step.dependsOn ?? []
  const depRecords = deps.map((depId) => {
    const state = job.stepStates[depId]
    if (state?.status !== 'succeeded') {
      throw new Error(`依赖步骤未成功，不能启动「${step.id}」：${depId}`)
    }
    const depStep = job.plan.steps.find((s) => s.id === depId)
    return { depId, title: depStep?.title ?? depId, state }
  })

  // 先为每个依赖预留固定份额，再给目标 / 当前步骤 / 额外约束分配余额。
  // 不能在最后对整段 prompt 从尾部截断，否则 Worker B 会因拼接顺序整体消失。
  const compactDeps = depRecords.length > 6
  const perDepBudget = depRecords.length > 0
    ? Math.max(80, Math.min(3200, Math.floor(5000 / depRecords.length)))
    : 0
  const fixedAllowance = depRecords.length > 2 ? 1300 : 2200
  const goalBudget = Math.min(MAX_FIXED_GOAL, Math.floor(fixedAllowance * 0.3))
  const stepBudget = Math.min(MAX_FIXED_STEP, Math.floor(fixedAllowance * 0.5))
  const systemBudget = Math.min(MAX_FIXED_SYSTEM, fixedAllowance - goalBudget - stepBudget)

  const sections: string[] = []
  if (job.goal.trim()) sections.push(`【总目标】\n${clipSection(job.goal, goalBudget)}`)
  sections.push(`【当前步骤】\n${clipSection(step.goal, stepBudget)}`)

  if (depRecords.length > 0) {
    const context = depRecords.map(({ depId, title, state }) => {
      if (compactDeps) {
        const output = clipSection(state.output ?? '', Math.max(24, perDepBudget - 70))
        return `--- 依赖 ${depId} ---\n${output || '（无文本输出）'}`
      }
      const outputBudget = Math.max(40, perDepBudget - 180)
      const output = clipSection(state.output ?? '', outputBudget)
      const files = clipSection(renderResultRef(state.resultRef), Math.min(600, Math.floor(perDepBudget * 0.2)))
      return [
        `--- 依赖 ${depId}（${title}）---`,
        output || '（无文本输出，请查看以下产物）',
        `产物引用：\n${files}`
      ].join('\n')
    })
    sections.push(`【前置 Worker 的真实结果】\n${context.join('\n\n')}`)
    sections.push('请仅依据以上真实结果完成汇总；不要声称执行了未发生的操作，不要补造缺失的数据。')
  }

  const system = step.system?.trim()
  if (system) sections.push(`【额外约束】\n${clipSection(system, systemBudget)}`)
  const prompt = sections.join('\n\n')
  if (prompt.length <= MAX_PROMPT) return prompt

  // 兜底仍按段落比例压缩，绝不直接截掉末尾的整个依赖。
  return clipSection(prompt, MAX_PROMPT)
}

export type JobAgentDispatcher = (
  id: string,
  prompt: string,
  cwd: string | undefined,
  confirm: boolean | undefined,
  options?: { timeoutMs?: number; onHandle?: (handle: AgentRunHandle) => void }
) => Promise<{
  ok: boolean
  output: string
  error?: string
  runId?: string
  cancelled: boolean
  durationMs: number
}>

let configuredDispatcher: JobAgentDispatcher | null = null
let configuredAgentIdResolver: (() => string | null) | null = null

/** 应用启动 / 调度器装配时注入真实 Agent 注册表，避免运行时反向加载原生依赖。 */
export function configureJobAgentDispatcher(
  dispatcher: JobAgentDispatcher | null,
  resolveDefaultAgentId?: (() => string | null) | null
): void {
  configuredDispatcher = dispatcher
  configuredAgentIdResolver = resolveDefaultAgentId ?? null
}

export interface RunJobAgentOptions {
  userDataDir?: string
  /** 测试 / 未来内置模型可替换实际派发；缺省使用已装配的真实派发器 */
  dispatcher?: JobAgentDispatcher
  /** 仅用于未显式指定 agentId 的旧步骤；不得从其他步骤借选 */
  resolveDefaultAgentId?: () => string | null
  onDispatch?: (dispatch: AgentDispatchRecord) => void
}

export interface RunJobAgentResult {
  ok: boolean
  output: string
  error?: string
  cancelled: boolean
  dispatchId: string
  runId?: string
  resultRef?: StepResultRef
  ignored?: boolean
  persistenceFailed?: boolean
}

/**
 * 执行一次 Agent 步骤。调用前必须已完成依赖检查和审批。
 * attempt 由执行器分配；本函数保证 Dispatch 落盘后才真正调用外部 Agent。
 */
export async function runJobAgentStep(
  jobId: string,
  step: JobAgentStep,
  input: { jobAttempt: number; attempt: number; agentId?: string; confirmed?: boolean },
  options: RunJobAgentOptions = {}
): Promise<RunJobAgentResult> {
  const job = getJob(jobId)
  if (!job) throw new Error('作业不存在')
  if (job.target.kind !== 'local') throw new Error('本地 Agent runner 不能执行云节点作业')
  const resolver = options.resolveDefaultAgentId ?? configuredAgentIdResolver
  const agentId = input.agentId ?? step.agentId ?? resolver?.() ?? null
  if (!agentId) throw new Error(`步骤「${step.title}」未选择 Agent，且没有可用的默认 Agent`)

  const userDataDir = options.userDataDir ?? app.getPath('userData')
  const cwd = prepareAttemptWorkspace(userDataDir, jobId, step.id, input.attempt)
  const made = createAgentDispatch({
    jobId,
    stepId: step.id,
    jobAttempt: input.jobAttempt,
    attempt: input.attempt,
    agentId,
    cwd
  })
  if (!made.dispatch || !made.created) {
    if (made.dispatch && !made.created) throw new Error('同一 attempt 的 Dispatch 已存在，拒绝重复派发')
    throw new Error(made.error || '创建 Dispatch 失败')
  }
  const dispatch = made.dispatch
  options.onDispatch?.(dispatch)

  let prompt: string
  try {
    prompt = buildAgentPrompt({ job, step })
  } catch (e) {
    finishAgentDispatch(jobId, dispatch.id, { state: 'failed', error: (e as Error).message })
    return { ok: false, output: '', error: (e as Error).message, cancelled: false, dispatchId: dispatch.id }
  }

  const dispatcher = options.dispatcher ?? configuredDispatcher
  if (!dispatcher) {
    finishAgentDispatch(jobId, dispatch.id, {
      state: 'failed',
      error: 'Agent 派发器尚未初始化'
    })
    return {
      ok: false,
      output: '',
      error: 'Agent 派发器尚未初始化',
      cancelled: false,
      dispatchId: dispatch.id
    }
  }
  let result: Awaited<ReturnType<JobAgentDispatcher>>
  try {
    result = await dispatcher(agentId, prompt, cwd, input.confirmed ?? true, {
      timeoutMs: step.timeoutMs ?? 180_000,
      onHandle: (handle) => {
        const latest = getJob(jobId)
        const currentStep = latest?.stepStates[step.id]
        const invalidated = !latest ||
          ['succeeded', 'failed', 'canceled'].includes(latest.state) ||
          currentStep?.dispatchId !== dispatch.id ||
          currentStep.attempt !== input.attempt ||
          (currentStep.status === 'needs_human' && currentStep.needsHumanReason === 'unknown-agent-result') ||
          getDispatch(jobId, dispatch.id)?.state !== 'dispatching'
        if (invalidated) {
          // 取消可能发生在 adapter start 与 onHandle 之间；句柄迟到时必须补一次取消。
          void handle.cancel('作业或尝试已失效').catch(() => undefined)
          return
        }
        markDispatchRunning(jobId, dispatch.id, handle.runId)
        registerActiveAgentRun(jobId, dispatch.id, handle)
        // markDispatchRunning 与注册之间也可能发生同步取消；注册后再复核一次。
        const after = getJob(jobId)
        const dispatchAfter = getDispatch(jobId, dispatch.id)
        if (after?.state === 'canceled' || !dispatchAfter || dispatchAfter.state !== 'running') {
          unregisterActiveAgentRun(jobId, dispatch.id)
          void handle.cancel('作业已取消').catch(() => undefined)
        }
      }
    })
  } catch (e) {
    const error = (e as Error).message || 'Agent 适配器异常'
    finishAgentDispatch(jobId, dispatch.id, { state: 'failed', error })
    return { ok: false, output: '', error, cancelled: false, dispatchId: dispatch.id }
  } finally {
    unregisterActiveAgentRun(jobId, dispatch.id)
  }

  // 即使旧 attempt 已被 abandon，也不在此收集/覆盖；只记录忽略计数。
  const current = getJob(jobId)
  const stillCurrent = current?.stepStates[step.id]?.dispatchId === dispatch.id &&
    current.stepStates[step.id]?.attempt === input.attempt
  if (!stillCurrent) {
    const stale = finishAgentDispatch(jobId, dispatch.id, {
      state: result.cancelled ? 'cancelled' : result.ok ? 'succeeded' : 'failed',
      output: result.output,
      error: '过期 attempt 的完成结果已忽略'
    })
    return {
      ok: false,
      output: '',
      error: '过期 attempt 的完成结果已忽略',
      cancelled: result.cancelled,
      dispatchId: dispatch.id,
      runId: result.runId,
      ignored: !stale.applied
    }
  }

  let resultRef: StepResultRef | undefined
  if (result.ok) {
    try {
      resultRef = collectStepArtifacts({ userDataDir, jobId, stepId: step.id, attempt: input.attempt, cwd })
    } catch (e) {
      result.ok = false
      result.error = `产物收集失败：${(e as Error).message}`
    }
  }

  const finished = finishAgentDispatch(jobId, dispatch.id, {
    state: result.ok ? 'succeeded' : result.cancelled ? 'cancelled' : 'failed',
    output: result.output,
    error: result.error,
    resultRef
  })
  if (!finished.applied) {
    if (finished.persistenceFailed) {
      return {
        ok: false,
        output: '',
        error: finished.error ?? 'Agent 终态写入失败',
        cancelled: false,
        dispatchId: dispatch.id,
        runId: result.runId,
        persistenceFailed: true
      }
    }
    return {
      ok: false,
      output: '',
      error: '重复或过期的 Agent 结果未被采用',
      cancelled: result.cancelled,
      dispatchId: dispatch.id,
      runId: result.runId,
      ignored: true
    }
  }
  return {
    ok: result.ok,
    output: result.output,
    error: result.error,
    cancelled: result.cancelled,
    dispatchId: dispatch.id,
    runId: result.runId,
    resultRef
  }
}

export function stepWorkspaceDisplay(userDataDir: string, jobId: string, stepId: string): string {
  return path.join(userDataDir, 'job-workspaces', jobId, stepId)
}
