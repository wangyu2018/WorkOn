/**
 * 事务/作业的本地持久化
 *
 * 口径：
 * - jobs.json 保存 Commitment 与 Job 的当前快照（原子写，防半截文件）
 * - job-events.jsonl 追加事件（审计 + 恢复依据），不保存模型原文以外的隐私内容
 * - 单用户单写者，事件序号在 jobs.json 里递增
 */
import { app } from 'electron'
import fs from 'fs'
import path from 'path'
import { genId } from '@shared/types'
import type {
  AgentDispatchRecord,
  CommitmentRecord,
  DispatchState,
  JobEvent,
  JobPlan,
  JobPolicy,
  JobRecord,
  JobTarget,
  JobTrigger,
  StepResultRef,
  StepState
} from '@shared/job'
import { DEFAULT_JOB_POLICY } from '@shared/job'
import { assertValidJobPlan, isValidStepId } from '@shared/jobPlan'

interface StoreShape {
  commitments: CommitmentRecord[]
  jobs: JobRecord[]
  eventSeq: number
}

const MAX_JOBS = 200
const MAX_EVENTS_BYTES = 4 * 1024 * 1024

let store: StoreShape = { commitments: [], jobs: [], eventSeq: 0 }
let dataDir = ''
let jsonFile = ''
let eventsFile = ''
let flushTimer: NodeJS.Timeout | null = null
let testFlushFailures = 0
let testShouldFailFlush: ((payload: string) => boolean) | null = null

/** 仅供主进程确定性故障测试；没有 IPC / 渲染层入口。 */
export function setJobStoreTestHooks(hooks: {
  flushFailures?: number
  shouldFailFlush?: (payload: string) => boolean
} | null): void {
  testFlushFailures = Math.max(0, hooks?.flushFailures ?? 0)
  testShouldFailFlush = hooks?.shouldFailFlush ?? null
}

function own(object: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(object, key)
}

/** 完整恢复顶层字段；不能只用 Object.assign，否则失败 patch 新增的键会残留。 */
function restoreOwn<T extends object>(target: T, snapshot: T): void {
  for (const key of Object.keys(target)) delete (target as Record<string, unknown>)[key]
  Object.assign(target, snapshot)
}

function stepStateMap(job: JobRecord): JobRecord['stepStates'] {
  if (!job.stepStates || typeof job.stepStates !== 'object' || Array.isArray(job.stepStates)) {
    job.stepStates = Object.create(null) as JobRecord['stepStates']
  } else if (Object.getPrototypeOf(job.stepStates) !== null) {
    const safe = Object.create(null) as JobRecord['stepStates']
    for (const [id, state] of Object.entries(job.stepStates)) {
      if (isValidStepId(id) && state && typeof state === 'object') safe[id] = state
    }
    job.stepStates = safe
  }
  return job.stepStates
}

function stepState(job: JobRecord, stepId: string): StepState | undefined {
  if (!isValidStepId(stepId)) return undefined
  return own(stepStateMap(job), stepId) ? job.stepStates[stepId] : undefined
}

function ensureDir(): void {
  if (!dataDir) {
    dataDir = app.getPath('userData')
    jsonFile = path.join(dataDir, 'jobs.json')
    eventsFile = path.join(dataDir, 'job-events.jsonl')
  }
}

function readStore(): StoreShape {
  ensureDir()
  try {
    const raw = fs.readFileSync(jsonFile, 'utf8')
    const parsed = JSON.parse(raw) as Partial<StoreShape>
    const commitments = Array.isArray(parsed.commitments) ? parsed.commitments : []
    const jobs = Array.isArray(parsed.jobs) ? parsed.jobs : []
    return {
      commitments: commitments.filter((c) => c && typeof c.id === 'string'),
      jobs: jobs.filter((j) => j && typeof j.id === 'string').slice(0, MAX_JOBS),
      eventSeq: Number.isFinite(parsed.eventSeq) ? Number(parsed.eventSeq) : 0
    }
  } catch {
    return { commitments: [], jobs: [], eventSeq: 0 }
  }
}

export function initJobStore(): void {
  ensureDir()
  store = readStore()
  const now = Date.now()
  for (const job of store.jobs) {
    job.dispatches = Array.isArray(job.dispatches) ? job.dispatches : []
    const states = stepStateMap(job)
    for (const step of Object.values(states)) {
      if (step && !Number.isFinite(step.attempt)) step.attempt = step.status === 'pending' ? 0 : 1
    }
    if (job.state === 'succeeded' || job.state === 'failed' || job.state === 'canceled') continue
    if (job.target.kind === 'local' && hasUnknownAgentDispatch(job)) {
      job.state = 'needs_human'
      job.leaseOwner = undefined
      job.leaseExpiresAt = undefined
      job.wakeAt = undefined
      job.updatedAt = now
      const unknown = unknownAgentDispatches(job)
      job.lastError = `应用重启时有 ${unknown.length} 个 Agent 调用结果未知；请逐个“放弃并重跑”或取消作业`
      for (const dispatch of unknown) {
        const step = stepState(job, dispatch.stepId)
        if (step && step.dispatchId === dispatch.id) {
          step.status = 'needs_human'
          step.needsHumanReason = 'unknown-agent-result'
          step.error = '该 Agent 调用已发出，但应用重启后无法证明结果'
        }
      }
      continue
    }
    // 上次进程退出时仍标记 running/leased 的作业：交回队列，由调度器重新派发。
    // 没有 Dispatch 的旧本地 Agent 步骤尚未真正发出，仍可安全重跑。
    if (job.state === 'running' || job.state === 'leased') {
      job.state = 'queued'
      job.leaseOwner = undefined
      job.leaseExpiresAt = undefined
      job.updatedAt = now
      job.lastError = job.lastError || '进程重启，已重新排队'
    }
  }
  flushJobStore()
}

export function flushJobStore(): boolean {
  ensureDir()
  if (flushTimer) {
    clearTimeout(flushTimer)
    flushTimer = null
  }
  const payload = JSON.stringify(store, null, 2)
  const tmp = `${jsonFile}.tmp`
  try {
    if (testFlushFailures > 0) {
      testFlushFailures--
      throw new Error('注入的 jobs.json 写入失败')
    }
    if (testShouldFailFlush?.(payload)) throw new Error('注入的 jobs.json 条件写入失败')
    fs.writeFileSync(tmp, payload, 'utf8')
    fs.renameSync(tmp, jsonFile)
    return true
  } catch (e) {
    console.warn('[jobs] 状态写入失败', (e as Error).message)
    return false
  }
}

function scheduleFlush(): void {
  if (flushTimer) return
  flushTimer = setTimeout(() => {
    flushTimer = null
    flushJobStore()
  }, 250)
}

function trimJobs(): void {
  if (store.jobs.length <= MAX_JOBS) return
  const keep = new Set(
    [...store.jobs]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_JOBS)
      .map((j) => j.id)
  )
  store.jobs = store.jobs.filter((j) => keep.has(j.id))
}

export function listCommitments(): CommitmentRecord[] {
  return [...store.commitments].sort((a, b) => b.updatedAt - a.updatedAt)
}

export function getCommitment(id: string): CommitmentRecord | null {
  return store.commitments.find((c) => c.id === id) ?? null
}

export function saveCommitment(input: {
  id?: string
  title: string
  intent: string
  plan: JobPlan
  trigger: JobTrigger
  policy?: JobPolicy
  target?: JobTarget
  status?: CommitmentRecord['status']
}): CommitmentRecord {
  assertValidJobPlan(input.plan)
  const now = Date.now()
  const existing = input.id ? store.commitments.find((c) => c.id === input.id) : null
  if (existing) {
    existing.title = String(input.title || existing.title)
    existing.intent = String(input.intent || existing.intent)
    existing.plan = input.plan
    existing.trigger = input.trigger
    existing.policy = input.policy ?? existing.policy
    existing.target = input.target ?? existing.target
    existing.status = input.status ?? existing.status
    existing.updatedAt = now
    scheduleFlush()
    return existing
  }
  const rec: CommitmentRecord = {
    id: genId('cmt'),
    title: String(input.title || '未命名事务').slice(0, 80),
    intent: String(input.intent || ''),
    plan: input.plan,
    trigger: input.trigger,
    policy: input.policy ?? DEFAULT_JOB_POLICY,
    status: input.status ?? 'active',
    target: input.target ?? { kind: 'local' },
    createdAt: now,
    updatedAt: now,
    nextRunAt: now
  }
  store.commitments.unshift(rec)
  scheduleFlush()
  return rec
}

export function patchCommitment(
  id: string,
  patch: Partial<Pick<CommitmentRecord, 'status' | 'target' | 'trigger' | 'policy' | 'memory' | 'nextRunAt' | 'lastRunAt' | 'lastJobId'>>
): CommitmentRecord | null {
  const rec = store.commitments.find((c) => c.id === id)
  if (!rec) return null
  Object.assign(rec, patch, { updatedAt: Date.now() })
  scheduleFlush()
  return rec
}

export function removeCommitment(id: string): boolean {
  const before = store.commitments.length
  store.commitments = store.commitments.filter((c) => c.id !== id)
  if (store.commitments.length === before) return false
  scheduleFlush()
  return true
}

export function listJobs(limit = 50): JobRecord[] {
  return [...store.jobs].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, Math.max(1, limit))
}

export function getJob(id: string): JobRecord | null {
  return store.jobs.find((j) => j.id === id) ?? null
}

export function createJob(commitment: CommitmentRecord, plan?: JobPlan): JobRecord {
  const now = Date.now()
  const jobPlan = assertValidJobPlan(plan ?? commitment.plan)
  const steps = jobPlan.steps
  const stepStates = Object.create(null) as JobRecord['stepStates']
  for (const step of steps) {
    stepStates[step.id] = { status: 'pending', attempt: 0 }
  }
  const job: JobRecord = {
    id: genId('job'),
    commitmentId: commitment.id,
    title: commitment.title,
    goal: commitment.intent,
    state: 'queued',
    target: commitment.target,
    plan: jobPlan,
    policy: commitment.policy,
    attempts: 0,
    createdAt: now,
    updatedAt: now,
    stepStates,
    dispatches: []
  }
  store.jobs.unshift(job)
  trimJobs()
  patchCommitment(commitment.id, { lastJobId: job.id })
  flushJobStore()
  return job
}

export function updateJob(id: string, patch: Partial<JobRecord>): JobRecord | null {
  const job = store.jobs.find((j) => j.id === id)
  if (!job) return null
  Object.assign(job, patch, { updatedAt: Date.now() })
  scheduleFlush()
  return job
}

export function updateStepState(
  jobId: string,
  stepId: string,
  patch: Partial<StepState>
): StepState | null {
  const job = store.jobs.find((j) => j.id === jobId)
  if (!job || !isValidStepId(stepId)) return null
  const states = stepStateMap(job)
  const prev = stepState(job, stepId) ?? { status: 'pending' as const, attempt: 0 }
  states[stepId] = { ...prev, ...patch }
  job.updatedAt = Date.now()
  scheduleFlush()
  return states[stepId]
}

/* ---------------- Agent Dispatch：身份、幂等与条件状态转换 ---------------- */

const ACTIVE_DISPATCH_STATES: DispatchState[] = ['dispatching', 'running']
const TERMINAL_DISPATCH_STATES: DispatchState[] = ['succeeded', 'failed', 'cancelled', 'abandoned']

export function listDispatches(jobId: string): AgentDispatchRecord[] {
  return getJob(jobId)?.dispatches ?? []
}

export function getDispatch(jobId: string, dispatchId: string): AgentDispatchRecord | null {
  return getJob(jobId)?.dispatches?.find((d) => d.id === dispatchId) ?? null
}

export function getDispatchByIdempotencyKey(key: string): AgentDispatchRecord | null {
  for (const job of store.jobs) {
    const found = job.dispatches?.find((d) => d.idempotencyKey === key)
    if (found) return found
  }
  return null
}

export function currentDispatch(job: JobRecord, stepId: string): AgentDispatchRecord | null {
  const state = stepState(job, stepId)
  if (!state?.dispatchId) return null
  return job.dispatches?.find((d) => d.id === state.dispatchId) ?? null
}

export function unknownAgentDispatches(job: JobRecord): AgentDispatchRecord[] {
  return (job.dispatches ?? []).filter(
    (d) => ACTIVE_DISPATCH_STATES.includes(d.state) && d.outcome !== 'unknown'
  )
}

export function hasUnknownAgentDispatch(job: JobRecord): boolean {
  return job.target.kind === 'local' && unknownAgentDispatches(job).length > 0
}

export function createAgentDispatch(input: {
  jobId: string
  stepId: string
  jobAttempt: number
  attempt: number
  agentId: string
  cwd: string
}): { dispatch?: AgentDispatchRecord; created: boolean; error?: string } {
  const job = getJob(input.jobId)
  if (!job) return { created: false, error: '作业不存在' }
  if (!job.plan.steps.some((s) => s.id === input.stepId && s.kind === 'agent')) {
    return { created: false, error: 'Agent 步骤不存在' }
  }
  job.dispatches = Array.isArray(job.dispatches) ? job.dispatches : []
  const idempotencyKey = `${input.jobId}:${input.stepId}:${input.jobAttempt}:${input.attempt}`
  const existing = getDispatchByIdempotencyKey(idempotencyKey)
  if (existing) return { dispatch: existing, created: false }

  const now = Date.now()
  const dispatch: AgentDispatchRecord = {
    id: genId('dsp'),
    jobId: input.jobId,
    stepId: input.stepId,
    jobAttempt: input.jobAttempt,
    attempt: input.attempt,
    idempotencyKey,
    agentId: input.agentId,
    cwd: input.cwd,
    state: 'dispatching',
    startedAt: now,
    updatedAt: now
  }
  job.dispatches.push(dispatch)
  const states = stepStateMap(job)
  const hadStep = own(states, input.stepId)
  const previousStep = stepState(job, input.stepId)
  const step = previousStep ?? { status: 'pending' as const, attempt: input.attempt }
  states[input.stepId] = {
    ...step,
    status: 'running',
    attempt: input.attempt,
    dispatchId: dispatch.id,
    startedAt: step.startedAt ?? now,
    endedAt: undefined,
    error: undefined,
    needsHumanReason: undefined,
    wakeAt: undefined
  }
  job.updatedAt = now
  // 必须在适配器启动前同步落盘；失败时不能对外声称已经记录了可恢复身份。
  if (!flushJobStore()) {
    job.dispatches = job.dispatches.filter((d) => d.id !== dispatch.id)
    if (hadStep && previousStep) states[input.stepId] = previousStep
    else delete states[input.stepId]
    return { created: false, error: 'Dispatch 状态落盘失败，已阻止外部调用' }
  }
  return { dispatch, created: true }
}

export function markDispatchRunning(jobId: string, dispatchId: string, runId: string): boolean {
  const job = getJob(jobId)
  const dispatch = getDispatch(jobId, dispatchId)
  if (!job || !dispatch || dispatch.state !== 'dispatching') return false
  dispatch.state = 'running'
  dispatch.runId = runId
  dispatch.updatedAt = Date.now()
  const step = stepState(job, dispatch.stepId)
  if (step?.dispatchId === dispatch.id) {
    step.status = 'running'
    step.attempt = dispatch.attempt
  }
  scheduleFlush()
  return true
}

/**
 * 条件终态转换。只有当前 attempt、当前 dispatch 且仍活动时才生效。
 * 返回 applied=false 表示重复 / 过期事件，调用方只能审计，不能覆盖结果。
 */
export function finishAgentDispatch(
  jobId: string,
  dispatchId: string,
  input: {
    state: Extract<DispatchState, 'succeeded' | 'failed' | 'cancelled'>
    output?: string
    error?: string
    resultRef?: StepResultRef
  }
): {
  applied: boolean
  ignored: boolean
  persistenceFailed?: boolean
  error?: string
  dispatch?: AgentDispatchRecord
  step?: StepState
} {
  const job = getJob(jobId)
  const dispatch = getDispatch(jobId, dispatchId)
  if (!job || !dispatch) return { applied: false, ignored: false }
  if (TERMINAL_DISPATCH_STATES.includes(dispatch.state)) {
    dispatch.ignoredEvents = (dispatch.ignoredEvents ?? 0) + 1
    scheduleFlush()
    return { applied: false, ignored: true, dispatch }
  }
  const step = stepState(job, dispatch.stepId)
  if (!step || step.dispatchId !== dispatch.id || step.attempt !== dispatch.attempt) {
    dispatch.ignoredEvents = (dispatch.ignoredEvents ?? 0) + 1
    scheduleFlush()
    return { applied: false, ignored: true, dispatch }
  }
  if (step.status === 'needs_human' && step.needsHumanReason === 'unknown-agent-result') {
    dispatch.ignoredEvents = (dispatch.ignoredEvents ?? 0) + 1
    scheduleFlush()
    return { applied: false, ignored: true, dispatch }
  }
  if (job.state === 'canceled' || ['succeeded', 'failed'].includes(job.state)) {
    dispatch.ignoredEvents = (dispatch.ignoredEvents ?? 0) + 1
    scheduleFlush()
    return { applied: false, ignored: true, dispatch }
  }

  const now = Date.now()
  const previousDispatch = { ...dispatch }
  const previousStep = { ...step }
  const previousJobUpdatedAt = job.updatedAt
  dispatch.state = input.state
  dispatch.outcome = input.state
  dispatch.endedAt = now
  dispatch.updatedAt = now
  dispatch.output = input.output?.slice(0, 20_000)
  dispatch.error = input.error
  dispatch.resultRef = input.resultRef

  const stepStatus: StepState['status'] =
    input.state === 'succeeded' ? 'succeeded' : 'failed'
  const nextStep: StepState = {
    ...step,
    status: stepStatus,
    attempt: dispatch.attempt,
    output: input.state === 'succeeded' ? input.output?.slice(0, 4000) : step.output,
    error: input.error,
    resultRef: input.resultRef,
    endedAt: now,
    wakeAt: undefined,
    needsHumanReason: undefined
  }
  job.stepStates[dispatch.stepId] = nextStep
  job.updatedAt = now
  if (!flushJobStore()) {
    restoreOwn(dispatch, previousDispatch)
    job.stepStates[dispatch.stepId] = previousStep
    job.updatedAt = previousJobUpdatedAt
    return {
      applied: false,
      ignored: false,
      persistenceFailed: true,
      error: 'Agent 终态写入失败；未采用本次结果，请检查磁盘后人工处理',
      dispatch,
      step: previousStep
    }
  }
  return { applied: true, ignored: false, dispatch, step: nextStep }
}

/** 关键 Job 顶层状态立即原子落盘；失败时撤销本次内存发布，避免调用方谎报终态。 */
export function commitJobUpdate(
  jobId: string,
  patch: Partial<JobRecord>
): { ok: boolean; job?: JobRecord; error?: string } {
  const job = getJob(jobId)
  if (!job) return { ok: false, error: '作业不存在' }
  const before = { ...job }
  Object.assign(job, patch, { updatedAt: Date.now() })
  if (flushJobStore()) return { ok: true, job }
  restoreOwn(job, before)
  return { ok: false, error: '作业状态落盘失败；已停止后续调度，请检查磁盘后重试' }
}

/**
 * 持久化失败后的安全内存投影：不再继续 DAG，也不发布成功终态。
 * Agent 终态提交失败时保留 current dispatch，并要求人工放弃后重跑；
 * 其他失败（例如最终 Job 快照）没有活动 Dispatch，可由用户确认后重试提交。
 */
export function haltJobAfterPersistenceFailure(jobId: string, message: string, stepId?: string): boolean {
  const job = getJob(jobId)
  if (!job) return false
  job.state = 'needs_human'
  job.wakeAt = undefined
  job.endedAt = undefined
  job.lastError = message
  job.updatedAt = Date.now()
  if (stepId) {
    const step = stepState(job, stepId)
    const dispatch = step?.dispatchId ? getDispatch(jobId, step.dispatchId) : null
    if (step && dispatch && ACTIVE_DISPATCH_STATES.includes(dispatch.state)) {
      step.status = 'needs_human'
      step.needsHumanReason = 'unknown-agent-result'
      step.error = message
      step.endedAt = undefined
      job.lastError = `${message}；Agent 结果未能安全提交，请人工核查后放弃并重跑`
    }
  }
  // 这里不回滚安全暂停状态：即使磁盘仍不可写，当前进程也绝不能继续汇总或报成功。
  return flushJobStore()
}

/** 用户取消活动 Job；Job、Dispatch 与步骤在同一次原子快照中转换。 */
export function cancelJobWithDispatches(
  jobId: string,
  reason = '用户取消作业'
): { ok: boolean; changed: boolean; terminal?: boolean; error?: string } {
  const job = getJob(jobId)
  if (!job) return { ok: false, changed: false, error: '作业不存在' }
  if (['succeeded', 'failed', 'canceled'].includes(job.state)) {
    return { ok: false, changed: false, terminal: true, error: '作业已结束，不能取消' }
  }

  const previousJob = { ...job }
  const dispatches: Array<{ record: AgentDispatchRecord; previous: AgentDispatchRecord }> = []
  const steps: Array<{ record: StepState; previous: StepState }> = []
  const now = Date.now()
  for (const dispatch of job.dispatches ?? []) {
    if (!ACTIVE_DISPATCH_STATES.includes(dispatch.state)) continue
    dispatches.push({ record: dispatch, previous: { ...dispatch } })
    dispatch.state = 'cancelled'
    dispatch.outcome = 'cancelled'
    dispatch.error = reason
    dispatch.endedAt = now
    dispatch.updatedAt = now
  }
  const states = stepStateMap(job)
  for (const stepId of Object.keys(states)) {
    const step = states[stepId]
    if (!step || !['running', 'waiting', 'needs_human'].includes(step.status)) continue
    steps.push({ record: step, previous: { ...step } })
    step.status = 'failed'
    step.error = reason
    step.endedAt = now
    step.wakeAt = undefined
    step.needsHumanReason = undefined
  }
  job.state = 'canceled'
  job.endedAt = now
  job.wakeAt = undefined
  job.lastError = reason
  job.updatedAt = now
  if (flushJobStore()) return { ok: true, changed: true }

  restoreOwn(job, previousJob)
  for (const { record, previous } of dispatches) restoreOwn(record, previous)
  for (const { record, previous } of steps) restoreOwn(record, previous)
  return { ok: false, changed: false, error: '取消状态落盘失败；未发布 canceled 终态' }
}

/** 把所有活动 Dispatch 标为 abandoned；仅用于用户明确放弃未知结果。 */
export function abandonUnknownDispatches(jobId: string, reason: string): AgentDispatchRecord[] {
  const job = getJob(jobId)
  if (!job) return []
  const now = Date.now()
  const abandoned: AgentDispatchRecord[] = []
  for (const dispatch of unknownAgentDispatches(job)) {
    dispatch.state = 'abandoned'
    dispatch.outcome = 'unknown'
    dispatch.error = reason
    dispatch.endedAt = now
    dispatch.updatedAt = now
    abandoned.push(dispatch)
  }
  flushJobStore()
  return abandoned
}

/** 人工放弃未知结果后，只重置指定步骤；下一次执行会使用 attempt+1。 */
export function prepareStepRetry(
  jobId: string,
  stepId: string
): { attempt: number; remainingUnknown: number; readyToRun: boolean; error?: string } {
  const blocked = (error: string): { attempt: number; remainingUnknown: number; readyToRun: boolean; error: string } =>
    ({ attempt: 0, remainingUnknown: 0, readyToRun: false, error })
  const job = getJob(jobId)
  if (!job) return blocked('作业不存在')
  if (['succeeded', 'failed', 'canceled'].includes(job.state)) return blocked('作业已结束，不能重跑')
  if (!isValidStepId(stepId)) return blocked('步骤 ID 无效')
  const step = stepState(job, stepId)
  if (!step) return blocked('步骤不存在')
  const canAbandonUnknown = step.status === 'needs_human' && step.needsHumanReason === 'unknown-agent-result'
  // failed 仅用于同一 Store 原语的自动重试/测试恢复；running/pending 不允许被人工重置，避免与在途调用竞争。
  if (!canAbandonUnknown && step.status !== 'failed') {
    return blocked('当前步骤状态不允许放弃并重跑')
  }
  const descendants = new Set<string>()
  let grew = true
  while (grew) {
    grew = false
    for (const candidate of job.plan.steps) {
      if (candidate.id === stepId || descendants.has(candidate.id)) continue
      if ((candidate.dependsOn ?? []).some((dep) => dep === stepId || descendants.has(dep))) {
        descendants.add(candidate.id)
        grew = true
      }
    }
  }
  for (const descendantId of descendants) {
    const state = stepState(job, descendantId)
    if (state?.status === 'running' || state?.status === 'needs_human') {
      return blocked('下游步骤仍在执行或等待人工处理，暂不能重跑当前步骤')
    }
  }
  for (const dispatch of unknownAgentDispatches(job).filter((d) => d.stepId === stepId)) {
    dispatch.state = 'abandoned'
    dispatch.outcome = 'unknown'
    dispatch.error = '用户放弃未知结果并重新执行'
    dispatch.endedAt = Date.now()
    dispatch.updatedAt = Date.now()
  }
  const previousAttempt = Math.max(step.attempt ?? 0, ...(job.dispatches ?? []).filter((d) => d.stepId === stepId).map((d) => d.attempt))
  // 上游结果变化后，传递依赖它的旧成功/跳过/等待结果都不能继续复用；无关成功步骤保留。
  const states = stepStateMap(job)
  for (const descendantId of descendants) {
    const state = stepState(job, descendantId)
    if (!state || state.status === 'pending') continue
    states[descendantId] = {
      status: 'pending',
      attempt: state.attempt ?? 0,
      startedAt: undefined,
      endedAt: undefined,
      output: undefined,
      error: undefined,
      wakeAt: undefined,
      dispatchId: undefined,
      resultRef: undefined,
      needsHumanReason: undefined
    }
  }
  // 步骤保留已使用的最大序号；执行器启动时统一 +1，避免双递增。
  const attempt = previousAttempt + 1
  states[stepId] = {
    status: 'pending',
    attempt: previousAttempt,
    startedAt: undefined,
    endedAt: undefined,
    output: undefined,
    error: undefined,
    wakeAt: undefined,
    dispatchId: undefined,
    resultRef: undefined,
    needsHumanReason: undefined
  }

  // 多个 Worker 同时未知时允许逐个放弃；但只要还有任何人工闸门，就不能启动整批调度。
  const remainingUnknown = unknownAgentDispatches(job).length
  const otherHumanSteps = Object.entries(job.stepStates).filter(([id, state]) =>
    id !== stepId && state.status === 'needs_human'
  )
  const readyToRun = remainingUnknown === 0 && otherHumanSteps.length === 0
  job.wakeAt = undefined
  job.endedAt = undefined
  job.updatedAt = Date.now()
  if (readyToRun) {
    job.state = 'queued'
    job.lastError = undefined
    // 人工排查未知结果的时间不计入下一轮执行时限；否则处理稍慢就会在重跑前立即超时。
    job.startedAt = Date.now()
  } else {
    job.state = 'needs_human'
    job.lastError = remainingUnknown > 0
      ? `还有 ${remainingUnknown} 个 Agent 调用结果未知，请逐个“放弃并重跑”或取消作业`
      : '还有其他步骤等待人工确认，请处理后再继续'
  }
  flushJobStore()
  return { attempt, remainingUnknown, readyToRun }
}

/** 追加事件；返回带全局序号的记录 */
export function appendJobEvent(
  jobId: string,
  type: JobEvent['type'],
  data?: Record<string, unknown>
): JobEvent {
  ensureDir()
  const event: JobEvent = {
    seq: ++store.eventSeq,
    jobId,
    ts: Date.now(),
    type,
    data
  }
  try {
    fs.appendFileSync(eventsFile, `${JSON.stringify(event)}\n`, 'utf8')
  } catch (e) {
    console.warn('[jobs] 事件写入失败', (e as Error).message)
  }
  scheduleFlush()
  return event
}

/** 读取某作业最近事件（从文件尾部倒序读取，避免整文件载入内存） */
export function listJobEvents(jobId: string, limit = 50): JobEvent[] {
  ensureDir()
  try {
    const stat = fs.statSync(eventsFile)
    if (stat.size > MAX_EVENTS_BYTES) return []
    const raw = fs.readFileSync(eventsFile, 'utf8')
    const out: JobEvent[] = []
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue
      try {
        const ev = JSON.parse(line) as JobEvent
        if (ev.jobId === jobId) out.push(ev)
      } catch {
        /* 跳过坏行 */
      }
    }
    return out.slice(-Math.max(1, limit))
  } catch {
    return []
  }
}

/** 云端作业服务器断线重连后，按本地记录补一次状态 */
export function markJobsForResync(): JobRecord[] {
  return store.jobs.filter((j) => j.target.kind === 'node' && (j.state === 'leased' || j.state === 'running'))
}
