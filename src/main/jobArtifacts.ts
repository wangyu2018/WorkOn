/**
 * Agent 步骤工作区与产物收集。
 *
 * 每个 attempt 使用独立目录；只枚举该目录内的普通文件，拒绝 symlink 逃逸。
 * 产物清单写入 jobs.json，因此数量、单文件大小和预览都有严格上限。
 */
import fs from 'fs'
import path from 'path'
import type { JobArtifact, StepResultRef } from '@shared/job'

const MAX_FILES = 40
const MAX_FILE_BYTES = 256 * 1024
const MAX_PREVIEW_BYTES = 4000
const MAX_TOTAL_PREVIEW_BYTES = 16_000
const MAX_DEPTH = 5
const SKIP_DIRS = new Set(['.git', 'node_modules', '.venv', 'venv', 'dist', 'build', 'out'])
const TEXT_EXTENSIONS = new Set([
  '.txt', '.md', '.json', '.jsonl', '.csv', '.tsv', '.xml', '.yaml', '.yml', '.toml', '.ini', '.conf',
  '.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.py', '.rb', '.go', '.rs', '.java', '.kt', '.swift',
  '.c', '.h', '.cc', '.cpp', '.hpp', '.cs', '.sh', '.bash', '.zsh', '.fish', '.sql', '.html', '.css',
  '.scss', '.less', '.vue', '.svelte', '.env', '.log', '.diff', '.patch'
])

export function stepWorkspaceRoot(userDataDir: string, jobId: string, stepId: string): string {
  // ID 来自内部生成或严格校验的步骤 ID；再做一次单段路径约束，防止异常旧数据穿越。
  for (const value of [jobId, stepId]) {
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(value)) throw new Error('Job / 步骤 ID 不能用于工作目录')
  }
  return path.join(userDataDir, 'job-workspaces', jobId, stepId)
}

export function prepareAttemptWorkspace(userDataDir: string, jobId: string, stepId: string, attempt: number): string {
  if (!Number.isInteger(attempt) || attempt < 1 || attempt > 100_000) throw new Error('步骤尝试序号无效')
  const base = path.join(userDataDir, 'job-workspaces')
  const root = stepWorkspaceRoot(userDataDir, jobId, stepId)
  const jobDir = path.dirname(root)
  const dir = path.join(root, `attempt-${attempt}`)
  fs.mkdirSync(base, { recursive: true, mode: 0o700 })
  fs.mkdirSync(jobDir, { recursive: true, mode: 0o700 })
  const realBase = fs.realpathSync(base)
  const realJobDir = fs.realpathSync(jobDir)
  if (!isInside(realBase, realJobDir)) throw new Error('Job 工作目录越界')
  // 先验证步骤根本身，再创建 attempt，避免沿外部 symlink 在目标里留下目录。
  fs.mkdirSync(root, { recursive: true, mode: 0o700 })
  const realRoot = fs.realpathSync(root)
  if (!isInside(realJobDir, realRoot)) throw new Error('步骤工作目录越界')
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const realDir = fs.realpathSync(dir)
  if (!isInside(realRoot, realDir)) throw new Error('Attempt 工作目录越界')
  return realDir
}

function isInside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate)
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel))
}

function looksBinary(buffer: Buffer): boolean {
  if (buffer.includes(0)) return true
  const sample = buffer.subarray(0, 1024)
  let control = 0
  for (const byte of sample) {
    if (byte < 7 || (byte > 13 && byte < 32)) control++
  }
  return control / Math.max(1, sample.length) > 0.08
}

export function collectStepArtifacts(input: {
  userDataDir: string
  jobId: string
  stepId: string
  attempt: number
  cwd: string
}): StepResultRef {
  const base = path.join(input.userDataDir, 'job-workspaces')
  const realBase = fs.realpathSync(base)
  const root = stepWorkspaceRoot(input.userDataDir, input.jobId, input.stepId)
  const realRoot = fs.realpathSync(root)
  const realCwd = fs.realpathSync(input.cwd)
  if (!isInside(realBase, realRoot) || !isInside(realRoot, realCwd)) {
    throw new Error('产物目录越出应用或步骤工作区')
  }

  const files: JobArtifact[] = []
  let truncated = false
  let previewBytes = 0

  const sameFileIdentity = (a: fs.Stats, b: fs.Stats): boolean =>
    a.dev === b.dev && a.ino === b.ino

  /**
   * 打开后复核 fd 与当前路径仍指向同一普通文件，且真实路径没有越出 cwd。
   * O_NOFOLLOW 堵住最后一级 symlink；realpath + dev/ino 复核覆盖可替换的父目录。
   * 校验失败时绝不从 fd 读取，因此外部内容不会进入 preview。
   */
  const openInside = (full: string): { fd: number; stat: fs.Stats } => {
    const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) |
      (fs.constants.O_NONBLOCK ?? 0)
    const fd = fs.openSync(full, flags)
    try {
      const stat = fs.fstatSync(fd)
      if (!stat.isFile()) throw new Error('不是普通文件')
      const canonical = fs.realpathSync(full)
      if (!isInside(realCwd, canonical)) throw new Error('文件真实路径越出工作区')
      const current = fs.statSync(full)
      if (!sameFileIdentity(stat, current) || !sameFileIdentity(current, stat)) {
        throw new Error('文件在打开后被替换')
      }
      return { fd, stat }
    } catch (e) {
      fs.closeSync(fd)
      throw e
    }
  }

  const readBounded = (fd: number): Buffer | null => {
    const chunks: Buffer[] = []
    let total = 0
    const chunk = Buffer.allocUnsafe(64 * 1024)
    while (total <= MAX_FILE_BYTES) {
      const wanted = Math.min(chunk.length, MAX_FILE_BYTES + 1 - total)
      const count = fs.readSync(fd, chunk, 0, wanted, null)
      if (count <= 0) break
      chunks.push(Buffer.from(chunk.subarray(0, count)))
      total += count
    }
    if (total > MAX_FILE_BYTES) return null
    return Buffer.concat(chunks, total)
  }

  const walk = (dir: string, depth: number): void => {
    if (depth > MAX_DEPTH || files.length >= MAX_FILES) {
      truncated = true
      return
    }
    let entries: fs.Dirent[]
    let before: fs.Stats
    let canonicalDir: string
    try {
      before = fs.statSync(dir)
      canonicalDir = fs.realpathSync(dir)
      if (!before.isDirectory() || !isInside(realCwd, canonicalDir)) return
      entries = fs.readdirSync(dir, { withFileTypes: true })
      const after = fs.statSync(dir)
      // 目录在枚举期间被替换/逃逸时，不处理这一批条目；子目录还会再次校验。
      if (!sameFileIdentity(before, after) || fs.realpathSync(dir) !== canonicalDir) return
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (files.length >= MAX_FILES) {
        truncated = true
        return
      }
      if (entry.name.startsWith('.') && entry.name !== '.env') continue
      const full = path.join(dir, entry.name)
      let stat: fs.Stats
      try {
        // lstat 先识别 symlink；真正读取时还会对同一 fd 做 O_NOFOLLOW 与身份校验。
        stat = fs.lstatSync(full)
      } catch {
        continue
      }
      if (stat.isSymbolicLink()) {
        files.push({
          path: toPosix(path.relative(realCwd, full)), size: 0, modifiedAt: 0, skippedReason: 'unsupported'
        })
        continue
      }
      if (stat.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue
        walk(full, depth + 1)
        continue
      }
      if (!stat.isFile()) continue

      const rel = path.relative(realCwd, full)
      if (!rel || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) continue
      const artifact: JobArtifact = {
        path: toPosix(rel), size: stat.size, modifiedAt: Math.round(stat.mtimeMs)
      }
      const ext = path.extname(entry.name).toLowerCase()
      const mayRead = stat.size > 0 && stat.size <= MAX_FILE_BYTES &&
        (TEXT_EXTENSIONS.has(ext) || entry.name === 'Makefile' || entry.name === 'Dockerfile')
      if (stat.size > MAX_FILE_BYTES) {
        artifact.skippedReason = 'too-large'
      } else if (!mayRead) {
        artifact.skippedReason = 'unsupported'
      } else {
        let fd: number | null = null
        try {
          const opened = openInside(full)
          fd = opened.fd
          artifact.size = opened.stat.size
          artifact.modifiedAt = Math.round(opened.stat.mtimeMs)
          if (opened.stat.size > MAX_FILE_BYTES) {
            artifact.skippedReason = 'too-large'
          } else {
            const buffer = readBounded(fd)
            if (!buffer) {
              artifact.skippedReason = 'too-large'
            } else if (looksBinary(buffer)) {
              artifact.skippedReason = 'binary'
            } else if (previewBytes < MAX_TOTAL_PREVIEW_BYTES) {
              const remaining = MAX_TOTAL_PREVIEW_BYTES - previewBytes
              artifact.preview = buffer.toString('utf8').slice(0, Math.min(MAX_PREVIEW_BYTES, remaining))
              previewBytes += artifact.preview.length
            }
          }
        } catch {
          artifact.skippedReason = 'unsupported'
        } finally {
          if (fd !== null) {
            try { fs.closeSync(fd) } catch { /* already closed */ }
          }
        }
      }
      files.push(artifact)
    }
  }

  walk(realCwd, 0)
  return {
    kind: 'agent-workspace',
    jobId: input.jobId,
    stepId: input.stepId,
    attempt: input.attempt,
    cwd: realCwd,
    files,
    truncated
  }
}

function toPosix(value: string): string {
  return value.split(path.sep).join('/')
}

/** 将受限产物清单渲染进汇总 prompt；不把所有文件全文塞给模型。 */
export function renderResultRef(ref: StepResultRef | undefined): string {
  if (!ref || ref.files.length === 0) return '（该步骤没有产生文件）'
  const lines: string[] = []
  for (const file of ref.files.slice(0, 20)) {
    lines.push(`- ${file.path} (${file.size} bytes${file.skippedReason ? `, ${file.skippedReason}` : ''})`)
    if (file.preview) lines.push(`  预览：${file.preview.slice(0, 1200)}`)
  }
  if (ref.truncated || ref.files.length > 20) lines.push('- …产物列表已截断')
  return lines.join('\n').slice(0, 12_000)
}
