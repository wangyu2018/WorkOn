const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'workon-task4-'))
process.env.WORKON_TEST_USER_DATA = dataDir
const buildDir = process.env.WORKON_JOB_TEST_BUILD_DIR
assert.ok(buildDir, 'run through node tests/job-engine/run.cjs')
const store = require(path.join(buildDir, 'jobStore.js'))
const executor = require(path.join(buildDir, 'jobExecutor.cjs'))
const http = require('node:http')

const parallelPlan = {
  template: 'parallel-workers',
  steps: [
    { id: 'worker-a', kind: 'agent', title: 'A', goal: 'A', agentId: 'a' },
    { id: 'worker-b', kind: 'agent', title: 'B', goal: 'B', agentId: 'b' },
    { id: 'synthesize', kind: 'agent', title: 'S', goal: 'S', agentId: 's', dependsOn: ['worker-a', 'worker-b'] }
  ]
}

function makeJob(plan = parallelPlan, policy = {}) {
  const cmt = store.saveCommitment({
    title: 't', intent: 'GOAL', plan, trigger: { kind: 'manual' },
    policy: { maxAttempts: 1, timeoutMs: 60000, budgetTokens: 0, approval: 'auto', ...policy }
  })
  return store.createJob(cmt)
}

function fakeDispatcher(onCall) {
  return async (agentId, prompt, cwd, confirm, options) => {
    options.onHandle?.({ runId: `run-${agentId}-${Date.now()}`, events: [], cancel: async () => {} })
    onCall?.(agentId, prompt)
    return { ok: true, output: `${agentId}-OK`, cancelled: false, durationMs: 1 }
  }
}

function markUnknown(jobId, stepId, attempt) {
  const made = store.createAgentDispatch({
    jobId, stepId, jobAttempt: 1, attempt, agentId: stepId === 'worker-a' ? 'a' : 'b', cwd: dataDir
  })
  assert.equal(made.created, true)
  store.markDispatchRunning(jobId, made.dispatch.id, `unknown-${stepId}`)
  return made.dispatch.id
}

test.beforeEach(() => {
  executor.setJobExecutorTestHooks({ userDataDir: dataDir, agentDispatcher: null })
})

test.after(() => {
  try { store.flushJobStore() } catch {}
  try { fs.rmSync(dataDir, { recursive: true, force: true }) } catch {}
})

test('two unknown workers can be abandoned one by one without bypassing the other gate', async () => {
  store.initJobStore()
  const job = makeJob()
  const oldA = markUnknown(job.id, 'worker-a', 1)
  const oldB = markUnknown(job.id, 'worker-b', 1)
  store.updateJob(job.id, { state: 'running' })
  store.flushJobStore()
  store.initJobStore()

  let calls = 0
  executor.setJobExecutorTestHooks({ userDataDir: dataDir, agentDispatcher: fakeDispatcher(() => calls++) })
  await executor.executeJobLocally(job.id, { confirmed: true })
  assert.equal(calls, 0)

  const first = store.prepareStepRetry(job.id, 'worker-a')
  assert.equal(first.error, undefined)
  assert.equal(first.readyToRun, false)
  assert.equal(first.remainingUnknown, 1)
  assert.equal(store.getJob(job.id).state, 'needs_human')
  assert.equal(store.getDispatch(job.id, oldA).state, 'abandoned')
  assert.equal(store.getJob(job.id).stepStates['worker-a'].status, 'pending')
  await executor.executeJobLocally(job.id, { confirmed: true })
  assert.equal(calls, 0, 'another unknown gate must prevent the whole batch from starting')

  // 即使人工排查已超过原 Job 时限，最后一次明确恢复也应获得新的执行窗口。
  store.updateJob(job.id, { startedAt: Date.now() - 120000 })
  const second = store.prepareStepRetry(job.id, 'worker-b')
  assert.equal(second.readyToRun, true)
  assert.equal(second.remainingUnknown, 0)
  assert.equal(store.getJob(job.id).state, 'queued')
  assert.ok(Date.now() - (store.getJob(job.id).startedAt ?? 0) < 5000)
  await executor.executeJobLocally(job.id, { confirmed: true })

  const fresh = store.getJob(job.id)
  assert.equal(fresh.state, 'succeeded', fresh.lastError)
  assert.equal(calls, 3, 'only A, B and summary should run after explicit recovery')
  assert.equal(fresh.dispatches.filter((d) => d.stepId === 'worker-a').length, 2)
  assert.equal(fresh.dispatches.filter((d) => d.stepId === 'worker-b').length, 2)
  assert.equal(fresh.stepStates['worker-a'].attempt, 2)
  assert.equal(fresh.stepStates['worker-b'].attempt, 2)
  const late = store.finishAgentDispatch(job.id, oldA, { state: 'succeeded', output: 'LATE-A' })
  assert.equal(late.applied, false)
  assert.equal(late.ignored, true)
  assert.notEqual(fresh.stepStates['worker-a'].output, 'LATE-A')
})

test('canceled job cannot be retried after unknown result', () => {
  const job = makeJob()
  markUnknown(job.id, 'worker-a', 1)
  store.updateJob(job.id, { state: 'needs_human' })
  executor.cancelJobLocally(job.id)
  const prepared = store.prepareStepRetry(job.id, 'worker-a')
  assert.match(prepared.error, /不能重跑/)
  assert.equal(store.getJob(job.id).state, 'canceled')
})

test('canceling unknown work clears recovery affordance and late terminal stays ignored', () => {
  const job = makeJob()
  const dispatchId = markUnknown(job.id, 'worker-a', 1)
  store.updateJob(job.id, { state: 'needs_human' })
  assert.equal(executor.cancelJobLocally(job.id), true)
  let fresh = store.getJob(job.id)
  assert.equal(fresh.state, 'canceled')
  assert.equal(fresh.stepStates['worker-a'].status, 'failed')
  assert.equal(fresh.stepStates['worker-a'].needsHumanReason, undefined)
  assert.equal(store.getDispatch(job.id, dispatchId).state, 'cancelled')
  const late = store.finishAgentDispatch(job.id, dispatchId, { state: 'succeeded', output: 'LATE-SECRET' })
  assert.equal(late.applied, false)
  assert.equal(late.ignored, true)
  assert.equal(fresh.stepStates['worker-a'].output, undefined)
  const canceledAt = fresh.endedAt
  assert.equal(executor.cancelJobLocally(job.id), false)
  fresh = store.getJob(job.id)
  assert.equal(fresh.endedAt, canceledAt)
  assert.equal(fresh.state, 'canceled')

  for (const terminal of ['succeeded', 'failed']) {
    const ended = makeJob()
    store.commitJobUpdate(ended.id, {
      state: terminal,
      result: terminal === 'succeeded' ? 'KEEP-RESULT' : undefined,
      lastError: terminal === 'failed' ? 'KEEP-ERROR' : undefined
    })
    assert.equal(executor.cancelJobLocally(ended.id), false)
    const unchanged = store.getJob(ended.id)
    assert.equal(unchanged.state, terminal)
    assert.equal(unchanged.result, terminal === 'succeeded' ? 'KEEP-RESULT' : undefined)
    assert.equal(unchanged.lastError, terminal === 'failed' ? 'KEEP-ERROR' : undefined)
  }
})

test('duplicate execute calls share one active job loop and one dispatch per worker', async () => {
  const job = makeJob()
  let calls = 0
  let release
  const gate = new Promise((resolve) => { release = resolve })
  let arrived = 0
  const bothArrived = new Promise((resolve) => {
    const check = () => { if (++arrived >= 2) resolve() }
    setTimeout(check, 20)
  })
  executor.setJobExecutorTestHooks({
    userDataDir: dataDir,
    agentDispatcher: async (id, prompt, cwd, confirm, options) => {
      options.onHandle?.({ runId: `run-${id}`, events: [], cancel: async () => {} })
      calls++
      if (id === 'a' || id === 'b') {
        if (id === 'a') await gate
        return { ok: true, output: id, cancelled: false, durationMs: 1 }
      }
      return { ok: true, output: 'S', cancelled: false, durationMs: 1 }
    }
  })
  const first = executor.executeJobLocally(job.id, { confirmed: true })
  const second = executor.executeJobLocally(job.id, { confirmed: true })
  await new Promise((r) => setTimeout(r, 40))
  release()
  await Promise.all([first, second])
  const fresh = store.getJob(job.id)
  assert.equal(fresh.state, 'succeeded', fresh.lastError)
  assert.equal(calls, 3)
  assert.equal(fresh.dispatches.filter((d) => d.stepId === 'worker-a').length, 1)
  assert.equal(fresh.dispatches.filter((d) => d.stepId === 'worker-b').length, 1)
  void bothArrived
})

test('shell approval remains independent and cancellation stops a running shell', async () => {
  const approvalPlan = { steps: [{ id: 's1', kind: 'shell', title: 'safe print', command: 'printf SHELL_OK' }] }
  const job = makeJob(approvalPlan, { approval: 'confirm-write' })
  await executor.executeJobLocally(job.id)
  let fresh = store.getJob(job.id)
  assert.equal(fresh.state, 'needs_human')
  assert.equal(fresh.stepStates.s1.needsHumanReason, 'shell-approval')
  await executor.executeJobLocally(job.id, { confirmed: false })
  assert.equal(store.getJob(job.id).state, 'needs_human')
  await executor.approveJobLocally(job.id)
  fresh = store.getJob(job.id)
  assert.equal(fresh.state, 'succeeded', fresh.lastError)
  assert.equal(fresh.stepStates.s1.output, 'SHELL_OK')

  const cancelPlan = { steps: [{ id: 'sleep', kind: 'shell', title: 'sleep', command: 'sleep 30' }] }
  const cancelJob = makeJob(cancelPlan)
  const running = executor.executeJobLocally(cancelJob.id, { confirmed: true })
  await new Promise((r) => setTimeout(r, 80))
  assert.equal(store.getJob(cancelJob.id).stepStates.sleep.status, 'running')
  assert.equal(executor.cancelJobLocally(cancelJob.id), true)
  await running
  assert.equal(store.getJob(cancelJob.id).state, 'canceled')
})

test('approving an upstream shell does not skip its downstream before execution', async () => {
  const planWithDownstream = { steps: [
    { id: 's1', kind: 'shell', title: 'first', command: 'printf FIRST' },
    { id: 's2', kind: 'shell', title: 'second', command: 'printf SECOND', dependsOn: ['s1'] }
  ] }
  const job = makeJob(planWithDownstream, { approval: 'confirm-write', maxAttempts: 1 })
  await executor.executeJobLocally(job.id)
  let fresh = store.getJob(job.id)
  assert.equal(fresh.state, 'needs_human')
  assert.equal(fresh.stepStates.s1.status, 'needs_human')
  assert.notEqual(fresh.stepStates.s2.status, 'skipped')

  await executor.executeJobLocally(job.id, { confirmed: false })
  assert.notEqual(store.getJob(job.id).stepStates.s2.status, 'skipped')

  await executor.approveJobLocally(job.id)
  fresh = store.getJob(job.id)
  assert.equal(fresh.state, 'succeeded', fresh.lastError)
  assert.equal(fresh.stepStates.s1.output, 'FIRST')
  assert.equal(fresh.stepStates.s2.output, 'SECOND')
  assert.equal(fresh.stepStates.s2.status, 'succeeded')
})

test('downstream is skipped only after an approved upstream actually fails', async () => {
  const failingApprovalPlan = { steps: [
    { id: 's1', kind: 'shell', title: 'first', command: 'exit 9' },
    { id: 's2', kind: 'shell', title: 'second', command: 'printf SHOULD-NOT-RUN', dependsOn: ['s1'] }
  ] }
  const job = makeJob(failingApprovalPlan, { approval: 'confirm-write', maxAttempts: 1 })
  await executor.executeJobLocally(job.id)
  await executor.approveJobLocally(job.id)
  const fresh = store.getJob(job.id)
  assert.equal(fresh.state, 'failed')
  assert.equal(fresh.stepStates.s1.status, 'failed')
  assert.equal(fresh.stepStates.s2.status, 'skipped')
  assert.match(fresh.stepStates.s2.error, /s1/)
})

test('legacy job without dispatch fields initializes and keeps serial dependencies', async () => {
  const legacyPlan = { steps: [
    { id: 'first', kind: 'shell', title: 'first', command: 'printf FIRST' },
    { id: 'second', kind: 'shell', title: 'second', command: 'printf SECOND', dependsOn: ['first'] }
  ] }
  const job = makeJob(legacyPlan)
  store.updateJob(job.id, { state: 'running' })
  store.updateStepState(job.id, 'first', { status: 'running', attempt: undefined })
  store.flushJobStore()
  const file = path.join(dataDir, 'jobs.json')
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  const old = raw.jobs.find((j) => j.id === job.id)
  delete old.dispatches
  delete old.plan.template
  delete old.plan.version
  for (const state of Object.values(old.stepStates)) delete state.attempt
  fs.writeFileSync(file, JSON.stringify(raw))
  store.initJobStore()
  const loaded = store.getJob(job.id)
  assert.deepEqual(loaded.dispatches, [])
  assert.equal(loaded.stepStates.first.attempt, 1)
  assert.equal(loaded.state, 'queued')
  await executor.executeJobLocally(job.id, { confirmed: true })
  const fresh = store.getJob(job.id)
  assert.equal(fresh.state, 'succeeded', fresh.lastError)
  assert.equal(fresh.stepStates.first.output, 'FIRST')
  assert.equal(fresh.stepStates.second.output, 'SECOND')
})

test('http, model and notify steps retain their outputs', async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('HTTP-OK')
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  try {
    const port = server.address().port
    const plan = { steps: [
      { id: 'h', kind: 'http', title: 'http', url: `http://127.0.0.1:${port}/job` },
      { id: 'm', kind: 'model', title: 'model', prompt: 'test', dependsOn: ['h'] },
      { id: 'n', kind: 'notify', title: 'notify', text: 'DONE', dependsOn: ['m'] }
    ] }
    const job = makeJob(plan)
    await executor.executeJobLocally(job.id, { confirmed: true })
    const fresh = store.getJob(job.id)
    assert.equal(fresh.state, 'succeeded', fresh.lastError)
    assert.equal(fresh.stepStates.h.output, 'HTTP-OK')
    assert.equal(fresh.stepStates.m.output, 'MODEL-STUB')
    assert.equal(fresh.stepStates.n.output, 'DONE')
    assert.equal(fresh.result, 'DONE')
  } finally {
    await new Promise((r) => server.close(() => r()))
  }
})

test('wait keeps its deadline and resumes when due', async () => {
  const waitPlan = { steps: [{ id: 'w', kind: 'wait', title: 'wait', delayMs: 40 }] }
  const job = makeJob(waitPlan)
  await executor.executeJobLocally(job.id)
  let fresh = store.getJob(job.id)
  assert.equal(fresh.state, 'waiting')
  assert.equal(fresh.stepStates.w.status, 'waiting')
  const wakeAt = fresh.stepStates.w.wakeAt
  assert.ok(wakeAt > Date.now())
  await executor.executeJobLocally(job.id)
  assert.equal(store.getJob(job.id).stepStates.w.wakeAt, wakeAt)
  store.updateJob(job.id, { state: 'queued', wakeAt: undefined })
  store.updateStepState(job.id, 'w', { wakeAt: Date.now() - 1 })
  await executor.executeJobLocally(job.id)
  fresh = store.getJob(job.id)
  assert.equal(fresh.state, 'succeeded', JSON.stringify({ lastError: fresh.lastError, step: fresh.stepStates.w, wakeAt: fresh.wakeAt }))
  assert.equal(fresh.stepStates.w.output, '已到时间')
})
