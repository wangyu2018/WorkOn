/**
 * 本地集成服务
 * 依据：PRD.md F15「监听 127.0.0.1:18765，实时广播 DesktopState；双向回写 pet/memo；state.json 快照」
 *
 * 安全边界：
 * - 仅监听回环地址，但本机任意网页都可能尝试建立 WS，因此校验 Origin 与随机令牌；
 * - 令牌通过 settings.wsToken 提供给用户复制，支持 ?token=xxx 或 Authorization: Bearer xxx；
 * - 关闭开关、修改端口或重启时必须真正关闭旧服务并移除事件监听。
 */
import { WebSocketServer, WebSocket } from 'ws'
import { app } from 'electron'
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import type { IncomingMessage } from 'http'
import type { WsInboundMessage } from '@shared/types'
import { genId } from '@shared/types'
import { bus } from './state'
import { getSettings } from './settings'
import { insertInto } from './db'
import { pushNotify } from './notify'

let wss: WebSocketServer | null = null
let snapshotTimer: NodeJS.Timeout | null = null
let onDesktopState: ((state: unknown) => void) | null = null
let generation = 0
let lastPort = 0
let lastErrorKey = ''
let lastErrorAt = 0

function broadcast(payload: unknown): void {
  if (!wss) return
  const text = JSON.stringify(payload)
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) client.send(text)
  }
}

let lastSnapshotJson = ''
function writeSnapshot(): void {
  if (!getSettings().stateSnapshot) return
  try {
    const json = JSON.stringify(bus.desktopState(), null, 2)
    if (json === lastSnapshotJson) return // 内容没变不写盘（原为每 5s 无条件同步写）
    lastSnapshotJson = json
    const file = path.join(app.getPath('userData'), 'state.json')
    fs.writeFileSync(file, json, 'utf-8')
  } catch (e) {
    console.warn('[integration] state.json 写入失败', e)
  }
}

function syncSnapshotTimer(): void {
  if (snapshotTimer) clearInterval(snapshotTimer)
  snapshotTimer = null
  if (getSettings().stateSnapshot) snapshotTimer = setInterval(writeSnapshot, 5000)
}

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a)
  const bb = Buffer.from(b)
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb)
}

/** 允许无 Origin 的本机非浏览器客户端（curl/Node 脚本），但必须携带正确令牌 */
function isAuthorized(req: IncomingMessage): boolean {
  const expected = getSettings().wsToken
  if (!expected) return false
  const origin = String(req.headers.origin ?? '')
  // 浏览器页发起的连接只允许来自本机 Electron/开发服务器或扩展；其余网页一律拒绝。
  if (origin && !/^(file:\/\/|chrome-extension:\/\/|devtools:\/\/|http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$)/i.test(origin)) {
    return false
  }
  let supplied = ''
  try {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    supplied = url.searchParams.get('token') ?? ''
  } catch {
    supplied = ''
  }
  if (!supplied) {
    const auth = String(req.headers.authorization ?? '')
    supplied = auth.replace(/^Bearer\s+/i, '')
  }
  return !!supplied && safeEqual(supplied, expected)
}

function reportListenError(message: string, code?: string): void {
  console.warn('[integration] WS 错误:', message)
  const key = `${code ?? ''}:${message}`
  const now = Date.now()
  // 同一错误 10 分钟内只通知一次；设置页每次重启服务仍会重新尝试。
  if (key === lastErrorKey && now - lastErrorAt < 10 * 60_000) return
  lastErrorKey = key
  lastErrorAt = now
  if (code === 'EADDRINUSE') {
    pushNotify(
      'generic',
      '本地集成端口被占用',
      `127.0.0.1:${lastPort} 已被其他程序占用，实时状态广播暂不可用。可在「设置 → 本地集成」更换端口，或关闭占用程序。`,
      [{ label: '知道了', action: 'dismiss' }],
      60
    )
  }
}

/** 关闭 WS 与总线监听；不处理 state.json 定时器，便于 WS 关闭后快照仍可独立工作 */
function closeWebSocket(): Promise<void> {
  if (onDesktopState) {
    bus.off('desktop-state', onDesktopState)
    onDesktopState = null
  }
  const old = wss
  wss = null
  if (!old) return Promise.resolve()
  for (const client of old.clients) {
    try { client.terminate() } catch { /* ignore */ }
  }
  return new Promise<void>((resolve) => {
    let settled = false
    const done = (): void => {
      if (settled) return
      settled = true
      resolve()
    }
    const force = setTimeout(done, 1000)
    force.unref?.()
    try {
      old.close(() => {
        clearTimeout(force)
        done()
      })
    } catch {
      clearTimeout(force)
      done()
    }
  })
}

export function startIntegration(): void {
  const s = getSettings()
  const myGeneration = ++generation
  syncSnapshotTimer()
  // 等旧端口真正释放后再监听；快速连续改设置时只启动最后一次。
  void closeWebSocket().then(() => {
    if (myGeneration !== generation || !getSettings().wsEnabled) return
    lastPort = s.wsPort
    try {
      const next = new WebSocketServer({
        host: '127.0.0.1',
        port: s.wsPort,
        verifyClient: (info, cb) => cb(isAuthorized(info.req), 401, 'unauthorized')
      })
      wss = next
      next.on('listening', () => {
        if (wss !== next) return
        console.log(`[integration] WS 已监听 127.0.0.1:${s.wsPort}（已启用令牌校验）`)
        lastErrorKey = ''
      })
      next.on('connection', (ws, req) => {
        if (!isAuthorized(req)) {
          ws.close(1008, 'unauthorized')
          return
        }
        ws.send(JSON.stringify({ type: 'hello', state: bus.desktopState() }))
        ws.on('message', (raw) => {
          try {
            const msg = JSON.parse(String(raw)) as WsInboundMessage
            if (msg.type === 'pet') {
              bus.setPet(msg.patch)
            } else if (msg.type === 'memo') {
              const text = String(msg.text ?? '').trim().slice(0, 4000)
              if (!text) return
              insertInto('memos', { id: genId('memo'), text, source: 'import', ts: Date.now() })
            }
          } catch {
            console.warn('[integration] 无法解析的 WS 消息')
          }
        })
      })
      next.on('error', (e: NodeJS.ErrnoException) => {
        if (wss !== next) return
        reportListenError(e.message, e.code)
      })

      onDesktopState = (state) => {
        if (wss === next) broadcast({ type: 'state', state })
      }
      bus.on('desktop-state', onDesktopState)
    } catch (e) {
      console.warn('[integration] 启动失败:', e)
    }
  })
}

export function stopIntegration(): Promise<void> {
  generation++
  if (snapshotTimer) clearInterval(snapshotTimer)
  snapshotTimer = null
  return closeWebSocket()
}
