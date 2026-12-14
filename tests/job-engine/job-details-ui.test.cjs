const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const esbuild = require('esbuild')

const root = path.resolve(__dirname, '../..')
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'workon-job-ui-'))
let React
let ReactDOMServer
let JobDetails

test.before(async () => {
  await esbuild.build({
    entryPoints: [path.join(root, 'src/renderer/src/v10/JobsBlock.tsx')],
    outfile: path.join(out, 'JobsBlock.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    jsx: 'automatic',
    alias: {
      '@shared': path.join(root, 'src/shared'),
      react: path.join(root, 'node_modules/react'),
      'react/jsx-runtime': path.join(root, 'node_modules/react/jsx-runtime'),
      'react-dom': path.join(root, 'node_modules/react-dom')
    }
  })
  React = require(path.join(root, 'node_modules/react'))
  ReactDOMServer = require(path.join(root, 'node_modules/react-dom/server'))
  ;({ JobDetails } = require(path.join(out, 'JobsBlock.cjs')))
})

test.after(() => {
  fs.rmSync(out, { recursive: true, force: true })
})

function dispatch(jobId, stepId, id, attempt, state, extra = {}) {
  return {
    id,
    jobId,
    stepId,
    jobAttempt: 2,
    attempt,
    idempotencyKey: `${jobId}:${stepId}:2:${attempt}`,
    agentId: `agent-${stepId}`,
    cwd: `/Users/private/Library/Application Support/workon/job-workspaces/${jobId}/${stepId}/attempt-${attempt}`,
    state,
    startedAt: 1000,
    updatedAt: 2000,
    ...extra
  }
}

function jobSnapshot(state, stepStatus, reason) {
  const jobId = 'job-ui-snapshot'
  const resultRef = {
    kind: 'agent-workspace',
    jobId,
    stepId: 'worker-a',
    attempt: 3,
    cwd: `/Users/private/Library/Application Support/workon/job-workspaces/${jobId}/worker-a/attempt-3`,
    files: [{ path: 'result.md', size: 12, modifiedAt: 1 }],
    truncated: false
  }
  const current = dispatch(jobId, 'worker-a', 'dsp-current', 3, state === 'canceled' ? 'cancelled' : 'running', {
    resultRef: state === 'succeeded' ? resultRef : undefined
  })
  const old = dispatch(jobId, 'worker-a', 'dsp-old', 2, 'abandoned')
  return {
    job: {
      id: jobId,
      title: 'UI snapshot',
      goal: 'goal',
      state,
      target: { kind: 'local' },
      plan: { steps: [{ id: 'worker-a', kind: 'agent', title: 'A', goal: 'A' }] },
      policy: { maxAttempts: 1, timeoutMs: 1000, budgetTokens: 0, approval: 'auto' },
      attempts: 2,
      createdAt: 1,
      updatedAt: 2,
      stepStates: {
        'worker-a': {
          status: stepStatus,
          attempt: 3,
          dispatchId: current.id,
          needsHumanReason: reason,
          resultRef: state === 'succeeded' ? resultRef : undefined
        }
      },
      dispatches: [old, current]
    },
    current,
    resultRef
  }
}

function render(job) {
  return ReactDOMServer.renderToStaticMarkup(React.createElement(JobDetails, {
    job,
    busy: false,
    onApprove: () => {},
    onRetryUnknown: () => {}
  }))
}

test('unknown snapshot exposes retry and complete dispatch/result identity without secrets', () => {
  const { job } = jobSnapshot('needs_human', 'needs_human', 'unknown-agent-result')
  const html = render(job)
  assert.match(html, /放弃并重跑/)
  assert.match(html, /agent-worker-a/)
  assert.match(html, /step attempt #3/)
  assert.match(html, /job attempt #2/)
  assert.match(html, /dsp-old/)
  assert.match(html, /dsp-current/)
  assert.match(html, /结果引用：无/)
  assert.match(html, /worker-a\/attempt-3/)
  assert.doesNotMatch(html, /idempotencyKey|job-ui-snapshot:worker-a:2:3/)
  assert.doesNotMatch(html, /\/Users\/private/)
})

test('canceled snapshot does not render an impossible retry action', () => {
  const { job } = jobSnapshot('canceled', 'failed', undefined)
  const html = render(job)
  assert.doesNotMatch(html, /放弃并重跑/)
  assert.match(html, /cancelled/)
  assert.match(html, /agent-worker-a/)
})

test('succeeded and retried snapshots show persisted resultRef attempt and controlled workspace', () => {
  const { job } = jobSnapshot('succeeded', 'succeeded', undefined)
  const html = render(job)
  assert.match(html, /attempt-3/)
  assert.match(html, /result\.md/)
  assert.match(html, /1 个文件/)
  assert.match(html, /dsp-old/)
  assert.match(html, /abandoned/)
})
