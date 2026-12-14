const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'workon-task5-'))
process.env.WORKON_TEST_USER_DATA = dataDir
const buildDir = process.env.WORKON_JOB_TEST_BUILD_DIR
assert.ok(buildDir, 'run through node tests/job-engine/run.cjs')
const store = require(path.join(buildDir, 'jobStore.js'))
const executor = require(path.join(buildDir, 'jobExecutor.cjs'))
const artifacts = require(path.join(buildDir, 'jobArtifacts.cjs'))

const plan = {
  template: 'parallel-workers',
  steps: [
    { id: 'worker-a', kind: 'agent', title: 'A', goal: 'A', agentId: 'a' },
    { id: 'worker-b', kind: 'agent', title: 'B', goal: 'B', agentId: 'b' },
    { id: 'synthesize', kind: 'agent', title: 'S', goal: 'S', agentId: 's', dependsOn: ['worker-a', 'worker-b'] }
  ]
}

function makeJob(customPlan = plan) {
  const cmt = store.saveCommitment({
    title: 'task5', intent: 'goal', plan: customPlan, trigger: { kind: 'manual' },
    policy: { maxAttempts: 1, timeoutMs: 60000, budgetTokens: 0, approval: 'auto' }
  })
  return store.createJob(cmt)
}

function dispatcherFor(handler) {
  return async (id, prompt, cwd, confirm, options) => {
    options.onHandle?.({ runId: `run-${id}`, events: [], cancel: async () => {} })
    return await handler(id)
  }
}

test.afterEach(() => {
  store.setJobStoreTestHooks?.(null)
})

test.after(() => {
  try { store.flushJobStore() } catch {}
  fs.rmSync(dataDir, { recursive: true, force: true })
})

test('one worker throwing does not reject before the other worker settles', async () => {
  const job = makeJob()
  let releaseB
  const bGate = new Promise((resolve) => { releaseB = resolve })
  let bFinished = false
  executor.setJobExecutorTestHooks({
    userDataDir: dataDir,
    agentDispatcher: dispatcherFor(async (id) => {
      if (id === 'a') throw new Error('A-START-ERROR')
      if (id === 'b') { await bGate; bFinished = true }
      return { ok: true, output: `${id}-OK`, cancelled: false, durationMs: 1 }
    })
  })
  const run = executor.executeJobLocally(job.id, { confirmed: true })
  await new Promise((r) => setTimeout(r, 40))
  assert.equal(bFinished, false)
  releaseB()
  await run
  const fresh = store.getJob(job.id)
  assert.equal(fresh.state, 'failed')
  assert.equal(bFinished, true)
  assert.equal(fresh.stepStates['worker-b'].status, 'succeeded')
  assert.equal(fresh.stepStates['worker-a'].status, 'failed')
  assert.equal(fresh.stepStates.synthesize.status, 'skipped')
  assert.match(fresh.lastError, /worker-a/)
})

test('adapter rejection closes dispatch as failed instead of leaving it running', async () => {
  const job = makeJob()
  executor.setJobExecutorTestHooks({
    userDataDir: dataDir,
    agentDispatcher: dispatcherFor(async (id) => {
      if (id === 'a') throw new Error('ADAPTER-THROW')
      return { ok: true, output: id, cancelled: false, durationMs: 1 }
    })
  })
  await executor.executeJobLocally(job.id, { confirmed: true })
  const fresh = store.getJob(job.id)
  const dispatch = fresh.dispatches.find((d) => d.stepId === 'worker-a')
  assert.equal(dispatch.state, 'failed')
  assert.match(dispatch.error, /ADAPTER-THROW/)
  assert.equal(fresh.stepStates['worker-a'].status, 'failed')
})

test('missing agent id fails closed when no independent default resolver exists', async () => {
  const missing = JSON.parse(JSON.stringify(plan))
  delete missing.steps[0].agentId
  const job = makeJob(missing)
  const ids = []
  executor.setJobExecutorTestHooks({
    userDataDir: dataDir,
    agentDispatcher: dispatcherFor(async (id) => {
      ids.push(id)
      return { ok: true, output: id, cancelled: false, durationMs: 1 }
    })
  })
  await executor.executeJobLocally(job.id, { confirmed: true })
  const fresh = store.getJob(job.id)
  assert.equal(fresh.state, 'failed')
  assert.deepEqual(ids, ['b'])
  assert.match(fresh.stepStates['worker-a'].error, /未选择 Agent/)
  assert.equal(fresh.dispatches.some((d) => d.stepId === 'worker-a'), false)
})

test('legacy step without agentId uses independent default resolver and persists actual agent', async () => {
  const legacy = JSON.parse(JSON.stringify(plan))
  delete legacy.steps[0].agentId
  const job = makeJob(legacy)
  const ids = []
  const prompts = []
  let resolutions = 0
  executor.setJobExecutorTestHooks({
    userDataDir: dataDir,
    defaultAgentIdResolver: () => { resolutions++; return 'default-agent' },
    agentDispatcher: async (id, prompt) => {
      ids.push(id)
      prompts.push({ id, prompt })
      return { ok: true, output: `${id}-OUTPUT`, cancelled: false, durationMs: 1 }
    }
  })
  await executor.executeJobLocally(job.id, { confirmed: true })
  const fresh = store.getJob(job.id)
  assert.equal(fresh.state, 'succeeded', fresh.lastError)
  assert.equal(resolutions, 1)
  assert.deepEqual(ids.sort(), ['b', 'default-agent', 's'])
  const dispatch = fresh.dispatches.find((d) => d.stepId === 'worker-a')
  assert.equal(dispatch.agentId, 'default-agent')
  assert.match(prompts.find((p) => p.id === 's').prompt, /default-agent-OUTPUT/)
})

test('step-root symlink outside job-workspaces is rejected before agent launch', () => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'workon-task5-outside-'))
  const base = path.join(dataDir, 'job-workspaces', 'job-link')
  fs.mkdirSync(base, { recursive: true })
  const root = path.join(base, 'worker-a')
  fs.symlinkSync(outside, root, 'dir')
  try {
    assert.throws(() => artifacts.prepareAttemptWorkspace(dataDir, 'job-link', 'worker-a', 1), /越界/)
    assert.equal(fs.existsSync(path.join(outside, 'attempt-1')), false)
  } finally {
    fs.rmSync(outside, { recursive: true, force: true })
  }
})

test('retrying an upstream invalidates stale downstream success but preserves unrelated steps', () => {
  const job = makeJob({ steps: [
    ...plan.steps,
    { id: 'independent', kind: 'shell', title: 'independent', command: 'printf OK' },
    { id: 'final', kind: 'shell', title: 'final', command: 'printf FINAL', dependsOn: ['synthesize'] }
  ] })
  store.updateStepState(job.id, 'worker-a', { status: 'needs_human', needsHumanReason: 'unknown-agent-result', attempt: 1 })
  store.updateStepState(job.id, 'worker-b', { status: 'succeeded', output: 'B-OLD', attempt: 1 })
  store.updateStepState(job.id, 'synthesize', { status: 'succeeded', output: 'S-OLD', attempt: 1 })
  store.updateStepState(job.id, 'independent', { status: 'succeeded', output: 'I-OLD', attempt: 1 })
  store.updateStepState(job.id, 'final', { status: 'succeeded', output: 'F-OLD', attempt: 1 })
  store.updateJob(job.id, { state: 'needs_human' })
  const prepared = store.prepareStepRetry(job.id, 'worker-a')
  assert.equal(prepared.error, undefined)
  const fresh = store.getJob(job.id)
  assert.equal(fresh.stepStates['worker-a'].status, 'pending')
  assert.equal(fresh.stepStates['worker-b'].status, 'succeeded')
  assert.equal(fresh.stepStates['worker-b'].output, 'B-OLD')
  assert.equal(fresh.stepStates.synthesize.status, 'pending')
  assert.equal(fresh.stepStates.synthesize.output, undefined)
  assert.equal(fresh.stepStates.final.status, 'pending')
  assert.equal(fresh.stepStates.final.output, undefined)
  assert.equal(fresh.stepStates.independent.status, 'succeeded')
  assert.equal(fresh.stepStates.independent.output, 'I-OLD')
})

test('agent terminal flush failure stops synthesis and never publishes a fake success', async () => {
  const job = makeJob()
  let summaryCalls = 0
  executor.setJobExecutorTestHooks({
    userDataDir: dataDir,
    agentDispatcher: dispatcherFor(async (id) => {
      if (id === 's') summaryCalls++
      return { ok: true, output: `${id}-REAL-OUTPUT`, cancelled: false, durationMs: 1 }
    })
  })
  store.setJobStoreTestHooks({
    shouldFailFlush: (payload) => {
      const snapshot = JSON.parse(payload)
      const current = snapshot.jobs.find((j) => j.id === job.id)
      const dispatch = current?.dispatches?.find((d) => d.stepId === 'worker-a')
      return dispatch?.state === 'succeeded' && current.stepStates['worker-a']?.status === 'succeeded'
    }
  })
  await executor.executeJobLocally(job.id, { confirmed: true })
  store.setJobStoreTestHooks(null)
  const fresh = store.getJob(job.id)
  assert.equal(fresh.state, 'needs_human')
  assert.equal(fresh.stepStates['worker-a'].status, 'needs_human')
  assert.equal(fresh.stepStates['worker-a'].needsHumanReason, 'unknown-agent-result')
  assert.equal(fresh.stepStates['worker-a'].output, undefined)
  assert.equal(fresh.dispatches.find((d) => d.stepId === 'worker-a').state, 'running')
  assert.notEqual(fresh.state, 'succeeded')

  const persisted = JSON.parse(fs.readFileSync(path.join(dataDir, 'jobs.json'), 'utf8'))
  const onDisk = persisted.jobs.find((j) => j.id === job.id)
  assert.notEqual(onDisk.state, 'succeeded')
  assert.notEqual(onDisk.stepStates['worker-a'].status, 'succeeded')
  assert.equal(summaryCalls, 0)
})

test('job success terminal flush failure does not emit done or update commitment memory', async () => {
  const single = { steps: [{ id: 'only', kind: 'shell', title: 'only', command: 'printf DONE-REAL' }] }
  const job = makeJob(single)
  const commitmentId = job.commitmentId
  const before = store.getCommitment(commitmentId)
  store.setJobStoreTestHooks({
    shouldFailFlush: (payload) => {
      const snapshot = JSON.parse(payload)
      return snapshot.jobs.find((j) => j.id === job.id)?.state === 'succeeded'
    }
  })
  await executor.executeJobLocally(job.id, { confirmed: true })
  store.setJobStoreTestHooks(null)
  const fresh = store.getJob(job.id)
  assert.equal(fresh.state, 'needs_human')
  assert.equal(fresh.result, undefined)
  assert.equal(store.getCommitment(commitmentId).memory, before.memory)
  assert.notEqual(fresh.state, 'succeeded')
})

test('confirmed execute still cannot bypass unknown agent gate', async () => {
  const job = makeJob()
  const made = store.createAgentDispatch({ jobId: job.id, stepId: 'worker-a', jobAttempt: 1, attempt: 1, agentId: 'a', cwd: dataDir })
  store.updateStepState(job.id, 'worker-a', { status: 'needs_human', needsHumanReason: 'unknown-agent-result' })
  store.updateJob(job.id, { state: 'needs_human' })
  let calls = 0
  executor.setJobExecutorTestHooks({ userDataDir: dataDir, agentDispatcher: dispatcherFor(async () => { calls++; return { ok: true, output: 'x', cancelled: false, durationMs: 1 } }) })
  await executor.executeJobLocally(job.id, { confirmed: true })
  assert.equal(calls, 0)
  assert.equal(store.getJob(job.id).state, 'needs_human')
  assert.ok(made.dispatch)
})
