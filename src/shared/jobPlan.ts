/**
 * JobPlan 严格校验与拓扑工具（shared，无 Electron / Node 依赖）。
 * 保存、创建 Job 和执行前共用，避免非法 DAG 被静默修正后执行。
 */
import type { JobPlan, JobStep } from './job'

export interface PlanValidationResult {
  ok: boolean
  error?: string
}

const STEP_KINDS = new Set<JobStep['kind']>(['agent', 'model', 'shell', 'http', 'wait', 'notify'])
const MAX_STEPS = 50
const SAFE_STEP_ID = /^[A-Za-z0-9_-]{1,80}$/
// 这些键在普通对象上有特殊语义；即使改用 null prototype，也不允许进入持久化协议。
const RESERVED_STEP_IDS = new Set(['__proto__', 'constructor', 'prototype'])

export function isValidStepId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_STEP_ID.test(value) && !RESERVED_STEP_IDS.has(value)
}

function fail(error: string): PlanValidationResult {
  return { ok: false, error }
}

function nonEmptyString(value: unknown, max: number): boolean {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max
}

export function validateJobPlan(plan: unknown): PlanValidationResult {
  if (!plan || typeof plan !== 'object') return fail('计划格式无效')
  const candidate = plan as Partial<JobPlan>
  if (!Array.isArray(candidate.steps) || candidate.steps.length === 0) return fail('计划至少需要一个步骤')
  if (candidate.steps.length > MAX_STEPS) return fail(`计划最多 ${MAX_STEPS} 个步骤`)

  const ids = new Set<string>()
  for (const raw of candidate.steps) {
    if (!raw || typeof raw !== 'object') return fail('存在无效步骤')
    const step = raw as JobStep
    if (!isValidStepId(step.id)) return fail(`步骤 ID 无效：仅允许 1-80 位字母、数字、_ 或 -，且不能使用保留键`)
    if (ids.has(step.id)) return fail(`步骤 ID 重复：${step.id}`)
    if (!STEP_KINDS.has(step.kind)) return fail(`步骤「${step.id}」类型无效`)
    if (!nonEmptyString(step.title, 160)) return fail(`步骤「${step.id}」标题为空或过长`)
    ids.add(step.id)
  }

  for (const step of candidate.steps as JobStep[]) {
    if (step.dependsOn !== undefined) {
      if (!Array.isArray(step.dependsOn)) return fail(`步骤「${step.id}」依赖格式无效`)
      const deps = new Set<string>()
      for (const dep of step.dependsOn) {
        if (!isValidStepId(dep)) return fail(`步骤「${step.id}」存在无效依赖 ID`)
        if (dep === step.id) return fail(`步骤「${step.id}」不能依赖自身`)
        if (!ids.has(dep)) return fail(`步骤「${step.id}」依赖不存在的步骤：${dep}`)
        if (deps.has(dep)) return fail(`步骤「${step.id}」重复依赖：${dep}`)
        deps.add(dep)
      }
    }

    if (step.kind === 'agent') {
      if (!nonEmptyString(step.goal, 8000)) return fail(`Agent 步骤「${step.id}」目标为空或超过 8000 字`)
      if (step.agentId !== undefined && (typeof step.agentId !== 'string' || step.agentId.length > 100)) {
        return fail(`Agent 步骤「${step.id}」的 agentId 无效`)
      }
      if (step.timeoutMs !== undefined && (!Number.isFinite(step.timeoutMs) || step.timeoutMs < 1000 || step.timeoutMs > 86_400_000)) {
        return fail(`Agent 步骤「${step.id}」超时必须在 1 秒到 24 小时之间`)
      }
    } else if (step.kind === 'model') {
      if (!nonEmptyString(step.prompt, 30_000)) return fail(`模型步骤「${step.id}」提示词为空或过长`)
    } else if (step.kind === 'shell') {
      if (!nonEmptyString(step.command, 20_000)) return fail(`命令步骤「${step.id}」内容为空或过长`)
      if (step.timeoutMs !== undefined && (!Number.isFinite(step.timeoutMs) || step.timeoutMs < 1000 || step.timeoutMs > 86_400_000)) {
        return fail(`命令步骤「${step.id}」超时无效`)
      }
    } else if (step.kind === 'http') {
      if (!nonEmptyString(step.url, 4000) || !/^https?:\/\//i.test(step.url)) {
        return fail(`HTTP 步骤「${step.id}」URL 无效`)
      }
    } else if (step.kind === 'wait') {
      if (step.until !== undefined && !Number.isFinite(step.until)) return fail(`等待步骤「${step.id}」时间无效`)
      if (step.delayMs !== undefined && (!Number.isFinite(step.delayMs) || step.delayMs < 0 || step.delayMs > 365 * 86_400_000)) {
        return fail(`等待步骤「${step.id}」延迟无效`)
      }
    } else if (step.kind === 'notify') {
      if (!nonEmptyString(step.text, 4000)) return fail(`通知步骤「${step.id}」内容为空或过长`)
    }
  }

  // Kahn 拓扑：环不会被排到结果中，因此可以明确拒绝，而不是追加到末尾。
  const indegree = new Map<string, number>()
  const children = new Map<string, string[]>()
  for (const step of candidate.steps as JobStep[]) {
    indegree.set(step.id, step.dependsOn?.length ?? 0)
    for (const dep of step.dependsOn ?? []) {
      const list = children.get(dep) ?? []
      list.push(step.id)
      children.set(dep, list)
    }
  }
  const queue = (candidate.steps as JobStep[]).filter((s) => (indegree.get(s.id) ?? 0) === 0).map((s) => s.id)
  let visited = 0
  while (queue.length) {
    const id = queue.shift() as string
    visited++
    for (const child of children.get(id) ?? []) {
      const next = (indegree.get(child) ?? 0) - 1
      indegree.set(child, next)
      if (next === 0) queue.push(child)
    }
  }
  if (visited !== candidate.steps.length) return fail('计划存在循环依赖')

  if (candidate.template === 'parallel-workers') {
    const byId = new Map((candidate.steps as JobStep[]).map((s) => [s.id, s]))
    const a = byId.get('worker-a')
    const b = byId.get('worker-b')
    const summary = byId.get('synthesize')
    if (!a || a.kind !== 'agent' || !b || b.kind !== 'agent' || !summary || summary.kind !== 'agent') {
      return fail('双 Worker 计划必须包含 worker-a、worker-b 和 synthesize 三个 Agent 步骤')
    }
    if ((a.dependsOn?.length ?? 0) !== 0 || (b.dependsOn?.length ?? 0) !== 0) {
      return fail('两个 Worker 不能有前置依赖')
    }
    const deps = [...(summary.dependsOn ?? [])].sort()
    if (deps.length !== 2 || deps[0] !== 'worker-a' || deps[1] !== 'worker-b') {
      return fail('汇总步骤必须且只能依赖 worker-a 和 worker-b')
    }
  }

  return { ok: true }
}

export function assertValidJobPlan(plan: unknown): JobPlan {
  const result = validateJobPlan(plan)
  if (!result.ok) throw new Error(result.error)
  return plan as JobPlan
}

/** 返回当前依赖均已完成的步骤；调用方负责结合步骤自身状态筛选。 */
export function readySteps(steps: JobStep[], states: Record<string, { status?: string }>): JobStep[] {
  return steps.filter((step) => {
    if (states[step.id]?.status === 'succeeded' || states[step.id]?.status === 'skipped') return false
    return (step.dependsOn ?? []).every((dep) => states[dep]?.status === 'succeeded')
  })
}
