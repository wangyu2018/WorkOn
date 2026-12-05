/**
 * 节点模式（P0）：外部电脑作为执行端，出站连接主端
 *
 * 设计见 docs/workon-remote-node-sessions.md：
 *  - 配对：一次性 6 位配对码（5 分钟有效）→ 长期 token（本地只存 sha256）
 *  - 传输：节点主动出站 WSS/WS，主端不监听公网端口
 *  - 能力：P0 只开放只读一档（sys.info / fs.list / fs.read）
 *  - 会话：target 维度由 chatSessions 承担，这里只管节点与调用
 *
 * 与 agentHook 的边界：不复用 18790，本模块用独立端口 + 鉴权。
 */
import crypto from 'crypto'
import os from 'os'
import path from 'path'
import { WebSocketServer, WebSocket } from 'ws'
import { col, insertInto, updateIn, removeFrom } from './db'
import { getSettings } from './settings'
import { genId } from '@shared/types'
import type { NodeRecord, RemoteNodeInfo } from '@shared/types'
import type { JobRecord } from '@shared/job'

/** 节点端口（与 agentHook 18790 错开） */
export const NODE_PORT = 18792
const PAIR_TTL_MS = 5 * 60 * 1000
const AUTH_WINDOW_MS = 10 * 1000
const HEARTBEAT_TIMEOUT_MS = 45 * 1000

export type RemoteAction = 'sys.info' | 'fs.list' | 'fs.read' | 'fs.write'

interface PairingCode {
  code: string
  expiresAt: number
}

interface PendingCall {
  nodeId: string
  ws: WebSocket
  resolve: (value: string) => void
  reject: (err: Error) => void
  timer: NodeJS.Timeout
}

let server: WebSocketServer | null = null
let heartbeatTimer: NodeJS.Timeout | null = null
let restartGeneration = 0
let pairing: PairingCode | null = null
let pairingFailures = 0
let pairingWindowStart = 0
const sockets = new Map<string, WebSocket>()
const socketNodes = new Map<WebSocket, string>()
const lastSeen = new Map<string, number>()
const pending = new Map<string, PendingCall>()
let sink: ((nodes: RemoteNodeInfo[]) => void) | null = null
let jobSink: ((nodeId: string, msg: Record<string, unknown>) => void) | null = null

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex')
}

function fingerprintOf(raw: unknown): { label: string; hostname: string; os: string; arch: string } {
  const fp = (raw ?? {}) as Record<string, unknown>
  const hostname = String(fp.hostname ?? 'unknown')
  return {
    hostname,
    label: String(fp.label ?? hostname),
    os: String(fp.platform ?? fp.os ?? 'unknown'),
    arch: String(fp.arch ?? 'unknown')
  }
}

/** 由 IPC 层注册推送通道，节点上下线时刷新渲染端列表 */
export function setNodeSink(fn: (nodes: RemoteNodeInfo[]) => void): void {
  sink = fn
}

function emit(): void {
  try {
    sink?.(listNodes())
  } catch {
    /* 推送失败不影响主流程 */
  }
}

/** 本机可被节点访问的局域网地址（用于配对提示） */
function lanAddresses(): string[] {
  const out: string[] = ['127.0.0.1']
  for (const list of Object.values(os.networkInterfaces())) {
    for (const info of list ?? []) {
      if (info.family === 'IPv4' && !info.internal) out.push(info.address)
    }
  }
  return out
}

export function listNodes(): RemoteNodeInfo[] {
  return col<NodeRecord>('nodes').map((n) => ({
    id: n.id,
    label: n.label,
    hostname: n.hostname,
    os: n.os,
    arch: n.arch,
    authLevel: n.authLevel,
    pairedAt: n.pairedAt,
    lastSeen: lastSeen.get(n.id) ?? n.lastSeen,
    online: sockets.has(n.id)
  }))
}

export function getNodeLabel(nodeId: string): string {
  const rec = col<NodeRecord>('nodes').find((n) => n.id === nodeId)
  return rec?.label ?? nodeId
}

/** 生成一次性配对码；渲染端据此展示「在另一台电脑执行…」 */
export function createPairing(): { code: string; expiresAt: number; port: number; addresses: string[] } {
  const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, '0')
  pairing = { code, expiresAt: Date.now() + PAIR_TTL_MS }
  pairingFailures = 0
  pairingWindowStart = Date.now()
  return { code, expiresAt: pairing.expiresAt, port: NODE_PORT, addresses: lanAddresses() }
}

/** 用户显式调整节点权限；节点自报 capabilities 不得提权 */
export function setNodeAuthLevel(nodeId: string, level: NodeRecord['authLevel']): boolean {
  if (!['read', 'write', 'exec'].includes(level)) return false
  const rec = col<NodeRecord>('nodes').find((n) => n.id === nodeId)
  if (!rec) return false
  updateIn<NodeRecord>('nodes', nodeId, { authLevel: level })
  console.log(`[nodes] 权限调整：${rec.label} → ${level}`)
  emit()
  return true
}

/** 撤销节点：断开连接并删除记录（token 随之失效） */
export function revokeNode(nodeId: string): boolean {
  const ws = sockets.get(nodeId)
  if (ws) {
    try {
      ws.close()
    } catch {
      /* ignore */
    }
  }
  sockets.delete(nodeId)
  lastSeen.delete(nodeId)
  for (const [ws, id] of socketNodes) {
    if (id === nodeId) socketNodes.delete(ws)
  }
  // 撤销后拒绝该节点此前发出的迟到响应
  for (const [callId, call] of pending) {
    if (call.nodeId === nodeId) {
      clearTimeout(call.timer)
      call.reject(new Error('节点已撤销'))
      pending.delete(callId)
    }
  }
  const ok = removeFrom('nodes', nodeId)
  emit()
  return ok
}

/** 系统提示词片段：把在线节点与 nodeId 告诉 LLM，避免它编造节点 */
export function nodePromptSection(): string {
  const nodes = listNodes()
  if (nodes.length === 0) {
    return '【远程节点】当前没有已配对的外部电脑。涉及其他电脑的问题，请提示用户先在「设置 → 外部节点」配对。'
  }
  const lines = nodes.map(
    (n) =>
      `- ${n.label}（nodeId=${n.id}，${n.os}/${n.arch}，${n.online ? '在线' : '离线'}，授权=${n.authLevel === 'read' ? '只读' : n.authLevel}）`
  )
  return (
    `【远程节点】已配对的外部电脑（P0 只读：系统信息 / 列目录 / 读文本）：\n${lines.join('\n')}\n` +
    '需要查看某台外部电脑时，调用 remote_sys_info / remote_fs_list 并传入对应 nodeId；不要使用本机路径假设。'
  )
}

const AUTH_RANK: Record<NodeRecord['authLevel'], number> = { read: 0, write: 1, exec: 2 }

/** 主端调用节点能力；返回 JSON 字符串（与能力插件出口一致） */
export async function callNode(
  nodeId: string,
  action: RemoteAction,
  args: Record<string, unknown>,
  timeoutMs = 15_000
): Promise<string> {
  const rec = col<NodeRecord>('nodes').find((n) => n.id === nodeId)
  if (!rec) throw new Error('节点不存在或已撤销')
  const required: NodeRecord['authLevel'] = action === 'fs.write' ? 'write' : 'read'
  if ((AUTH_RANK[rec.authLevel] ?? 0) < AUTH_RANK[required]) {
    throw new Error(`节点未授予${required === 'write' ? '写入' : '读取'}权限：${rec.label}`)
  }
  const ws = sockets.get(nodeId)
  if (!ws || ws.readyState !== WebSocket.OPEN || socketNodes.get(ws) !== nodeId) {
    throw new Error(`目标节点离线：${getNodeLabel(nodeId)}`)
  }
  const id = genId('rq')
  return await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error(`节点响应超时（${action}）`))
    }, timeoutMs)
    pending.set(id, { nodeId, ws, resolve, reject, timer })
    ws.send(JSON.stringify({ type: 'request', id, action, args, timeoutMs }), (err) => {
      if (!err) return
      pending.delete(id)
      clearTimeout(timer)
      reject(new Error(`下发失败：${err.message}`))
    })
  })
}

/** 写入路径白名单：仅当前用户目录（含子目录） */
export function assertWritablePath(p: string): string {
  const abs = path.resolve(String(p ?? ''))
  const home = path.resolve(os.homedir())
  if (abs !== home && !abs.startsWith(home + path.sep)) {
    throw new Error('只允许写入用户目录下的文件')
  }
  return abs
}

function lineDiff(oldText: string, newText: string): string {
  const a = oldText ? oldText.split('\n') : []
  const b = newText ? newText.split('\n') : []
  const out: string[] = []
  const max = Math.max(a.length, b.length)
  for (let i = 0; i < max && out.length < 160; i++) {
    if ((a[i] ?? '') === (b[i] ?? '')) continue
    if (a[i] !== undefined) out.push(`- ${a[i]}`)
    if (b[i] !== undefined) out.push(`+ ${b[i]}`)
  }
  return out.length ? out.join('\n') : '（内容无变化）'
}

/** 写入前预览：只读旧文件 + 生成 diff，不落盘 */
export async function proposeNodeWrite(
  nodeId: string,
  filePath: string,
  content: string
): Promise<{ path: string; exists: boolean; preview: string; diff: string }> {
  const abs = assertWritablePath(filePath)
  let old = ''
  let exists = false
  try {
    const raw = await callNode(nodeId, 'fs.read', { path: abs }, 10_000)
    const parsed = JSON.parse(raw) as { content?: string; data?: string }
    old = String(parsed.content ?? parsed.data ?? '')
    exists = true
  } catch {
    exists = false
  }
  return {
    path: abs,
    exists,
    preview: String(content ?? '').slice(0, 2000),
    diff: lineDiff(old, String(content ?? ''))
  }
}

/** 确认后写入（必须显式 confirmed=true） */
export async function commitNodeWrite(
  nodeId: string,
  filePath: string,
  content: string,
  confirmed: boolean
): Promise<string> {
  if (!confirmed) throw new Error('写入未确认')
  const abs = assertWritablePath(filePath)
  return callNode(nodeId, 'fs.write', { path: abs, content: String(content ?? '') }, 20_000)
}

/** 云端作业服务器事件回流（job.event / job.result / job.snapshot） */
export function setNodeJobSink(fn: (nodeId: string, msg: Record<string, unknown>) => void): void {
  jobSink = fn
}

function sendToNode(nodeId: string, msg: Record<string, unknown>): boolean {
  const ws = sockets.get(nodeId)
  if (!ws || ws.readyState !== WebSocket.OPEN) return false
  try {
    ws.send(JSON.stringify(msg))
    return true
  } catch {
    return false
  }
}

/** 把作业派发到云作业服务器；返回是否成功写入连接 */
export function offerJobToNode(nodeId: string, job: JobRecord): boolean {
  return sendToNode(nodeId, {
    type: 'job.offer',
    offerId: genId('offer'),
    job: {
      id: job.id,
      commitmentId: job.commitmentId,
      title: job.title,
      goal: job.goal,
      plan: job.plan,
      policy: job.policy
    }
  })
}

export function cancelJobOnNode(nodeId: string, jobId: string): boolean {
  return sendToNode(nodeId, { type: 'job.cancel', jobId })
}

/** 节点重连后，请它把未同步的作业快照发回来 */
export function requestNodeJobSync(nodeId: string): boolean {
  return sendToNode(nodeId, { type: 'job.sync', since: Date.now() - 24 * 60 * 60 * 1000 })
}

function finishCall(nodeId: string, ws: WebSocket, msg: Record<string, unknown>): void {
  const id = String(msg.id ?? '')
  const call = pending.get(id)
  // 必须同时匹配请求 ID、目标节点与发起调用的那条连接，避免重连后旧连接迟到响应完成调用。
  if (!call || call.nodeId !== nodeId || call.ws !== ws || socketNodes.get(ws) !== nodeId) return
  pending.delete(id)
  clearTimeout(call.timer)
  if (msg.ok) call.resolve(JSON.stringify(msg.result ?? {}))
  else call.reject(new Error(String(msg.error ?? '节点执行失败')))
}

function checkPairingRateLimit(): boolean {
  const now = Date.now()
  if (now - pairingWindowStart > 10 * 60_000) {
    pairingWindowStart = now
    pairingFailures = 0
  }
  if (pairingFailures >= 8) return false
  pairingFailures++
  return true
}

function handlePair(ws: WebSocket, msg: Record<string, unknown>): string | null {
  const code = String(msg.code ?? '').trim()
  if (!pairing || pairing.code !== code || Date.now() > pairing.expiresAt) {
    if (!checkPairingRateLimit()) {
      ws.close(1008, 'too many failed pairing attempts')
      return null
    }
    ws.send(JSON.stringify({ type: 'error', error: '配对码无效或已过期' }))
    ws.close()
    return null
  }
  pairing = null
  pairingFailures = 0
  const fp = fingerprintOf(msg.fingerprint)
  const token = crypto.randomBytes(24).toString('hex')
  const now = Date.now()
  const rec: NodeRecord = {
    id: genId('node'),
    ...fp,
    // 首次配对一律只读；执行/写入权限必须由用户在设置中显式授予。
    authLevel: 'read',
    tokenHash: hashToken(token),
    pairedAt: now,
    lastSeen: now
  }
  insertInto('nodes', rec)
  sockets.set(rec.id, ws)
  socketNodes.set(ws, rec.id)
  lastSeen.set(rec.id, now)
  ws.send(JSON.stringify({ type: 'paired', nodeId: rec.id, token, authLevel: rec.authLevel }))
  // 配对与鉴权同一次完成：直接进入就绪态，节点随即开始心跳
  ws.send(JSON.stringify({ type: 'ready', nodeId: rec.id, authLevel: rec.authLevel }))
  console.log(`[nodes] 已配对（默认只读）：${rec.label}（${rec.id}）`)
  emit()
  return rec.id
}

function handleAuth(ws: WebSocket, msg: Record<string, unknown>): string | null {
  const token = String(msg.token ?? '')
  const rec = col<NodeRecord>('nodes').find((n) => n.tokenHash === hashToken(token))
  if (!rec) {
    ws.send(JSON.stringify({ type: 'error', error: 'token 无效，请重新配对' }))
    ws.close()
    return null
  }
  const fp = fingerprintOf(msg.fingerprint)
  // 授权级别只信持久化记录，忽略节点自报 capabilities。
  sockets.set(rec.id, ws)
  socketNodes.set(ws, rec.id)
  lastSeen.set(rec.id, Date.now())
  updateIn<NodeRecord>('nodes', rec.id, {
    label: fp.label,
    hostname: fp.hostname,
    os: fp.os,
    arch: fp.arch,
    lastSeen: Date.now()
  })
  ws.send(JSON.stringify({ type: 'ready', nodeId: rec.id, authLevel: rec.authLevel }))
  console.log(`[nodes] 节点上线：${fp.label}（${rec.id}）`)
  emit()
  return rec.id
}

export function restartNodeServer(): void {
  const generation = ++restartGeneration
  const old = server
  server = null
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer)
    heartbeatTimer = null
  }
  for (const ws of sockets.values()) {
    try { ws.terminate() } catch { /* ignore */ }
  }
  for (const [callId, call] of pending) {
    clearTimeout(call.timer)
    call.reject(new Error('节点服务已重启'))
    pending.delete(callId)
  }
  sockets.clear()
  socketNodes.clear()
  const reopen = (): void => {
    if (generation !== restartGeneration) return
    startNodeServer()
  }
  if (!old) {
    reopen()
    return
  }
  for (const client of old.clients) {
    try { client.terminate() } catch { /* ignore */ }
  }
  let done = false
  const finish = (): void => {
    if (done) return
    done = true
    reopen()
  }
  try {
    old.close(finish)
  } catch {
    finish()
  }
  // close 回调需要等待所有连接关闭；terminate 后通常立即触发，这里只做兜底。
  setTimeout(finish, 800).unref?.()
}

export function startNodeServer(): void {
  if (server) return
  const host = getSettings().nodeLanEnabled ? '0.0.0.0' : '127.0.0.1'
  let next: WebSocketServer
  try {
    next = new WebSocketServer({ port: NODE_PORT, host })
    server = next
  } catch (e) {
    console.warn('[nodes] 节点端口启动失败', (e as Error).message)
    return
  }
  server.on('listening', () => console.log(`[nodes] 节点端口就绪 ${host}:${NODE_PORT}${host === '127.0.0.1' ? '（仅本机；局域网接入请在设置中开启）' : '（局域网已开启，请确认网络可信）'}`))
  server.on('error', (e) => console.warn('[nodes] 节点端口错误', e.message))

  server.on('connection', (ws) => {
    let nodeId: string | null = null
    const authTimer = setTimeout(() => {
      if (!nodeId) ws.close()
    }, AUTH_WINDOW_MS)

    ws.on('message', (raw) => {
      let msg: Record<string, unknown>
      try {
        msg = JSON.parse(String(raw)) as Record<string, unknown>
      } catch {
        return
      }
      const type = String(msg.type ?? '')
      if (type === 'pair') {
        const pairedId = handlePair(ws, msg)
        if (pairedId) {
          nodeId = pairedId
          clearTimeout(authTimer)
        }
      } else if (type === 'auth') {
        const authedId = handleAuth(ws, msg)
        if (authedId) {
          nodeId = authedId
          clearTimeout(authTimer)
        }
      } else if (type === 'heartbeat' && nodeId) {
        lastSeen.set(nodeId, Date.now())
      } else if (type === 'response' && nodeId) {
        finishCall(nodeId, ws, msg)
      } else if (type === 'job.event' || type === 'job.result' || type === 'job.accepted' || type === 'job.snapshot' || type === 'capabilities') {
        if (nodeId && socketNodes.get(ws) === nodeId) jobSink?.(nodeId, msg)
      }
    })

    ws.on('close', () => {
      clearTimeout(authTimer)
      socketNodes.delete(ws)
      if (!nodeId) return
      if (sockets.get(nodeId) === ws) sockets.delete(nodeId)
      lastSeen.set(nodeId, Date.now())
      const rec = col<NodeRecord>('nodes').find((n) => n.id === nodeId)
      if (rec) updateIn<NodeRecord>('nodes', rec.id, { lastSeen: Date.now() })
      console.log(`[nodes] 节点离线：${rec?.label ?? nodeId}`)
      emit()
    })

    ws.on('error', () => { /* close 事件统一收尾 */ })
  })

  // 心跳超时巡检：网络假死时 close 事件可能迟迟不来；重启服务时复用同一个定时器。
  if (heartbeatTimer) clearInterval(heartbeatTimer)
  heartbeatTimer = setInterval(() => {
    const now = Date.now()
    for (const [id, ws] of sockets) {
      if (now - (lastSeen.get(id) ?? 0) > HEARTBEAT_TIMEOUT_MS) {
        try {
          ws.terminate()
        } catch {
          /* ignore */
        }
        sockets.delete(id)
        emit()
      }
    }
  }, 15_000)
}