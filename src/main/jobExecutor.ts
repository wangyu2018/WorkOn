/**
 * 本地作业执行器（低资源档）
 *
 * - DAG ready 调度：无依赖 Agent 可并行，单 Job 最多 2 个 Agent
 * - shell / http / model / wait / notify 保持单并发，降低资源突增
 * - Agent 每次 attempt 先持久化 Dispatch；重启未知结果由人工恢复
 * - shell 默认限制在 userData/job-workspaces/<jobId>，超时与输出都有上限
 */
import { app } from 'electron'
import fs from 'fs'
import path from 'path'
import { spawn, type ChildProcess } from 'child_process'
import type { JobRecord, JobStep } from '@shared/job'
import { nextRunAfter } from '@shared/job'
import { validateJobPlan } from '@shared/jobPlan'
import {
  getJob,
  updateJob,
  updateStepState,
  appendJobEvent,
  patchCommitment,
  getCommitment,
  finishAgentDispatch,
  commitJobUpdate,
  haltJobAfterPersistenceFailure,
  cancelJobWithDispatches
} from './jobStore'
import { runWorkflowNode } from './workflow'
import { pushNotify } from './notify'
import { sendTo } from './windows'
import {
  cancelAllAgentRunsForJob,
  runJobAgentStep,
  type JobAgentDispatcher
} from './jobAgentRunner'

const MAX_OUTPUT = 20_000
const MAX_AGENT_CONCURRENCY = 2
const running = new Set<string>()
const shells = new Map<string, ChildProcess>()
let testAgentDispatcher: JobAgentDispatcher | null = null
let testAgentIdResolver: (() => string | null) | null = null
let testUserDataDir: string | null = null

/** 仅供主进程确定性测试装配；不通过 IPC 暴露。 */
export function setJobExecutorTestHooks(hooks: {
  agentDispatcher?: JobAgentDispatcher | null
  defaultAgentIdResolver?: (() => string | null) | null
  userDataDir?: string | null
}): void {
  testAgentDispatcher = hooks.agentDispatcher === undefined ? null : hooks.agentDispatcher
  testAgentIdResolver = hooks.defaultAgentIdResolver === undefined ? null : hooks.defaultAgentIdResolver
  testUserDataDir = hooks.userDataDir === undefined ? null : hooks.userDataDir
}

function userDataDir(): string {
  return testUserDataDir ?? app.getPath('userData')
}

function emit(jobId: string, type: 'state' | 'step' | 'log' | 'notify' | 'done' | 'error', data?: Record<string, unknown>): void {
  appendJobEvent(jobId, type, data)
  sendTo('main', 'job:changed', { jobId })
}

function workspace(jobId: string): string {
  const dir = path.join(userDataDir(), 'job-workspaces', jobId)
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

function cap(text: string): string {
  return text.length > MAX_OUTPUT ? `${text.slice(0, MAX_OUTPUT)}\n…（已截断）` : text
}

function depsNotSucceeded(
  job: JobRecord,
  step: JobStep,
  shellApproved = false
): { failed: boolean; reason: string } | null {
  for (const dep of step.dependsOn ?? []) {
    const st = job.stepStates[dep]
    if (st?.status === 'failed') return { failed: true, reason: `依赖步骤失败：${dep}${st.error ? `（${st.error.slice(0, 300)}）` : ''}` }
    if (st?.status === 'skipped') return { failed: true, reason: `依赖步骤跳过：${dep}` }
    if (st?.status === 'needs_human') {
      // confirmed 只表示本轮允许该 shell 执行；它还没有运行，不能提前把下游判死。
      const approvedShell = shellApproved && st.needsHumanReason === 'shell-approval'
      if (!approvedShell) return { failed: true, reason: `依赖步骤待人工处理：${dep}` }
      return { failed: false, reason: `等待已批准的依赖步骤执行：${dep}` }
    }
    if (st?.status !== 'succeeded') return { failed: false, reason: `等待依赖步骤：${dep}` }
  }
  return null
}

async function runShell(job: JobRecord, step: Extract<JobStep, { kind: 'shell' }>, cwd: string): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const child = spawn('/bin/bash', ['-lc', step.command], {
      cwd,
      env: {
        PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
        HOME: cwd,
        LANG: process.env.LANG ?? 'en_US.UTF-8'
      }
    })
    shells.set(job.id, child)
    let out = ''
    let err = ''
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try { child.kill('SIGKILL') } catch { /* ignore */ }
      reject(new Error(`命令超时（${step.timeoutMs ?? job.policy.timeoutMs}ms）`))
    }, Math.max(1000, step.timeoutMs ?? job.policy.timeoutMs))
    child.stdout?.on('data', (buf: Buffer) => { out = cap(out + buf.toString('utf8')) })
    child.stderr?.on('data', (buf: Buffer) => { err = cap(err + buf.toString('utf8')) })
    child.on('error', (e) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      shells.delete(job.id)
      reject(e)
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      shells.delete(job.id)
      if (code === 0) resolve(out.trim() || '（命令无输出）')
      else reject(new Error(`命令退出码 ${code}${err ? `：${err.slice(0, 800)}` : ''}`))
    })
  })
}

async function runHttp(step: Extract<JobStep, { kind: 'http' }>): Promise<string> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 60_000)
  try {
    const res = await fetch(step.url, {
      method: step.method ?? 'GET',
      headers: step.headers,
      body: step.body,
      signal: controller.signal
    })
    const text = cap(await res.text())
    if (!res.ok) throw new Error(`HTTP ${res.status}：${text.slice(0, 500)}`)
    return text
  } finally {
    clearTimeout(timer)
  }
}

async function runModel(step: Extract<JobStep, { kind: 'model' }>): Promise<string> {
  const r = await runWorkflowNode({
    model: undefined,
    system: step.system,
    prompt: step.prompt,
    timeoutMs: 240_000
  })
  if (!r.ok) throw new Error(r.error || '模型调用失败')
  return r.text
}

class WaitSignal extends Error {
  constructor(public wakeAt: number) {
    super('wait')
  }
}

class CancelSignal extends Error {
  constructor() {
    super('作业已取消')
  }
}

class StepFailure extends Error {
  constructor(public stepId: string, message: string) {
    super(message)
  }
}

class JobPause extends Error {
  constructor(public state: 'waiting' | 'needs_human', public wakeAt?: number) {
    super(state)
  }
}

class PersistenceHalt extends Error {
  constructor(message: string, public stepId?: string) {
    super(message)
  }
}

async function runNonAgentStep(job: JobRecord, step: JobStep, cwd: string): Promise<string> {
  switch (step.kind) {
    case 'shell':
      return await runShell(job, step, cwd)
    case 'http':
      return await runHttp(step)
    case 'model':
      return await runModel(step)
    case 'notify':
      pushNotify('ai', job.title, step.text, [], 60)
      return step.text
    case 'wait': {
      const saved = job.stepStates[step.id]?.wakeAt
      const wakeAt = saved ?? step.until ?? Date.now() + Math.max(1000, step.delayMs ?? 60_000)
      if (wakeAt > Date.now()) throw new WaitSignal(wakeAt)
      return '已到时间'
    }
    case 'agent':
      throw new Error('内部错误：Agent 步骤应走 Dispatch runner')
  }
}

function finishCommitment(job: JobRecord, ok: boolean, result: string): void {
  if (!job.commitmentId) return
  const cmt = getCommitment(job.commitmentId)
  if (!cmt) return
  const now = Date.now()
  patchCommitment(cmt.id, {
    lastRunAt: now,
    nextRunAt: nextRunAfter(cmt.trigger, now),
    memory: ok ? result.slice(0, 2000) : cmt.memory
  })
}

function nextStepAttempt(job: JobRecord, stepId: string): number {
  const state = job.stepStates[stepId]
  const previous = Math.max(0, ...(job.dispatches ?? []).filter((d) => d.stepId === stepId).map((d) => d.attempt))
  return Math.max(state?.attempt ?? 0, previous) + 1
}

function currentJob(jobId: string): JobRecord {
  const fresh = getJob(jobId)
  if (!fresh) throw new Error('作业不存在')
  return fresh
}

function assertActive(jobId: string): void {
  const job = currentJob(jobId)
  if (job.state === 'canceled') throw new CancelSignal()
}

function markSucceeded(jobId: string, step: JobStep, output: string): void {
  const fresh = getJob(jobId)
  const prev = fresh?.stepStates[step.id]
  if (!fresh || fresh.state === 'canceled') return
  updateStepState(jobId, step.id, {
    status: 'succeeded',
    output: output.slice(0, 4000),
    endedAt: Date.now(),
    wakeAt: undefined,
    error: undefined,
    needsHumanReason: undefined
  })
  emit(jobId, 'step', { stepId: step.id, status: 'succeeded', output: output.slice(0, 1000), attempt: prev?.attempt })
}

function markSkipped(jobId: string, step: JobStep, reason: string): void {
  const state = getJob(jobId)?.stepStates[step.id]
  if (state?.status === 'succeeded' || state?.status === 'skipped') return
  updateStepState(jobId, step.id, {
    status: 'skipped',
    error: reason,
    endedAt: Date.now(),
    needsHumanReason: undefined
  })
  emit(jobId, 'step', { stepId: step.id, status: 'skipped', error: reason })
}

interface StepRunOutcome {
  kind: 'succeeded' | 'failed' | 'wait' | 'pause' | 'cancelled' | 'ignored' | 'persistence-halt'
  output?: string
  error?: string
  wakeAt?: number
  stepId: string
}

/** 执行单个步骤。Agent 由 Dispatch store 落终态；其他步骤在这里落终态。 */
async function executeOne(
  jobId: string,
  step: JobStep,
  cwd: string,
  opts: { confirmed?: boolean; jobAttempt: number }
): Promise<StepRunOutcome> {
  let job = currentJob(jobId)
  if (job.state === 'canceled') return { kind: 'cancelled', stepId: step.id }
  const existingState = job.stepStates[step.id]
  if (existingState?.status === 'needs_human') {
    const shellApproved = existingState.needsHumanReason === 'shell-approval' && opts.confirmed === true
    if (!shellApproved) {
      const message = existingState.needsHumanReason === 'unknown-agent-result'
        ? 'Agent 调用结果未知，必须由用户明确放弃并重跑'
        : '步骤等待人工确认'
      updateJob(jobId, { state: 'needs_human', lastError: message, wakeAt: undefined })
      return { kind: 'pause', stepId: step.id, error: existingState.needsHumanReason ?? 'needs-human' }
    }
  }
  const dep = depsNotSucceeded(job, step, opts.confirmed === true)
  if (dep) {
    if (dep.failed) {
      markSkipped(jobId, step, dep.reason)
      return { kind: 'failed', stepId: step.id, error: dep.reason }
    }
    return { kind: 'pause', stepId: step.id, error: dep.reason }
  }

  if (step.kind === 'shell' && job.policy.approval !== 'auto' && !opts.confirmed) {
    updateStepState(jobId, step.id, { status: 'needs_human', needsHumanReason: 'shell-approval' })
    updateJob(jobId, { state: 'needs_human', lastError: `步骤「${step.title}」需要确认执行命令`, wakeAt: undefined })
    emit(jobId, 'state', { state: 'needs_human', stepId: step.id, reason: 'shell-approval' })
    return { kind: 'pause', stepId: step.id, error: 'shell-approval' }
  }

  const startedAt = job.startedAt ?? Date.now()
  if (Date.now() - startedAt > job.policy.timeoutMs) {
    const message = `作业超时（${Math.round(job.policy.timeoutMs / 1000)}s）`
    updateStepState(jobId, step.id, { status: 'failed', error: message, endedAt: Date.now() })
    emit(jobId, 'step', { stepId: step.id, status: 'failed', error: message })
    return { kind: 'failed', stepId: step.id, error: message }
  }

  const attempt = nextStepAttempt(job, step.id)
  updateStepState(jobId, step.id, {
    status: 'running',
    attempt,
    startedAt: Date.now(),
    endedAt: undefined,
    error: undefined,
    // wait 到点复核前必须保留原唤醒时间；否则重启/重复执行会重新计时。
    wakeAt: step.kind === 'wait' ? existingState?.wakeAt : undefined,
    needsHumanReason: undefined
  })
  emit(jobId, 'step', { stepId: step.id, status: 'running', title: step.title, attempt })

  if (step.kind === 'agent') {
    try {
      const result = await runJobAgentStep(jobId, step, {
        jobAttempt: opts.jobAttempt,
        attempt,
        confirmed: true
      }, {
        userDataDir: userDataDir(),
        dispatcher: testAgentDispatcher ?? undefined,
        resolveDefaultAgentId: testAgentIdResolver ?? undefined
      })
      if (getJob(jobId)?.state === 'canceled') return { kind: 'cancelled', stepId: step.id }
      if (result.persistenceFailed) {
        throw new PersistenceHalt(result.error || 'Agent 终态写入失败', step.id)
      }
      if (result.ok) {
        emit(jobId, 'step', {
          stepId: step.id,
          status: 'succeeded',
          output: result.output.slice(0, 1000),
          attempt,
          dispatchId: result.dispatchId,
          runId: result.runId,
          resultRef: result.resultRef
        })
        return { kind: 'succeeded', stepId: step.id, output: result.output }
      }
      if (result.ignored) {
        appendJobEvent(jobId, 'log', {
          level: 'warn',
          stepId: step.id,
          dispatchId: result.dispatchId,
          message: result.error
        })
        // 旧 attempt 的结果不能把用户已重建的当前步骤写成 failed。
        return { kind: 'ignored', stepId: step.id, error: result.error }
      }
      updateStepState(jobId, step.id, { status: 'failed', error: result.error, endedAt: Date.now() })
      emit(jobId, 'step', {
        stepId: step.id,
        status: 'failed',
        error: result.error,
        attempt,
        dispatchId: result.dispatchId
      })
      return {
        kind: result.cancelled ? 'cancelled' : 'failed',
        stepId: step.id,
        error: result.error || 'Agent 执行失败'
      }
    } catch (e) {
      if (e instanceof PersistenceHalt) {
        return { kind: 'persistence-halt', stepId: e.stepId ?? step.id, error: e.message }
      }
      // 不能让单个 executeOne reject 导致 Promise.all 提前返回；必须等同批 Worker 收尾。
      if (getJob(jobId)?.state === 'canceled') return { kind: 'cancelled', stepId: step.id }
      const message = (e as Error).message || 'Agent 启动失败'
      updateStepState(jobId, step.id, { status: 'failed', error: message, endedAt: Date.now() })
      emit(jobId, 'step', { stepId: step.id, status: 'failed', error: message, attempt })
      return { kind: 'failed', stepId: step.id, error: message }
    }
  }

  try {
    const output = await runNonAgentStep(job, step, cwd)
    assertActive(jobId)
    markSucceeded(jobId, step, output)
    return { kind: 'succeeded', stepId: step.id, output }
  } catch (e) {
    if (e instanceof WaitSignal) {
      updateStepState(jobId, step.id, { status: 'waiting', wakeAt: e.wakeAt, error: undefined })
      updateJob(jobId, { state: 'waiting', wakeAt: e.wakeAt, lastError: undefined })
      emit(jobId, 'state', { state: 'waiting', stepId: step.id, wakeAt: e.wakeAt })
      return { kind: 'wait', stepId: step.id, wakeAt: e.wakeAt }
    }
    if (e instanceof CancelSignal) return { kind: 'cancelled', stepId: step.id }
    const message = (e as Error).message || '步骤执行失败'
    updateStepState(jobId, step.id, { status: 'failed', error: message, endedAt: Date.now() })
    emit(jobId, 'step', { stepId: step.id, status: 'failed', error: message })
    return { kind: 'failed', stepId: step.id, error: message }
  }
}

/** 本地执行一个作业；可重复调用（会从已完成步骤继续） */
export async function executeJobLocally(jobId: string, opts?: { confirmed?: boolean }): Promise<void> {
  if (running.has(jobId)) return
  const initial = getJob(jobId)
  if (!initial) return
  if (['succeeded', 'failed', 'canceled'].includes(initial.state)) return
  const hasUnknown = Object.values(initial.stepStates).some((s) => s.needsHumanReason === 'unknown-agent-result')
  if (initial.state === 'needs_human' && !(opts?.confirmed === true && !hasUnknown)) return
  if (initial.target.kind !== 'local') return
  const validation = validateJobPlan(initial.plan)
  if (!validation.ok) {
    updateJob(jobId, { state: 'failed', endedAt: Date.now(), lastError: validation.error })
    emit(jobId, 'error', { error: validation.error, willRetry: false })
    return
  }

  running.add(jobId)
  const startedAt = initial.startedAt ?? Date.now()
  const jobAttempt = initial.attempts + 1
  // 整个 Job 失败后的自动重试：上一轮 failed/skipped 步骤重新进入 ready 图。
  // succeeded 不重跑；waiting 的 wakeAt 保留，避免重启/重试后重新计时。
  for (const step of initial.plan.steps) {
    const state = initial.stepStates[step.id]
    if (state?.status === 'failed' || state?.status === 'skipped') {
      updateStepState(jobId, step.id, {
        status: 'pending',
        error: undefined,
        endedAt: undefined,
        dispatchId: undefined,
        needsHumanReason: undefined
      })
    }
  }
  updateJob(jobId, {
    state: 'running',
    startedAt,
    attempts: jobAttempt,
    wakeAt: undefined,
    lastError: undefined
  })
  emit(jobId, 'state', { state: 'running', jobAttempt })
  let firstFailure: StepFailure | null = null
  let paused: JobPause | null = null
  let cancelled = false
  let persistenceHalt: PersistenceHalt | null = null

  try {
    const cwd = workspace(jobId)
    const steps = initial.plan.steps
    const launched = new Set<string>()

    while (true) {
      let job = currentJob(jobId)
      if (job.state === 'canceled') {
        cancelled = true
        break
      }
      if (paused) break

      // 即使 Job 投影暂时为 running，也不得越过任何未明确处理的人工步骤启动其他工作。
      const humanStep = steps.find((s) => job.stepStates[s.id]?.status === 'needs_human')
      if (humanStep) {
        const reason = job.stepStates[humanStep.id]?.needsHumanReason
        const canConfirmShell = reason === 'shell-approval' && opts?.confirmed === true
        if (!canConfirmShell) {
          const message = reason === 'unknown-agent-result'
            ? '存在结果未知的 Agent 调用，必须逐个由用户明确处理'
            : '存在等待人工确认的步骤'
          updateJob(jobId, { state: 'needs_human', lastError: message, wakeAt: undefined })
          paused = new JobPause('needs_human')
          break
        }
      }

      // 上一批的状态已由 executeOne / Dispatch store 落盘，必须重新读取，
      // 不能使用批次前的 stepStates 快照判断依赖。
      job = currentJob(jobId)
      // 失败依赖立即标记下游 skipped；不启动汇总或其他后续步骤。
      for (const step of steps) {
        if (launched.has(step.id)) continue
        const dep = depsNotSucceeded(job, step, opts?.confirmed === true)
        if (dep?.failed) {
          launched.add(step.id)
          markSkipped(jobId, step, dep.reason)
        }
      }
      job = currentJob(jobId)
      if (firstFailure) break

      const allFinished = steps.every((s) => {
        const status = job.stepStates[s.id]?.status
        return status === 'succeeded' || status === 'skipped'
      })
      if (allFinished) break

      // 每轮启动当前所有 ready Agent（最多 2 个），或一个非 Agent 步骤。
      // 等这一批全部结束后再重新计算依赖，避免 active 计数与竞态复杂化。
      const batch: JobStep[] = []
      let agentCount = 0
      for (const step of steps) {
        if (launched.has(step.id)) continue
        const state = job.stepStates[step.id]
        if (state?.status === 'succeeded' || state?.status === 'skipped') {
          launched.add(step.id)
          continue
        }
        if (depsNotSucceeded(job, step, opts?.confirmed === true)) continue
        if (step.kind === 'agent') {
          if (agentCount >= MAX_AGENT_CONCURRENCY) continue
          agentCount++
          batch.push(step)
        } else if (batch.length === 0) {
          batch.push(step)
          break
        }
      }

      if (batch.length === 0) {
        const blocked = steps.find((s) => {
          const status = job.stepStates[s.id]?.status
          return status !== 'succeeded' && status !== 'skipped'
        })
        if (blocked) {
          const reason = depsNotSucceeded(job, blocked)
          updateJob(jobId, {
            state: 'failed',
            endedAt: Date.now(),
            lastError: `步骤「${blocked.title}」无法继续：${reason?.reason ?? '状态异常'}`
          })
          throw new Error(`步骤「${blocked.id}」依赖状态异常：${reason?.reason ?? '未就绪'}`)
        }
        break
      }

      const outcomes = await Promise.all(batch.map((step) => {
        launched.add(step.id)
        return executeOne(jobId, step, cwd, { confirmed: opts?.confirmed, jobAttempt })
      }))
      for (const outcome of outcomes) {
        if (outcome.kind === 'failed') {
          if (!firstFailure) firstFailure = new StepFailure(outcome.stepId, outcome.error || '步骤失败')
        } else if (outcome.kind === 'cancelled') {
          cancelled = true
        } else if (outcome.kind === 'wait' && !paused) {
          paused = new JobPause('waiting', outcome.wakeAt)
        } else if (outcome.kind === 'pause' && !paused) {
          paused = new JobPause('needs_human')
        } else if (outcome.kind === 'ignored') {
          // 不把过期结果当成当前失败；下一轮只接受 Store 中已经存在的新状态。
        } else if (outcome.kind === 'persistence-halt' && !persistenceHalt) {
          persistenceHalt = new PersistenceHalt(outcome.error || '状态落盘失败', outcome.stepId)
        }
      }
      if (cancelled || paused || persistenceHalt) break
    }

    if (persistenceHalt) {
      haltJobAfterPersistenceFailure(jobId, persistenceHalt.message, persistenceHalt.stepId)
      emit(jobId, 'error', { error: persistenceHalt.message, willRetry: false, persistenceFailed: true })
      return
    }

    const fresh = getJob(jobId)
    if (!fresh || fresh.state === 'canceled' || cancelled) return
    if (paused) {
      if (paused.state === 'waiting') {
        updateJob(jobId, { state: 'waiting', wakeAt: paused.wakeAt })
      }
      return
    }

    if (firstFailure) {
      const failedStep = fresh.stepStates[firstFailure.stepId]
      const msg = firstFailure.message || failedStep?.error || '执行失败'
      throw new Error(`步骤「${firstFailure.stepId}」失败：${msg}`)
    }

    const latest = getJob(jobId)
    if (!latest) return
    const allSucceeded = latest.plan.steps.every((s) => latest.stepStates[s.id]?.status === 'succeeded')
    const lastStep = [...latest.plan.steps].reverse().find((s) => latest.stepStates[s.id]?.status === 'succeeded')
    const result = latest.stepStates[lastStep?.id ?? '']?.output ?? ''
    if (!allSucceeded) {
      throw new Error('仍有步骤未完成，请查看作业详情')
    }
    const done = Date.now()
    const committed = commitJobUpdate(jobId, {
      state: 'succeeded',
      endedAt: done,
      result: result.slice(0, 4000),
      lastError: undefined,
      wakeAt: undefined
    })
    if (!committed.ok) throw new PersistenceHalt(committed.error || 'Job 成功状态落盘失败')
    emit(jobId, 'done', { state: 'succeeded', result: result.slice(0, 1000) })
    finishCommitment(latest, true, result)
  } catch (e) {
    const msg = (e as Error).message || '执行失败'
    const fresh = getJob(jobId)
    if (!fresh) return
    if (fresh.state === 'canceled') return
    if (e instanceof PersistenceHalt) {
      haltJobAfterPersistenceFailure(jobId, msg, e.stepId)
      emit(jobId, 'error', { error: msg, willRetry: false, persistenceFailed: true })
      return
    }
    const attempts = fresh.attempts
    const willRetry = attempts < Math.max(1, fresh.policy.maxAttempts)
    const failedCommit = commitJobUpdate(jobId, {
      state: willRetry ? 'queued' : 'failed',
      endedAt: willRetry ? undefined : Date.now(),
      lastError: msg,
      wakeAt: willRetry ? Date.now() + Math.min(300_000, 15_000 * attempts) : undefined
    })
    if (!failedCommit.ok) {
      haltJobAfterPersistenceFailure(jobId, failedCommit.error || 'Job 失败状态落盘失败')
      emit(jobId, 'error', { error: failedCommit.error, willRetry: false, persistenceFailed: true })
      return
    }
    emit(jobId, 'error', { error: msg, willRetry })
    if (!willRetry) finishCommitment(fresh, false, msg)
  } finally {
    running.delete(jobId)
  }
}

/** 取消：标记状态并尽量终止本地 Agent / shell */
export function cancelJobLocally(jobId: string): boolean {
  const job = getJob(jobId)
  if (!job) return false
  if (['succeeded', 'failed', 'canceled'].includes(job.state)) return false
  const committed = cancelJobWithDispatches(jobId)
  if (!committed.ok) return false
  const child = shells.get(jobId)
  if (child) {
    try { child.kill('SIGTERM') } catch { /* ignore */ }
    setTimeout(() => {
      try { child.kill('SIGKILL') } catch { /* ignore */ }
    }, 2000)
  }
  void cancelAllAgentRunsForJob(jobId)
  emit(jobId, 'state', { state: 'canceled' })
  return true
}

/** 确认待执行的 shell 步骤后继续；未知 Agent 结果必须走 prepareAgentRetry。 */
export async function approveJobLocally(jobId: string): Promise<void> {
  const job = getJob(jobId)
  if (!job || job.state !== 'needs_human') return
  const unknown = Object.values(job.stepStates).some((s) => s.needsHumanReason === 'unknown-agent-result')
  if (unknown) throw new Error('未知 Agent 结果不能直接确认；请选择“放弃并重跑”或取消')
  updateJob(jobId, { state: 'queued', lastError: undefined })
  await executeJobLocally(jobId, { confirmed: true })
}
