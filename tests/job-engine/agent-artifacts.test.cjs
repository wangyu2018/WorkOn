const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'workon-task2-'))
process.env.WORKON_TEST_USER_DATA = dataDir
const buildDir = process.env.WORKON_JOB_TEST_BUILD_DIR
assert.ok(buildDir, 'run through node tests/job-engine/run.cjs')
const store = require(path.join(buildDir, 'jobStore.js'))
const runner = require(path.join(buildDir, 'jobAgentRunner.cjs'))
const artifacts = require(path.join(buildDir, 'jobArtifacts.cjs'))

const plan = {
  template: 'parallel-workers',
  steps: [
    { id: 'worker-a', kind: 'agent', title: 'A', goal: 'do A', agentId: 'test-a' },
    { id: 'worker-b', kind: 'agent', title: 'B', goal: 'do B', agentId: 'test-b' },
    { id: 'synthesize', kind: 'agent', title: 'Summary', goal: 'summarize', agentId: 'test-s', dependsOn: ['worker-a', 'worker-b'] }
  ]
}

function makeJob() {
  const cmt = store.saveCommitment({ title: 't', intent: 'GOAL-X', plan, trigger: { kind: 'manual' } })
  return store.createJob(cmt)
}

function fakeDispatcher(handler) {
  return async (agentId, prompt, cwd, confirm, options) => {
    const handle = { runId: `run-${agentId}`, events: [], cancel: async () => {} }
    options.onHandle?.(handle)
    return await handler({ agentId, prompt, cwd, handle })
  }
}

test.after(() => {
  try { store.flushJobStore() } catch {}
  try { fs.rmSync(dataDir, { recursive: true, force: true }) } catch {}
})

test('worker success persists runId, output and safe artifacts', async () => {
  store.initJobStore()
  const job = makeJob()
  const result = await runner.runJobAgentStep(job.id, plan.steps[0], { jobAttempt: 1, attempt: 1 }, {
    userDataDir: dataDir,
    dispatcher: fakeDispatcher(async ({ prompt, cwd }) => {
      assert.match(prompt, /GOAL-X/)
      assert.match(prompt, /do A/)
      fs.writeFileSync(path.join(cwd, 'result.md'), 'UNIQUE-FILE-CONTENT')
      fs.mkdirSync(path.join(cwd, 'sub'))
      fs.writeFileSync(path.join(cwd, 'sub', 'data.json'), '{"ok":true}')
      return { ok: true, output: 'A-UNIQUE-OUTPUT', cancelled: false, runId: 'run-a', durationMs: 1 }
    })
  })
  assert.equal(result.ok, true, result.error)
  const fresh = store.getJob(job.id)
  const dispatch = fresh.dispatches[0]
  assert.equal(dispatch.state, 'succeeded')
  assert.equal(dispatch.runId, 'run-test-a')
  assert.equal(fresh.stepStates['worker-a'].output, 'A-UNIQUE-OUTPUT')
  assert.deepEqual(fresh.stepStates['worker-a'].resultRef.files.map((f) => f.path).sort(), ['result.md', 'sub/data.json'])
  assert.match(fresh.stepStates['worker-a'].resultRef.files[0].preview, /UNIQUE/)
})

test('summary prompt includes only successful dependency outputs and refuses missing deps', async () => {
  const job = makeJob()
  store.updateStepState(job.id, 'worker-a', { status: 'succeeded', output: 'A-REAL-MARKER' })
  let called = 0
  await assert.rejects(async () => {
    await runner.buildAgentPrompt({ job: store.getJob(job.id), step: plan.steps[2] })
  }, /依赖步骤未成功/)
  store.updateStepState(job.id, 'worker-b', { status: 'succeeded', output: 'B-REAL-MARKER' })
  const result = await runner.runJobAgentStep(job.id, plan.steps[2], { jobAttempt: 1, attempt: 1 }, {
    userDataDir: dataDir,
    dispatcher: fakeDispatcher(async ({ prompt }) => {
      called++
      assert.match(prompt, /A-REAL-MARKER/)
      assert.match(prompt, /B-REAL-MARKER/)
      assert.match(prompt, /worker-a/)
      return { ok: true, output: 'SUMMARY', cancelled: false, durationMs: 1 }
    })
  })
  assert.equal(result.ok, true, result.error)
  assert.equal(called, 1)
})

test('long goals do not truncate away the second dependency or its unique tail marker', () => {
  const job = makeJob()
  job.goal = `LONG-GOAL-${'G'.repeat(3000)}`
  const summaryStep = {
    ...plan.steps[2],
    goal: `LONG-SUMMARY-${'R'.repeat(6000)}`,
    system: 'S'.repeat(2000)
  }
  job.plan.steps[2] = summaryStep
  store.updateJob(job.id, { goal: job.goal, plan: job.plan })
  store.updateStepState(job.id, 'worker-a', {
    status: 'succeeded',
    output: `A-UNIQUE-START ${'A'.repeat(3000)} A-UNIQUE-END`
  })
  store.updateStepState(job.id, 'worker-b', {
    status: 'succeeded',
    output: `B-UNIQUE-START ${'B'.repeat(3000)} B-UNIQUE-END`
  })
  const prompt = runner.buildAgentPrompt({ job: store.getJob(job.id), step: summaryStep })
  assert.ok(prompt.length <= 8000, `prompt too long: ${prompt.length}`)
  for (const marker of ['worker-a', 'worker-b', 'A-UNIQUE-START', 'A-UNIQUE-END', 'B-UNIQUE-START', 'B-UNIQUE-END']) {
    assert.match(prompt, new RegExp(marker), `missing ${marker}`)
  }
})

test('failure is not success and stale attempt cannot overwrite current step', async () => {
  const job = makeJob()
  const failed = await runner.runJobAgentStep(job.id, plan.steps[0], { jobAttempt: 1, attempt: 1 }, {
    userDataDir: dataDir,
    dispatcher: fakeDispatcher(async () => ({ ok: false, output: '', error: 'BOOM', cancelled: false, durationMs: 1 }))
  })
  assert.equal(failed.ok, false)
  assert.equal(store.getJob(job.id).stepStates['worker-a'].status, 'failed')

  store.prepareStepRetry(job.id, 'worker-a')
  let resolveOld
  const oldPromise = new Promise((resolve) => { resolveOld = resolve })
  const oldRun = runner.runJobAgentStep(job.id, plan.steps[0], { jobAttempt: 1, attempt: 2 }, {
    userDataDir: dataDir,
    dispatcher: async (_id, _prompt, _cwd, _confirm, options) => {
      options.onHandle?.({ runId: 'old-run', events: [], cancel: async () => {} })
      return await oldPromise
    }
  })
  // 等旧 Dispatch 落盘，再模拟人工 abandon + 新 attempt。
  await new Promise((r) => setTimeout(r, 20))
  const oldDispatch = store.getJob(job.id).stepStates['worker-a'].dispatchId
  // 模拟重启恢复后、用户明确放弃未知结果；不能在普通 running 状态直接重置在途调用。
  store.updateStepState(job.id, 'worker-a', { status: 'needs_human', needsHumanReason: 'unknown-agent-result' })
  store.updateJob(job.id, { state: 'needs_human' })
  store.prepareStepRetry(job.id, 'worker-a')
  const newRun = await runner.runJobAgentStep(job.id, plan.steps[0], { jobAttempt: 1, attempt: 3 }, {
    userDataDir: dataDir,
    dispatcher: fakeDispatcher(async () => ({ ok: true, output: 'NEW-CURRENT', cancelled: false, durationMs: 1 }))
  })
  assert.equal(newRun.ok, true)
  resolveOld({ ok: true, output: 'OLD-LATE-SUCCESS', cancelled: false, runId: 'old-run', durationMs: 1 })
  const oldResult = await oldRun
  assert.equal(oldResult.ignored, true)
  const fresh = store.getJob(job.id)
  assert.equal(fresh.stepStates['worker-a'].output, 'NEW-CURRENT')
  assert.equal(store.getDispatch(job.id, oldDispatch).state, 'abandoned')
})

test('lstat-to-open symlink replacement cannot leak outside content through the opened file', () => {
  const job = makeJob()
  const cwd = artifacts.prepareAttemptWorkspace(dataDir, job.id, 'worker-a', 1)
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'workon-race-outside-'))
  const target = path.join(cwd, 'race.txt')
  const secret = path.join(outside, 'secret.txt')
  fs.writeFileSync(secret, 'OUTSIDE-SECRET-MUST-NOT-APPEAR')
  fs.writeFileSync(target, 'INSIDE-SAFE-CONTENT')
  const originalLstat = fs.lstatSync
  let replaced = false
  fs.lstatSync = function (candidate, ...args) {
    const stat = originalLstat.call(this, candidate, ...args)
    if (!replaced && candidate === target && stat.isFile()) {
      replaced = true
      fs.rmSync(target)
      fs.symlinkSync(secret, target)
    }
    return stat
  }
  try {
    const ref = artifacts.collectStepArtifacts({ userDataDir: dataDir, jobId: job.id, stepId: 'worker-a', attempt: 1, cwd })
    assert.equal(replaced, true)
    assert.equal(JSON.stringify(ref).includes('OUTSIDE-SECRET-MUST-NOT-APPEAR'), false)
    assert.equal(ref.files.find((f) => f.path === 'race.txt')?.skippedReason, 'unsupported')
  } finally {
    fs.lstatSync = originalLstat
    fs.rmSync(outside, { recursive: true, force: true })
  }
})

test('artifact traversal rejects symlink escape and marks large/binary files', () => {
  const job = makeJob()
  const cwd = artifacts.prepareAttemptWorkspace(dataDir, job.id, 'worker-a', 1)
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'workon-outside-'))
  try {
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'MUST-NOT-READ')
    fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(cwd, 'link.txt'))
    fs.writeFileSync(path.join(cwd, 'binary.bin'), Buffer.from([0, 1, 2, 3]))
    fs.writeFileSync(path.join(cwd, 'big.txt'), 'x'.repeat(300 * 1024))
    const ref = artifacts.collectStepArtifacts({ userDataDir: dataDir, jobId: job.id, stepId: 'worker-a', attempt: 1, cwd })
    assert.equal(ref.files.some((f) => f.preview?.includes('MUST-NOT-READ')), false)
    assert.equal(ref.files.find((f) => f.path === 'link.txt')?.skippedReason, 'unsupported')
    assert.equal(ref.files.find((f) => f.path === 'big.txt')?.skippedReason, 'too-large')
    assert.throws(() => artifacts.collectStepArtifacts({ userDataDir: dataDir, jobId: job.id, stepId: 'worker-a', attempt: 1, cwd: outside }), /越出/)
  } finally {
    fs.rmSync(outside, { recursive: true, force: true })
  }
})
