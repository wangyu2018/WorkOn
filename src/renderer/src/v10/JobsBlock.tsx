/**
 * v10 事务块：把「需要长期跟进的事」交给本地控制面或云作业服务器。
 *
 * 低资源口径：
 * - 本机只负责定义/审批/查看；Agent 步骤必须派发到云节点
 * - shell 步骤在本机执行前需要一次点击确认
 * - 每个事务有预算上限，云端单机默认并发 1
 */
import { useEffect, useMemo, useState } from 'react'
import type { AgentView } from '@shared/agents'
import type { CommitmentRecord, JobRecord, JobSnapshot, JobStep, StepState } from '@shared/job'
import { DEFAULT_JOB_POLICY, JOB_STATE_LABEL, JOB_STEP_LABEL, triggerLabel } from '@shared/job'

function fmt(ts?: number): string {
  if (!ts) return '—'
  const d = new Date(ts)
  return d.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  })
}

function stateClass(state: JobRecord['state']): string {
  if (state === 'succeeded') return 'ok'
  if (state === 'failed' || state === 'canceled') return 'bad'
  if (state === 'needs_human') return 'warn'
  return 'run'
}

const STEP_LABEL: Record<StepState['status'], string> = {
  pending: '等待',
  running: '执行中',
  waiting: '定时等待',
  needs_human: '待确认',
  succeeded: '成功',
  failed: '失败',
  skipped: '已跳过'
}

function stepClass(state: StepState['status']): string {
  if (state === 'succeeded') return 'ok'
  if (state === 'failed' || state === 'skipped') return 'bad'
  if (state === 'needs_human') return 'warn'
  return 'run'
}

function workspaceRef(jobId: string, stepId: string, cwd: string): string {
  const marker = `/job-workspaces/${jobId}/${stepId}/`
  const normalized = cwd.replaceAll('\\', '/')
  const index = normalized.indexOf(marker)
  if (index >= 0) return normalized.slice(index + '/job-workspaces/'.length)
  return '工作区身份未校验'
}

function duration(state?: StepState): string {
  if (!state?.startedAt) return ''
  const end = state.endedAt ?? Date.now()
  const seconds = Math.max(0, Math.round((end - state.startedAt) / 1000))
  return seconds >= 60 ? `${Math.floor(seconds / 60)}m${seconds % 60}s` : `${seconds}s`
}

export function JobDetails({
  job,
  busy,
  onApprove,
  onRetryUnknown
}: {
  job: JobRecord
  busy: boolean
  onApprove: (job: JobRecord) => void
  onRetryUnknown: (job: JobRecord, stepId: string) => void
}): JSX.Element {
  const dispatches = [...(job.dispatches ?? [])].sort((a, b) => b.startedAt - a.startedAt)
  return (
    <div className="v10-jobs-details">
      {job.plan.steps.map((step: JobStep) => {
        const state = job.stepStates[step.id] ?? { status: 'pending' as const }
        const stepDispatches = dispatches.filter((d) => d.stepId === step.id).slice(0, 4)
        const files = state.resultRef?.files ?? []
        return (
          <div className="v10-jobs-step" key={step.id}>
            <div className="v10-jobs-step-head">
              <span className={`v10-jobs-state ${stepClass(state.status)}`}>{STEP_LABEL[state.status]}</span>
              <span>{JOB_STEP_LABEL[step.kind]} · {step.title}</span>
              <span className="v10-jobs-step-meta">
                {state.attempt ? `#${state.attempt}` : ''} {duration(state)}
              </span>
              {job.state === 'needs_human' && state.status === 'needs_human' && state.needsHumanReason === 'shell-approval' ? (
                <button disabled={busy} onClick={() => onApprove(job)}>确认执行</button>
              ) : null}
              {job.state === 'needs_human' && state.status === 'needs_human' && state.needsHumanReason === 'unknown-agent-result' ? (
                <button disabled={busy} onClick={() => onRetryUnknown(job, step.id)}>放弃并重跑</button>
              ) : null}
            </div>
            {state.error ? <div className="v10-jobs-err">{state.error}</div> : null}
            {state.output ? <pre className="v10-jobs-output">{state.output.slice(0, 2000)}</pre> : null}
            {stepDispatches.map((dispatch) => {
              const resultRef = dispatch.resultRef ?? (dispatch.id === state.dispatchId ? state.resultRef : undefined)
              return (
                <div className="v10-jobs-dispatch" key={dispatch.id} data-dispatch-id={dispatch.id}>
                  <div>
                    Dispatch <code>{dispatch.id}</code> · {dispatch.state} · Agent <code>{dispatch.agentId || '—'}</code>
                    {' '}· step attempt #{dispatch.attempt} · job attempt #{dispatch.jobAttempt}
                    {dispatch.runId ? <> · run <code>{dispatch.runId}</code></> : null}
                    {dispatch.ignoredEvents ? ` · 已忽略 ${dispatch.ignoredEvents} 个过期事件` : ''}
                  </div>
                  <div>
                    结果引用：{resultRef
                      ? <><code>attempt-{resultRef.attempt}</code> · <code>{workspaceRef(job.id, step.id, resultRef.cwd)}</code> · {resultRef.files.length} 个文件{resultRef.truncated ? '（已截断）' : ''}</>
                      : '无'}
                    {' '}· 工作区 <code>{workspaceRef(job.id, step.id, dispatch.cwd)}</code>
                  </div>
                </div>
              )
            })}
            {files.length > 0 ? (
              <div className="v10-jobs-files">
                {files.slice(0, 12).map((file) => (
                  <div key={file.path} className="v10-jobs-file">
                    <span>{file.path}</span>
                    <span>{file.size} B{file.skippedReason ? ` · ${file.skippedReason}` : ''}</span>
                    {file.preview ? <pre>{file.preview.slice(0, 800)}</pre> : null}
                  </div>
                ))}
                {state.resultRef?.truncated || files.length > 12 ? <div>…产物列表已截断</div> : null}
              </div>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}

export function JobsBlock(): JSX.Element {
  const [snap, setSnap] = useState<JobSnapshot>({ commitments: [], jobs: [], nodes: [] })
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [title, setTitle] = useState('')
  const [intent, setIntent] = useState('')
  const [triggerKind, setTriggerKind] = useState<'manual' | 'interval' | 'daily'>('manual')
  const [intervalMin, setIntervalMin] = useState(30)
  const [atHHMM, setAtHHMM] = useState('09:00')
  const [targetKind, setTargetKind] = useState<'local' | 'node'>('local')
  const [nodeId, setNodeId] = useState('')
  const [mode, setMode] = useState<'agent' | 'shell' | 'parallel'>('agent')
  const [command, setCommand] = useState('')
  const [agents, setAgents] = useState<AgentView[]>([])
  const [agentA, setAgentA] = useState('')
  const [agentB, setAgentB] = useState('')
  const [workerAGoal, setWorkerAGoal] = useState('')
  const [workerBGoal, setWorkerBGoal] = useState('')
  const [summaryRequirement, setSummaryRequirement] = useState('')
  const [expandedJob, setExpandedJob] = useState('')

  const onlineNodes = useMemo(() => snap.nodes.filter((n) => n.online), [snap.nodes])
  const dispatchableAgents = useMemo(
    () => agents.filter((a) => !a.builtin && a.enabled && a.dispatchable),
    [agents]
  )

  const load = (): void => {
    void window.api
      ?.getJobSnapshot?.()
      .then((s) => {
        const next = s as JobSnapshot
        setSnap(next)
        if (!nodeId && next.nodes.some((n) => n.online)) {
          setNodeId(next.nodes.find((n) => n.online)?.id ?? '')
          setTargetKind('node')
        }
      })
      .catch(() => undefined)
  }

  useEffect(() => {
    load()
    void window.api?.listAgents?.().then((res) => {
      const list = (res?.agents ?? []).filter((a: AgentView) => !a.builtin && a.enabled && a.dispatchable)
      setAgents(list)
      setAgentA((cur) => list.some((a: AgentView) => a.id === cur) ? cur : (list[0]?.id ?? ''))
      setAgentB((cur) => list.some((a: AgentView) => a.id === cur)
        ? cur
        : (list[Math.min(1, list.length - 1)]?.id ?? ''))
    }).catch(() => undefined)
    const off = window.api?.onJobChanged?.(() => load())
    const t = setInterval(load, 30_000)
    return () => {
      off?.()
      clearInterval(t)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const resetForm = (): void => {
    setTitle('')
    setIntent('')
    setCommand('')
    setWorkerAGoal('')
    setWorkerBGoal('')
    setSummaryRequirement('')
    setTriggerKind('manual')
    setMode('agent')
    setMsg('')
  }

  const save = async (): Promise<void> => {
    const goal = intent.trim()
    if (!goal) {
      setMsg('先写一句要托管的事')
      return
    }
    if (mode === 'shell' && !command.trim()) {
      setMsg('shell 模式需要一条命令')
      return
    }
    const target = mode === 'parallel'
      ? ({ kind: 'local' } as const)
      : targetKind === 'node' && nodeId
        ? ({ kind: 'node', nodeId, label: onlineNodes.find((n) => n.id === nodeId)?.label ?? nodeId } as const)
        : ({ kind: 'local' } as const)
    if (mode === 'parallel') {
      if (!agentA || !agentB) {
        setMsg('双 Worker 模式至少需要一个可派发 Agent；请先在 Agent 页配置并启用')
        return
      }
      if (!workerAGoal.trim() || !workerBGoal.trim()) {
        setMsg('请分别填写 Worker A 和 Worker B 的子任务')
        return
      }
    }
    if (mode === 'agent' && target.kind === 'local' && !agentA) {
      setMsg('本机 Agent 模式需要选择一个可派发 Agent；也可以改选在线云节点')
      return
    }
    const trigger =
      triggerKind === 'manual'
        ? ({ kind: 'manual' } as const)
        : triggerKind === 'interval'
          ? ({ kind: 'interval', everyMs: Math.max(1, intervalMin) * 60_000 } as const)
          : ({ kind: 'daily', atHHMM } as const)
    const plan = mode === 'parallel'
      ? {
          template: 'parallel-workers' as const,
          version: 1,
          steps: [
            {
              id: 'worker-a', kind: 'agent' as const, title: 'Worker A',
              goal: workerAGoal.trim(), agentId: agentA, timeoutMs: 180_000
            },
            {
              id: 'worker-b', kind: 'agent' as const, title: 'Worker B',
              goal: workerBGoal.trim(), agentId: agentB, timeoutMs: 180_000
            },
            {
              id: 'synthesize', kind: 'agent' as const, title: '汇总结果',
              goal: summaryRequirement.trim() || '请汇总两个 Worker 的真实输出，列出一致结论、分歧和下一步。',
              agentId: agentA, dependsOn: ['worker-a', 'worker-b'], timeoutMs: 180_000
            }
          ]
        }
      : {
          steps: [
            mode === 'agent'
              ? {
                  id: 's1', kind: 'agent' as const, title: '执行', goal,
                  ...(target.kind === 'local' ? { agentId: agentA, timeoutMs: 180_000 } : {})
                }
              : { id: 's1', kind: 'shell' as const, title: '执行命令', command: command.trim() }
          ]
        }
    setBusy(true)
    setMsg('')
    try {
      await window.api?.saveCommitment?.({
        title: title.trim() || goal.slice(0, 24),
        intent: goal,
        plan,
        trigger,
        policy: { ...DEFAULT_JOB_POLICY, approval: mode === 'shell' ? 'confirm-write' : 'auto' },
        target
      })
      resetForm()
      setOpen(false)
      load()
    } catch (e) {
      setMsg((e as Error).message || '保存失败')
    } finally {
      setBusy(false)
    }
  }

  const run = async (c: CommitmentRecord): Promise<void> => {
    setBusy(true)
    try {
      await window.api?.runCommitment?.(c.id, true)
      load()
    } finally {
      setBusy(false)
    }
  }

  const toggle = async (c: CommitmentRecord): Promise<void> => {
    await window.api?.patchCommitment?.(c.id, {
      status: c.status === 'active' ? 'paused' : 'active',
      nextRunAt: Date.now()
    })
    load()
  }

  const remove = async (c: CommitmentRecord): Promise<void> => {
    await window.api?.removeCommitment?.(c.id)
    load()
  }

  const approve = async (job: JobRecord): Promise<void> => {
    setBusy(true)
    setMsg('')
    try {
      await window.api?.approveJob?.(job.id)
      load()
    } catch (e) {
      setMsg((e as Error).message || '确认失败')
    } finally {
      setBusy(false)
    }
  }

  const retryUnknown = async (job: JobRecord, stepId: string): Promise<void> => {
    if (!window.confirm('无法证明上次 Agent 是否已完成。放弃旧结果并重新执行，可能再次产生外部操作。确定继续？')) return
    setBusy(true)
    setMsg('')
    try {
      await window.api?.retryUnknownAgentStep?.(job.id, stepId)
      load()
    } catch (e) {
      setMsg((e as Error).message || '重跑失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="v10-block v10-jobs">
      <div className="v10-block-kick">
        <span className="aura-mark">◇</span>
        <span>事务</span>
        <span>· {snap.commitments.filter((c) => c.status === 'active').length} 个在管 · 长任务</span>
        <span className="acts">
          <button onClick={() => setOpen((v) => !v)}>{open ? '收起' : '新托管'}</button>
        </span>
      </div>

      <div className="v10-jobs-note">
        本机可运行 Agent / 命令，也可派发到云节点。双 Worker 会在独立目录并行处理，
        成功后再汇总；不会自动修改或合并你的真实项目。
      </div>

      {open ? (
        <div className="v10-jobs-form">
          <div className="v10-jobs-row">
            <input
              className="v10-jobs-input"
              placeholder="事务名（可留空）"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
            {mode !== 'parallel' ? (
              <select
                className="v10-jobs-select"
                value={targetKind === 'node' ? `node:${nodeId}` : 'local'}
                onChange={(e) => {
                  const v = e.target.value
                  if (v === 'local') {
                    setTargetKind('local')
                  } else {
                    setTargetKind('node')
                    setNodeId(v.slice(5))
                  }
                }}
              >
                <option value="local">本机</option>
                {snap.nodes.map((n) => (
                  <option key={n.id} value={`node:${n.id}`} disabled={!n.online}>
                    云节点 · {n.label}{n.online ? '' : '（离线）'}
                  </option>
                ))}
              </select>
            ) : <span className="v10-jobs-inline">本机 · 独立工作区</span>}
          </div>

          <textarea
            className="v10-jobs-textarea"
            placeholder="要长期托管什么？例如：每天 9 点检查一次项目依赖是否有安全更新，有变化就汇总给我。"
            value={intent}
            onChange={(e) => setIntent(e.target.value)}
            rows={3}
          />

          <div className="v10-jobs-row">
            <select
              className="v10-jobs-select"
              value={triggerKind}
              onChange={(e) => setTriggerKind(e.target.value as typeof triggerKind)}
            >
              <option value="manual">手动运行</option>
              <option value="interval">按间隔</option>
              <option value="daily">每天定时</option>
            </select>
            {triggerKind === 'interval' ? (
              <label className="v10-jobs-inline">
                每
                <input
                  className="v10-jobs-num"
                  type="number"
                  min={1}
                  value={intervalMin}
                  onChange={(e) => setIntervalMin(Number(e.target.value) || 1)}
                />
                分钟
              </label>
            ) : null}
            {triggerKind === 'daily' ? (
              <input
                className="v10-jobs-input"
                style={{ maxWidth: 110 }}
                value={atHHMM}
                onChange={(e) => setAtHHMM(e.target.value)}
                placeholder="09:00"
              />
            ) : null}
            <select
              className="v10-jobs-select"
              value={mode}
              onChange={(e) => setMode(e.target.value as typeof mode)}
            >
              <option value="agent">Agent 执行（本机/云）</option>
              <option value="parallel">双 Worker 汇总（本机并行）</option>
              <option value="shell">命令（本机/云）</option>
            </select>
          </div>

          {mode === 'parallel' ? (
            <div className="v10-jobs-parallel">
              {dispatchableAgents.length === 0 ? (
                <div className="v10-jobs-err">还没有可派发 Agent。请先在「Agent」页配置 HTTP / CLI / ACP 连接器。</div>
              ) : null}
              <div className="v10-jobs-row">
                <label className="v10-jobs-field">
                  <span>Worker A</span>
                  <select className="v10-jobs-select" value={agentA} onChange={(e) => setAgentA(e.target.value)}>
                    {dispatchableAgents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </select>
                </label>
                <label className="v10-jobs-field">
                  <span>Worker B</span>
                  <select className="v10-jobs-select" value={agentB} onChange={(e) => setAgentB(e.target.value)}>
                    {dispatchableAgents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </select>
                </label>
              </div>
              <textarea
                className="v10-jobs-textarea"
                rows={2}
                placeholder="Worker A 的子任务，例如：分析第一组资料并给出证据"
                value={workerAGoal}
                onChange={(e) => setWorkerAGoal(e.target.value)}
              />
              <textarea
                className="v10-jobs-textarea"
                rows={2}
                placeholder="Worker B 的子任务，例如：分析第二组资料并列出风险"
                value={workerBGoal}
                onChange={(e) => setWorkerBGoal(e.target.value)}
              />
              <textarea
                className="v10-jobs-textarea"
                rows={2}
                placeholder="汇总要求（可留空）：如何对照两个结果、输出什么格式"
                value={summaryRequirement}
                onChange={(e) => setSummaryRequirement(e.target.value)}
              />
              <div className="v10-jobs-hint">
                两个 Worker 可选择同一连接器，但是否支持并发由该 Agent 决定。每个 Attempt 使用独立目录，只回传输出与受限产物预览。
              </div>
            </div>
          ) : null}

          {mode === 'agent' && targetKind === 'local' ? (
            <label className="v10-jobs-field">
              <span>本机 Agent</span>
              <select className="v10-jobs-select" value={agentA} onChange={(e) => setAgentA(e.target.value)}>
                {dispatchableAgents.length === 0 ? <option value="">暂无可派发 Agent</option> : null}
                {dispatchableAgents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </label>
          ) : null}

          {mode === 'shell' ? (
            <input
              className="v10-jobs-input"
              placeholder="命令，例如：npm audit --json"
              value={command}
              onChange={(e) => setCommand(e.target.value)}
            />
          ) : null}

          <div className="v10-jobs-row v10-jobs-actions">
            <button className="v10-jobs-primary" disabled={busy} onClick={() => void save()}>
              保存托管
            </button>
            <button onClick={resetForm} disabled={busy}>清空</button>
            {msg ? <span className="v10-jobs-msg">{msg}</span> : null}
          </div>
        </div>
      ) : null}

      {snap.commitments.length === 0 ? (
        <div className="v10-jobs-empty">还没有托管事务。点「新托管」把一件需要长期跟进的事交给它。</div>
      ) : (
        <div className="v10-jobs-list">
          {snap.commitments.map((c) => {
            const last = snap.jobs.find((j) => j.commitmentId === c.id)
            return (
              <div className="v10-jobs-item" key={c.id}>
                <div className="v10-jobs-main">
                  <div className="v10-jobs-title">
                    {c.title}
                    <span className={`v10-jobs-badge ${c.status === 'active' ? 'ok' : 'off'}`}>
                      {c.status === 'active' ? '在管' : c.status === 'paused' ? '暂停' : c.status}
                    </span>
                  </div>
                  <div className="v10-jobs-sub">
                    {triggerLabel(c.trigger)} · {c.target.kind === 'node' ? `云 · ${c.target.label}` : '本机'}
                    {c.nextRunAt ? ` · 下次 ${fmt(c.nextRunAt)}` : ''}
                    {last ? ` · 上次 ${JOB_STATE_LABEL[last.state]}` : ''}
                  </div>
                  {last?.lastError ? <div className="v10-jobs-err">{last.lastError}</div> : null}
                  {last?.result ? <div className="v10-jobs-result">{last.result.slice(0, 160)}</div> : null}
                </div>
                <div className="v10-jobs-ops">
                  <button disabled={busy} onClick={() => void run(c)}>运行</button>
                  <button onClick={() => void toggle(c)}>{c.status === 'active' ? '暂停' : '恢复'}</button>
                  <button className="danger" onClick={() => void remove(c)}>删除</button>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {snap.jobs.length > 0 ? (
        <div className="v10-jobs-recent">
          <div className="v10-jobs-recent-title">最近作业</div>
          {snap.jobs.slice(0, 5).map((j) => (
            <div className="v10-jobs-job-wrap" key={j.id}>
              <div className="v10-jobs-job">
                <span className={`v10-jobs-state ${stateClass(j.state)}`}>{JOB_STATE_LABEL[j.state]}</span>
                <button className="v10-jobs-expand" onClick={() => setExpandedJob((cur) => cur === j.id ? '' : j.id)}>
                  {expandedJob === j.id ? '收起步骤' : '查看步骤'}
                </button>
                <span className="v10-jobs-job-title">{j.title}</span>
                <span className="v10-jobs-job-meta">
                  {j.target.kind === 'node' ? j.target.label : '本机'} · {fmt(j.updatedAt)}
                </span>
                {j.state === 'needs_human' && !Object.values(j.stepStates).some((s) => s.needsHumanReason === 'unknown-agent-result') ? (
                  <button disabled={busy} onClick={() => void approve(j)}>确认继续</button>
                ) : null}
                {j.state === 'queued' || j.state === 'leased' || j.state === 'running' || j.state === 'waiting' || j.state === 'needs_human' ? (
                  <button className="danger" onClick={() => void window.api?.cancelJob?.(j.id)}>取消</button>
                ) : null}
              </div>
              {expandedJob === j.id || j.state === 'needs_human' ? (
                <JobDetails job={j} busy={busy} onApprove={(job) => void approve(job)} onRetryUnknown={(job, stepId) => void retryUnknown(job, stepId)} />
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
    </section>
  )
}
