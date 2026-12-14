const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'workon-task1-'))
process.env.WORKON_TEST_USER_DATA = dataDir
const buildDir = process.env.WORKON_JOB_TEST_BUILD_DIR
assert.ok(buildDir, 'run through node tests/job-engine/run.cjs')
const store = require(path.join(buildDir, 'jobStore.js'))
const runner = require(path.join(buildDir, 'jobAgentRunner.cjs'))
const { validateJobPlan } = require(path.join(buildDir, 'jobPlan.cjs'))

function plan(extra = {}) {
  return {
    template: 'parallel-workers',
    steps: [
      { id: 'worker-a', kind: 'agent', title: 'A', goal: 'A goal', agentId: 'agent-a' },
      { id: 'worker-b', kind: 'agent', title: 'B', goal: 'B goal', agentId: 'agent-b' },
      { id: 'synthesize', kind: 'agent', title: 'Summary', goal: 'Summarize', dependsOn: ['worker-a', 'worker-b'] }
    ],
    ...extra
  }
}

function commitment() {
  return store.saveCommitment({
    title: 'test', intent: 'test goal', plan: plan(), trigger: { kind: 'manual' },
    policy: { maxAttempts: 1, timeoutMs: 60000, budgetTokens: 0, approval: 'auto' }
  })
}

test.after(() => {
  try { store.flushJobStore() } catch {}
  try { fs.rmSync(dataDir, { recursive: true, force: true }) } catch {}
})

test('valid DAG and invalid plans', () => {
  assert.equal(validateJobPlan(plan()).ok, true)
  const duplicate = plan()
  duplicate.steps[1].id = 'worker-a'
  assert.match(validateJobPlan(duplicate).error, /重复/)
  const missing = plan()
  missing.steps[2].dependsOn = ['worker-a', 'missing']
  assert.match(validateJobPlan(missing).error, /不存在/)
  const cycle = { steps: [
    { id: 'a', kind: 'wait', title: 'a', delayMs: 1000, dependsOn: ['b'] },
    { id: 'b', kind: 'wait', title: 'b', delayMs: 1000, dependsOn: ['a'] }
  ] }
  assert.match(validateJobPlan(cycle).error, /循环/)
  const badSummary = plan()
  badSummary.steps[2].dependsOn = ['worker-a']
  assert.match(validateJobPlan(badSummary).error, /只能依赖/)
  for (const id of ['__proto__', 'constructor', 'prototype', '../escape', 'a/b', 'has space', 'x'.repeat(81)]) {
    const dangerous = { steps: [{ id, kind: 'wait', title: 'bad', delayMs: 1000 }] }
    assert.equal(validateJobPlan(dangerous).ok, false, `accepted dangerous id ${id}`)
    assert.throws(() => store.saveCommitment({
      title: 'bad-id', intent: 'bad', plan: dangerous, trigger: { kind: 'manual' }
    }), /步骤 ID/)
  }
  assert.throws(() => store.saveCommitment({
    title: 'bad', intent: 'bad', plan: missing, trigger: { kind: 'manual' }
  }), /不存在/)
})

test('dispatch identity, idempotent terminal transition and reload', () => {
  store.initJobStore()
  const cmt = commitment()
  const job = store.createJob(cmt)
  const input = { jobId: job.id, stepId: 'worker-a', jobAttempt: 1, attempt: 1, agentId: 'agent-a', cwd: dataDir }
  const first = store.createAgentDispatch(input)
  assert.equal(first.created, true)
  assert.ok(first.dispatch.id)
  const duplicate = store.createAgentDispatch(input)
  assert.equal(duplicate.created, false)
  assert.equal(duplicate.dispatch.id, first.dispatch.id)
  assert.equal(store.finishAgentDispatch(job.id, first.dispatch.id, { state: 'succeeded', output: 'A-OK' }).applied, true)
  const repeated = store.finishAgentDispatch(job.id, first.dispatch.id, { state: 'failed', error: 'late failure' })
  assert.equal(repeated.applied, false)
  assert.equal(repeated.ignored, true)
  assert.equal(store.getJob(job.id).stepStates['worker-a'].output, 'A-OK')
  assert.equal(store.getJob(job.id).dispatches[0].state, 'succeeded')

  store.flushJobStore()
  store.initJobStore()
  const reloaded = store.getJob(job.id)
  assert.equal(reloaded.dispatches.length, 1)
  assert.equal(reloaded.dispatches[0].output, 'A-OK')
  assert.equal(reloaded.stepStates['worker-a'].attempt, 1)
})

test('legacy unsafe step-state keys are dropped without prototype pollution or losing valid steps', () => {
  const cmt = commitment()
  const job = store.createJob(cmt)
  store.updateStepState(job.id, 'worker-a', { status: 'succeeded', output: 'KEEP-A', attempt: 1 })
  store.flushJobStore()
  const file = path.join(dataDir, 'jobs.json')
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  const persisted = raw.jobs.find((j) => j.id === job.id)
  Object.defineProperty(persisted.stepStates, '__proto__', {
    value: { status: 'succeeded', output: 'POLLUTED' }, enumerable: true, configurable: true
  })
  persisted.stepStates.constructor = { status: 'succeeded', output: 'BAD-CONSTRUCTOR' }
  persisted.stepStates['../escape'] = { status: 'succeeded', output: 'BAD-PATH' }
  fs.writeFileSync(file, JSON.stringify(raw))
  store.initJobStore()
  const loaded = store.getJob(job.id)
  assert.equal({}.polluted, undefined)
  assert.equal(Object.prototype.hasOwnProperty.call(loaded.stepStates, '__proto__'), false)
  assert.equal(Object.prototype.hasOwnProperty.call(loaded.stepStates, 'constructor'), false)
  assert.equal(Object.prototype.hasOwnProperty.call(loaded.stepStates, '../escape'), false)
  assert.equal(Object.getPrototypeOf(loaded.stepStates), null)
  assert.equal(loaded.stepStates['worker-a'].output, 'KEEP-A')
  assert.equal(store.updateStepState(job.id, '__proto__', { status: 'succeeded' }), null)
  assert.equal(store.prepareStepRetry(job.id, '__proto__').error, '步骤 ID 无效')
})

test('late onHandle after cancellation receives exactly one cancel and cannot resurrect dispatch', async () => {
  const job = store.createJob(commitment())
  let handle
  let releaseAdapter
  const adapterGate = new Promise((resolve) => { releaseAdapter = resolve })
  let cancelCalls = 0
  const run = runner.runJobAgentStep(job.id, plan().steps[0], { jobAttempt: 1, attempt: 1 }, {
    userDataDir: dataDir,
    dispatcher: async (_id, _prompt, _cwd, _confirm, options) => {
      handle = {
        runId: 'late-handle',
        events: [],
        cancel: async () => { cancelCalls++ }
      }
      await adapterGate
      options.onHandle?.(handle)
      return { ok: true, output: 'LATE-SUCCESS', cancelled: false, runId: 'late-handle', durationMs: 1 }
    }
  })
  await new Promise((resolve) => setTimeout(resolve, 20))
  const executor = require(path.join(buildDir, 'jobExecutor.cjs'))
  executor.setJobExecutorTestHooks({ userDataDir: dataDir })
  assert.equal(executor.cancelJobLocally(job.id), true)
  releaseAdapter()
  const result = await run
  assert.equal(cancelCalls, 1)
  assert.equal(result.ok, false)
  const fresh = store.getJob(job.id)
  assert.equal(fresh.state, 'canceled')
  assert.equal(fresh.stepStates['worker-a'].output, undefined)
  assert.equal(fresh.dispatches[0].state, 'cancelled')
  const late = store.finishAgentDispatch(job.id, fresh.dispatches[0].id, { state: 'succeeded', output: 'LATE' })
  assert.equal(late.applied, false)
})

test('unknown active dispatch becomes needs_human after restart and old attempt is stale', () => {
  const cmt = commitment()
  const job = store.createJob(cmt)
  const made = store.createAgentDispatch({ jobId: job.id, stepId: 'worker-a', jobAttempt: 1, attempt: 1, agentId: 'a', cwd: dataDir })
  store.markDispatchRunning(job.id, made.dispatch.id, 'run-old')
  store.updateJob(job.id, { state: 'running' })
  store.flushJobStore()
  store.initJobStore()
  const recovered = store.getJob(job.id)
  assert.equal(recovered.state, 'needs_human')
  assert.equal(recovered.stepStates['worker-a'].needsHumanReason, 'unknown-agent-result')

  const retry = store.prepareStepRetry(job.id, 'worker-a')
  assert.equal(retry.attempt, 2)
  assert.equal(store.getDispatch(job.id, made.dispatch.id).state, 'abandoned')
  const oldLate = store.finishAgentDispatch(job.id, made.dispatch.id, { state: 'succeeded', output: 'stale' })
  assert.equal(oldLate.applied, false)
  assert.equal(oldLate.ignored, true)
  assert.equal(store.getJob(job.id).stepStates['worker-a'].status, 'pending')

  const next = store.createAgentDispatch({ jobId: job.id, stepId: 'worker-a', jobAttempt: 1, attempt: 2, agentId: 'a', cwd: dataDir })
  assert.equal(next.created, true)
  assert.notEqual(next.dispatch.id, made.dispatch.id)
  assert.equal(store.finishAgentDispatch(job.id, made.dispatch.id, { state: 'failed', error: 'stale again' }).ignored, true)
  assert.equal(store.getJob(job.id).stepStates['worker-a'].dispatchId, next.dispatch.id)
})
