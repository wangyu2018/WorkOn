const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'workon-task3-'))
process.env.WORKON_TEST_USER_DATA = dataDir
const buildDir = process.env.WORKON_JOB_TEST_BUILD_DIR
assert.ok(buildDir, 'run through node tests/job-engine/run.cjs')
const store = require(path.join(buildDir, 'jobStore.js'))
const executor = require(path.join(buildDir, 'jobExecutor.cjs'))

const plan = {
  template: 'parallel-workers',
  steps: [
    { id: 'worker-a', kind: 'agent', title: 'A', goal: 'do A', agentId: 'a' },
    { id: 'worker-b', kind: 'agent', title: 'B', goal: 'do B', agentId: 'b' },
    { id: 'synthesize', kind: 'agent', title: 'Summary', goal: 'summarize', agentId: 's', dependsOn: ['worker-a', 'worker-b'] }
  ]
}

function makeJob(policy = {}) {
  const cmt = store.saveCommitment({
    title: 't', intent: 'TOTAL-GOAL', plan, trigger: { kind: 'manual' },
    policy: { maxAttempts: 1, timeoutMs: 60000, budgetTokens: 0, approval: 'auto', ...policy }
  })
  return store.createJob(cmt)
}

function dispatcher(handler) {
  return async (agentId, prompt, cwd, confirm, options) => {
    options.onHandle?.({ runId: `run-${agentId}`, events: [], cancel: async () => {} })
    return await handler(agentId, prompt, cwd)
  }
}

test.beforeEach(() => {
  executor.setJobExecutorTestHooks({ userDataDir: dataDir, agentDispatcher: null })
})

test.after(() => {
  try { store.flushJobStore() } catch {}
  try { fs.rmSync(dataDir, { recursive: true, force: true }) } catch {}
})

test('two workers overlap and summary receives both real outputs', async () => {
  store.initJobStore()
  const job = makeJob()
  const calls = []
  let active = 0
  let maxActive = 0
  let releaseB
  const bArrived = new Promise((resolve) => { releaseB = resolve })
  const d = dispatcher(async (id, prompt) => {
    calls.push({ id, prompt, at: Date.now() })
    if (id === 'a' || id === 'b') {
      active++
      maxActive = Math.max(maxActive, active)
      if (id === 'b') releaseB()
      if (id === 'a') await bArrived
      await new Promise((r) => setTimeout(r, 25))
      active--
      return { ok: true, output: `${id.toUpperCase()}-UNIQUE`, cancelled: false, durationMs: 25 }
    }
    assert.match(prompt, /A-UNIQUE/)
    assert.match(prompt, /B-UNIQUE/)
    return { ok: true, output: 'FINAL-SUMMARY', cancelled: false, durationMs: 1 }
  })
  executor.setJobExecutorTestHooks({ userDataDir: dataDir, agentDispatcher: d })
  await executor.executeJobLocally(job.id, { confirmed: true })
  const fresh = store.getJob(job.id)
  assert.equal(fresh.state, 'succeeded', fresh.lastError)
  assert.equal(maxActive, 2)
  assert.deepEqual(calls.map((c) => c.id).sort(), ['a', 'b', 's'])
  assert.ok(calls.findIndex((c) => c.id === 's') > calls.findIndex((c) => c.id === 'a'))
  assert.equal(fresh.result, 'FINAL-SUMMARY')
  assert.equal(fresh.stepStates['synthesize'].status, 'succeeded')
  assert.equal(fresh.dispatches.length, 3)
})

test('worker failure skips summary and preserves successful worker output', async () => {
  const job = makeJob()
  let summaryCalls = 0
  const d = dispatcher(async (id) => {
    if (id === 'a') return { ok: true, output: 'A-PRESERVED', cancelled: false, durationMs: 1 }
    if (id === 'b') return { ok: false, output: '', error: 'B-BOOM', cancelled: false, durationMs: 1 }
    summaryCalls++
    return { ok: true, output: 'SHOULD-NOT-RUN', cancelled: false, durationMs: 1 }
  })
  executor.setJobExecutorTestHooks({ userDataDir: dataDir, agentDispatcher: d })
  await executor.executeJobLocally(job.id, { confirmed: true })
  const fresh = store.getJob(job.id)
  assert.equal(fresh.state, 'failed')
  assert.match(fresh.lastError, /worker-b/)
  assert.match(fresh.lastError, /B-BOOM/)
  assert.equal(fresh.stepStates['worker-a'].output, 'A-PRESERVED')
  assert.equal(fresh.stepStates['synthesize'].status, 'skipped')
  assert.equal(summaryCalls, 0)
})

test('cancel prevents summary and late success cannot resurrect job', async () => {
  const job = makeJob()
  let resolveA
  const aLate = new Promise((resolve) => { resolveA = resolve })
  let summaryCalls = 0
  const d = dispatcher(async (id) => {
    if (id === 'a') return await aLate
    if (id === 'b') return { ok: true, output: 'B-OK', cancelled: false, durationMs: 1 }
    summaryCalls++
    return { ok: true, output: 'NO', cancelled: false, durationMs: 1 }
  })
  executor.setJobExecutorTestHooks({ userDataDir: dataDir, agentDispatcher: d })
  const running = executor.executeJobLocally(job.id, { confirmed: true })
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(executor.cancelJobLocally(job.id), true)
  resolveA({ ok: true, output: 'LATE-A', cancelled: false, durationMs: 1 })
  await running
  const fresh = store.getJob(job.id)
  assert.equal(fresh.state, 'canceled')
  assert.equal(summaryCalls, 0)
  assert.notEqual(fresh.result, 'LATE-A')
})

test('needs_human unknown dispatch is not replayed by executeJobLocally', async () => {
  const job = makeJob()
  const made = store.createAgentDispatch({ jobId: job.id, stepId: 'worker-a', jobAttempt: 1, attempt: 1, agentId: 'a', cwd: dataDir })
  store.markDispatchRunning(job.id, made.dispatch.id, 'unknown-run')
  store.updateJob(job.id, { state: 'running' })
  store.flushJobStore()
  store.initJobStore()
  let calls = 0
  executor.setJobExecutorTestHooks({
    userDataDir: dataDir,
    agentDispatcher: dispatcher(async () => { calls++; return { ok: true, output: 'X', cancelled: false, durationMs: 1 } })
  })
  await executor.executeJobLocally(job.id, { confirmed: true })
  assert.equal(calls, 0)
  assert.equal(store.getJob(job.id).state, 'needs_human')
})

test('retry reuses successful worker and creates new attempt for failed worker', async () => {
  const job = makeJob({ maxAttempts: 2 })
  let bCalls = 0
  let summaryCalls = 0
  const d = dispatcher(async (id) => {
    if (id === 'a') return { ok: true, output: 'A-ONCE', cancelled: false, durationMs: 1 }
    if (id === 'b') {
      bCalls++
      if (bCalls === 1) return { ok: false, output: '', error: 'TRANSIENT', cancelled: false, durationMs: 1 }
      return { ok: true, output: 'B-RETRY-OK', cancelled: false, durationMs: 1 }
    }
    summaryCalls++
    return { ok: true, output: 'DONE', cancelled: false, durationMs: 1 }
  })
  executor.setJobExecutorTestHooks({ userDataDir: dataDir, agentDispatcher: d })
  await executor.executeJobLocally(job.id, { confirmed: true })
  let fresh = store.getJob(job.id)
  assert.equal(fresh.state, 'queued')
  // 自动重试有 wakeAt 延迟；测试直接清除后再次执行，模拟调度器到点。
  store.updateJob(job.id, { wakeAt: undefined })
  await executor.executeJobLocally(job.id, { confirmed: true })
  fresh = store.getJob(job.id)
  assert.equal(fresh.state, 'succeeded', fresh.lastError)
  assert.equal(bCalls, 2)
  assert.equal(summaryCalls, 1)
  assert.equal(fresh.dispatches.filter((x) => x.stepId === 'worker-a').length, 1)
  assert.equal(fresh.dispatches.filter((x) => x.stepId === 'worker-b').length, 2)
  assert.equal(fresh.stepStates['worker-b'].attempt, 2)
})
