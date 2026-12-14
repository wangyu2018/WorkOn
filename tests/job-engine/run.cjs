/**
 * 构建并运行 Job 引擎的确定性回归。
 * 所有 bundle、jobs.json 与工作区均位于系统临时目录，不读取真实 userData。
 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const esbuild = require('esbuild')

const root = path.resolve(__dirname, '../..')
const sources = path.join(root, 'src')
const stubs = path.join(__dirname, 'stubs')
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'workon-job-build-'))

const shared = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  logLevel: 'warning',
  alias: {
    '@shared': path.join(sources, 'shared'),
    electron: path.join(stubs, 'electron.cjs')
  }
}

const executorPlugin = {
  name: 'workon-job-test-stubs',
  setup(build) {
    const replacements = {
      './workflow': path.join(stubs, 'workflow.cjs'),
      './notify': path.join(stubs, 'notify.cjs'),
      './windows': path.join(stubs, 'windows.cjs')
    }
    build.onResolve({ filter: /^\.\/(workflow|notify|windows)$/ }, (args) => {
      if (!args.importer.endsWith(path.join('src', 'main', 'jobExecutor.ts'))) return undefined
      return { path: replacements[args.path] }
    })
  }
}

async function build() {
  await Promise.all([
    esbuild.build({
      ...shared,
      entryPoints: [path.join(sources, 'main/jobStore.ts')],
      outfile: path.join(out, 'jobStore.js')
    }),
    esbuild.build({
      ...shared,
      entryPoints: [path.join(sources, 'shared/jobPlan.ts')],
      outfile: path.join(out, 'jobPlan.cjs')
    }),
    esbuild.build({
      ...shared,
      entryPoints: [path.join(sources, 'main/jobArtifacts.ts')],
      outfile: path.join(out, 'jobArtifacts.cjs')
    }),
    esbuild.build({
      ...shared,
      entryPoints: [path.join(sources, 'main/agentAdapters/runtime.ts')],
      outfile: path.join(out, 'agentRuntime.cjs')
    }),
    esbuild.build({
      ...shared,
      external: ['./jobStore'],
      entryPoints: [path.join(sources, 'main/jobAgentRunner.ts')],
      outfile: path.join(out, 'jobAgentRunner.cjs')
    }),
    esbuild.build({
      ...shared,
      external: ['./jobStore'],
      plugins: [executorPlugin],
      entryPoints: [path.join(sources, 'main/jobExecutor.ts')],
      outfile: path.join(out, 'jobExecutor.cjs')
    })
  ])
}

function runTests() {
  const files = fs.readdirSync(__dirname)
    .filter((name) => name.endsWith('.test.cjs'))
    .sort()
  assert.ok(files.length >= 6, 'expected deterministic Job test files')
  const env = { ...process.env, WORKON_JOB_TEST_BUILD_DIR: out }
  for (const file of files) {
    const result = spawnSync(process.execPath, ['--test', path.join(__dirname, file)], {
      cwd: root,
      env,
      stdio: 'inherit'
    })
    if (result.error) throw result.error
    if (result.status !== 0) return result.status ?? 1
  }
  return 0
}

build()
  .then(runTests)
  .catch((error) => {
    console.error(error)
    return 1
  })
  .then((code) => {
    fs.rmSync(out, { recursive: true, force: true })
    process.exitCode = code
  })
