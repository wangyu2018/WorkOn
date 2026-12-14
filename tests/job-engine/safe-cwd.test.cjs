const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const buildDir = process.env.WORKON_JOB_TEST_BUILD_DIR
assert.ok(buildDir, 'run through node tests/job-engine/run.cjs')
const { safeCwd, HOME } = require(path.join(buildDir, 'agentRuntime.cjs'))

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workon-safe-cwd-'))
const userData = path.join(root, 'userdata')
const workspace = path.join(userData, 'job-workspaces', 'job-1', 'worker-a')
const outside = path.join(root, 'outside')
const otherTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'workon-safe-cwd-other-'))
fs.mkdirSync(workspace, { recursive: true })
fs.mkdirSync(outside, { recursive: true })
process.env.WORKON_USER_DATA_DIR = userData

test.after(() => {
  fs.rmSync(root, { recursive: true, force: true })
  fs.rmSync(otherTmp, { recursive: true, force: true })
})

test('HOME and only the app job workspace are allowed, not all of /tmp or userData', () => {
  assert.equal(safeCwd(HOME), fs.realpathSync(HOME))
  assert.equal(safeCwd(workspace), fs.realpathSync(workspace))
  assert.throws(() => safeCwd(otherTmp), /主目录内或 WorkOn 作业工作区内/)
  assert.throws(() => safeCwd(userData), /主目录内或 WorkOn 作业工作区内/)
  assert.throws(() => safeCwd(path.join(root, 'userdata-evil')), /不存在|主目录内/)

  const link = path.join(workspace, 'escape')
  fs.symlinkSync(outside, link, 'dir')
  assert.throws(() => safeCwd(link), /主目录内或 WorkOn 作业工作区内/)
})
