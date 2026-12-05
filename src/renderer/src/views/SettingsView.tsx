import { useEffect, useState, Fragment, type DragEvent } from 'react'
import type { AppSettings, RemoteNodeInfo } from '@shared/types'
import { AI_ASSIST_POOL, normalizeAssistKey } from '@shared/aiAssistWatch'
import { isLocalAiBaseUrl } from '@shared/aiConfig'
import { useSettingsStore } from '../stores/settingsStore'
import { Icon } from '../components/Icon'
import { Toggle } from '../components/Toggle'
import { ModalShell } from '../components/ui/Modal'
import { PerfPanel } from '../components/PerfPanel'

const ASSIST_MIME = 'application/x-workon-ai-assist'

function AiAssistWatchDrag({
  settings,
  patch
}: {
  settings: AppSettings
  patch: (p: Partial<AppSettings>) => void
}) {
  const watched = (settings.aiAssistWatchApps ?? []).map(normalizeAssistKey).filter(Boolean)
  const watchedSet = new Set(watched)
  const watchRows = watched.map((k) => ({
    key: k,
    label: AI_ASSIST_POOL.find((p) => p.key === k)?.label ?? k
  }))

  const setWatched = (next: string[]): void => {
    patch({ aiAssistWatchApps: [...new Set(next.map(normalizeAssistKey).filter(Boolean))] })
  }

  const onDragStart = (e: DragEvent, key: string): void => {
    e.dataTransfer.setData(ASSIST_MIME, key)
    e.dataTransfer.setData('text/plain', key)
    e.dataTransfer.effectAllowed = 'move'
  }

  const allow = (e: DragEvent): void => {
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
  }

  const dropIn = (e: DragEvent): void => {
    e.preventDefault()
    const key = normalizeAssistKey(e.dataTransfer.getData(ASSIST_MIME) || e.dataTransfer.getData('text/plain'))
    if (!key) return
    if (watchedSet.has(key)) return
    setWatched([...watched, key])
  }

  const dropOut = (e: DragEvent): void => {
    e.preventDefault()
    const key = normalizeAssistKey(e.dataTransfer.getData(ASSIST_MIME) || e.dataTransfer.getData('text/plain'))
    if (!key) return
    setWatched(watched.filter((k) => k !== key))
  }

  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
      <div
        className="rounded-xl border border-[var(--border-active)] bg-[var(--accent-softer)]/40 p-2"
        onDragOver={allow}
        onDrop={dropIn}
      >
        <div className="mb-1.5 text-2xs font-medium uppercase tracking-wider text-slate-400">监控中</div>
        <div className="flex min-h-[52px] flex-wrap gap-1.5">
          {watchRows.length ? (
            watchRows.map((r) => (
              <button
                key={r.key}
                type="button"
                draggable
                onDragStart={(e) => onDragStart(e, r.key)}
                className="cursor-grab rounded-lg border border-[var(--border-active)] bg-[var(--surface-3)] px-2 py-1 text-xs text-slate-200 active:cursor-grabbing"
              >
                {r.label}
              </button>
            ))
          ) : (
            <span className="text-xs text-slate-600">从右侧拖入</span>
          )}
        </div>
      </div>
      <div
        className="rounded-xl border border-dashed border-[var(--line)] p-2"
        onDragOver={allow}
        onDrop={dropOut}
      >
        <div className="mb-1.5 text-2xs font-medium uppercase tracking-wider text-slate-500">未监控</div>
        <div className="flex min-h-[52px] flex-wrap gap-1.5">
          {AI_ASSIST_POOL.filter((p) => !watchedSet.has(p.key)).map((r) => (
            <button
              key={r.key}
              type="button"
              draggable
              onDragStart={(e) => onDragStart(e, r.key)}
              className="cursor-grab rounded-lg border border-[var(--line)] bg-transparent px-2 py-1 text-xs text-slate-400 active:cursor-grabbing hover:border-slate-500"
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

function WatchedFolders() {
  const [dirs, setDirs] = useState<string[]>([])
  useEffect(() => { void window.api?.getSettings?.().then((s) => setDirs((s as AppSettings)?.folders ?? [])) }, [])

  const addFolder = async () => {
    const paths = await window.api?.selectFolders?.() as string[] | undefined
    if (paths?.length) {
      const next = [...new Set([...dirs, ...paths])]
      setDirs(next)
      await window.api?.setSettings?.({ folders: next })
      await window.api?.setFolders?.(next)
    }
  }

  const removeFolder = async (dir: string) => {
    const next = dirs.filter((d) => d !== dir)
    setDirs(next)
    await window.api?.setSettings?.({ folders: next })
    await window.api?.setFolders?.(next)
  }

  return (
    <div className="space-y-2">
      {dirs.length === 0 ? (
        <p className="text-xs text-slate-600">尚未添加工作文件夹。点击下方按钮选择目录。</p>
      ) : (
        dirs.map((d) => (
          <div key={d} className="flex items-center justify-between rounded-lg bg-white/5 px-3 py-2 text-xs">
            <span className="text-slate-300 truncate">{d}</span>
            <button onClick={() => void removeFolder(d)} className="text-slate-500 hover:text-red-400">✕</button>
          </div>
        ))
      )}
      <button className="glass-btn primary" onClick={() => void addFolder()}>
        <Icon name="folder" size={13} />
        添加文件夹
      </button>
    </div>
  )
}

/* ── 分组与行 ── */
function Section({ title, icon, children }: { title: string; icon: Parameters<typeof Icon>[0]['name']; children: React.ReactNode }) {
  return (
    <section className="glass-card hoverable">
      <h2 className="mb-2 flex items-center gap-2.5 text-sm font-semibold text-slate-200">
        <span
          className="flex h-6 w-6 items-center justify-center rounded-lg border"
          style={{ background: 'var(--accent-softer)', borderColor: 'var(--border-active)', color: 'var(--accent)' }}
        >
          <Icon name={icon} size={13} />
        </span>
        {title}
      </h2>
      <div className="flex flex-col divide-y divide-white/[0.05]">{children}</div>
    </section>
  )
}

function Row({ label, desc, children }: { label: string; desc?: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-4 py-2.5">
      <div className="min-w-0 flex-1">
        <div className="text-sm text-slate-300">{label}</div>
        {desc ? <div className="mt-0.5 text-xs text-slate-500">{desc}</div> : null}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  )
}

/** 集成能力区块：能力介绍 + 启用开关 + 折叠详情（关闭时不渲染技术细节） */
function IntegrationSection({
  title,
  icon,
  description,
  enabled,
  onToggle,
  children
}: {
  title: string
  icon: Parameters<typeof Icon>[0]['name']
  description: string
  enabled: boolean
  onToggle: (v: boolean) => void
  children: React.ReactNode
}) {
  return (
    <Section title={title} icon={icon}>
      <div className="py-1">
        <p className="mb-2 text-xs leading-relaxed text-slate-500">{description}</p>
        <Row label="启用">
          <Toggle checked={enabled} onChange={onToggle} />
        </Row>
        {enabled ? <div className="anim-fade-in mt-1 flex flex-col divide-y divide-white/[0.05] border-l-2 border-neon-cyan/20 pl-3">{children}</div> : null}
      </div>
    </Section>
  )
}

/** 文本输入：本地编辑，失焦 / 回车即时生效 */
function TextSetting({
  value,
  onCommit,
  placeholder,
  password,
  width = 'w-56'
}: {
  value: string
  onCommit: (v: string) => void
  placeholder?: string
  password?: boolean
  width?: string
}) {
  const [v, setV] = useState(value)
  useEffect(() => setV(value), [value])
  const commit = () => {
    if (v !== value) onCommit(v)
  }
  return (
    <input
      type={password ? 'password' : 'text'}
      className={`glass-input ${width}`}
      value={v}
      placeholder={placeholder}
      onChange={(e) => setV(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
      }}
    />
  )
}

/** 数字输入：失焦 / 回车即时生效 */
function NumberSetting({
  value,
  onCommit,
  min,
  max,
  step,
  suffix
}: {
  value: number
  onCommit: (v: number) => void
  min?: number
  max?: number
  step?: number
  suffix?: string
}) {
  const [v, setV] = useState(String(value))
  useEffect(() => setV(String(value)), [value])
  const commit = () => {
    const n = Number(v)
    if (!Number.isFinite(n)) {
      setV(String(value))
      return
    }
    let c = Math.round(n)
    if (min !== undefined) c = Math.max(min, c)
    if (max !== undefined) c = Math.min(max, c)
    if (c !== value) onCommit(c)
    setV(String(c))
  }
  return (
    <span className="flex items-center gap-1.5">
      <input
        type="number"
        className="glass-input w-24 text-right"
        value={v}
        min={min}
        max={max}
        step={step}
        onChange={(e) => setV(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
        }}
      />
      {suffix ? <span className="text-xs text-slate-500">{suffix}</span> : null}
    </span>
  )
}

/** AI 提示词三层上下文调试面板（开发者选项开启时显示） */
function PromptLayers() {
  const [layers, setLayers] = useState<{ title: string; data: unknown }[] | null>(null)
  const [open, setOpen] = useState(false)
  const load = () => {
    if (!open) {
      window.api
        .getPromptLayers()
        .then((r) => setLayers([r.layer1, r.layer2, r.layer3] as { title: string; data: unknown }[]))
        .catch(() => setLayers(null))
    }
    setOpen(!open)
  }
  return (
    <div className="py-2.5">
      <button className="text-xs text-neon-cyan/70 transition-colors hover:text-neon-cyan" onClick={load}>
        {open ? '▾ 收起提示词三层上下文' : '▸ 查看提示词三层上下文（调试）'}
      </button>
      {open && layers ? (
        <div className="anim-fade-in mt-2 flex flex-col gap-2">
          {layers.map((l, i) => (
            <div key={i} className="rounded-lg border border-white/[0.07] bg-white/[0.02] p-2.5">
              <div className="mb-1 text-xs font-medium text-neon-violet">{l.title}</div>
              <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all text-2xs leading-relaxed text-slate-400">
                {typeof l.data === 'string' ? l.data : JSON.stringify(l.data, null, 2)}
              </pre>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}

/* ── 设置视图（单列垂直布局，修改即生效） ── */
export default function SettingsView() {
  const settings = useSettingsStore((s) => s.settings)
  const patch = useSettingsStore((s) => s.patch)
  const [syncState, setSyncState] = useState<'idle' | 'syncing' | 'ok' | 'fail'>('idle')
  const [aiTest, setAiTest] = useState<{ state: 'idle' | 'testing' | 'ok' | 'fail'; text?: string }>({ state: 'idle' })
  const [aiKeyHint, setAiKeyHint] = useState<string | null>(null)
  /** 本机 Ollama 地址：跟随已配置的本地 Base URL，否则用可编辑的探测默认值 */
  const [ollamaAddr, setOllamaAddr] = useState(() => {
    const raw = String(settings.aiBaseUrl ?? '').trim()
    return isLocalAiBaseUrl(raw) ? raw.replace(/\/v1\/?$/, '') : 'http://127.0.0.1:11434'
  })
  const [ollamaProbe, setOllamaProbe] = useState<{
    state: 'idle' | 'probing' | 'ok' | 'fail'
    text?: string
    models?: { id: string; vision: boolean; thinking: boolean; tools: boolean }[]
    openaiBaseUrl?: string
  }>({ state: 'idle' })
  /** 配置区展开状态：未配置时默认展开（新用户先填参数再谈开启） */
  const [aiExpanded, setAiExpanded] = useState(!settings.aiEnabled)
  const [aiEnabling, setAiEnabling] = useState(false)
  const [introOpen, setIntroOpen] = useState(false)
  const p = (patchObj: Partial<AppSettings>) => void patch(patchObj)
  const [devOcrNote, setDevOcrNote] = useState<string | null>(null)
  /** 节点模式（P0）：已配对的外部电脑 + 当前配对码 */
  const [nodes, setNodes] = useState<RemoteNodeInfo[]>([])
  const [pairing, setPairing] = useState<{ code: string; expiresAt: number; port: number; addresses: string[] } | null>(null)
  const [integrationTokenCopied, setIntegrationTokenCopied] = useState(false)

  useEffect(() => {
    void window.api?.listNodes?.().then((x) => setNodes((x as RemoteNodeInfo[]) ?? []))
    const off = window.api?.onNodesChanged?.((x) => setNodes((x as RemoteNodeInfo[]) ?? []))
    return () => off?.()
  }, [])

  /** 导出 OCR 数据集（本地） */
  const exportOcr = async () => {
    const file = (await window.api.exportOcrDataset?.()) as string | null
    setDevOcrNote(file ? `已导出：${file}` : '已取消')
    window.setTimeout(() => setDevOcrNote(null), 6000)
  }
  /** 批量 OCR 截图 → 标注集（本地） */
  const batchOcr = async () => {
    setDevOcrNote('正在批量 OCR（约每张 2 秒）…')
    const r = (await window.api.runOcrBatch?.()) as { ok: number; empty: number; total: number; outDir: string } | null
    setDevOcrNote(r ? `完成：识别成功 ${r.ok}/${r.total}，输出 → ${r.outDir}` : '已取消')
    window.setTimeout(() => setDevOcrNote(null), 10000)
  }
  /** 导出 AI 提示词/规则集（本地） */
  const exportPrompts = async () => {
    const file = (await window.api.exportAiPrompts?.()) as string | null
    setDevOcrNote(file ? `已导出：${file}` : '已取消')
    window.setTimeout(() => setDevOcrNote(null), 6000)
  }

  /** 启用/停用 AI：开启前先校验连通性（有 Key 且能连上才允许开启） */
  const toggleAI = async (v: boolean): Promise<void> => {
    if (!v) {
      p({ aiEnabled: false })
      return
    }
    if (!settings.aiApiKey && !isLocalAiBaseUrl(settings.aiBaseUrl)) {
      setAiKeyHint('请先展开配置参数填入 API Key；本机 Ollama 可在「本机 Ollama」里检测并选择模型（免 Key）')
      setAiExpanded(true)
      window.setTimeout(() => setAiKeyHint(null), 5000)
      return
    }
    setAiEnabling(true)
    try {
      const r = (await window.api.testAI()) as { ok: boolean; error?: string; hint?: string }
      if (r.ok) {
        p({ aiEnabled: true })
        setAiKeyHint(null)
      } else {
        setAiKeyHint(`连接失败：${r.error ?? '未知错误'}${r.hint ? `（${r.hint}）` : ''}，请检查 Key 与 Base URL`)
        window.setTimeout(() => setAiKeyHint(null), 8000)
      }
    } catch (e) {
      setAiKeyHint(`连接失败：${(e as Error).message}`)
      window.setTimeout(() => setAiKeyHint(null), 8000)
    } finally {
      setAiEnabling(false)
    }
  }

  const testAI = async () => {
    setAiTest({ state: 'testing' })
    try {
      const r = (await window.api.testAI()) as {
        ok: boolean
        latency?: number
        model?: string
        error?: string
        hint?: string
      }
      if (r.ok) {
        setAiTest({ state: 'ok', text: `连接成功 | 延迟 ${r.latency}ms | 模型 ${r.model}` })
        if (!settings.aiEnabled) p({ aiEnabled: true })
      } else {
        setAiTest({ state: 'fail', text: `连接失败 | ${r.error}${r.hint ? `（${r.hint}）` : ''}` })
      }
    } catch (e) {
      setAiTest({ state: 'fail', text: `连接失败 | ${(e as Error).message}` })
    } finally {
      window.setTimeout(() => setAiTest({ state: 'idle' }), 10000)
    }
  }

  /** 探测 Ollama：模型列表由服务返回，不写死；选中后回填 Base URL + 模型 */
  const detectOllama = async (): Promise<void> => {
    setOllamaProbe({ state: 'probing' })
    try {
      const r = (await window.api.probeOllama?.(ollamaAddr)) as
        | {
            ok: boolean
            openaiBaseUrl?: string
            models?: { id: string; vision: boolean; thinking: boolean; tools: boolean }[]
            error?: string
          }
        | undefined
      if (!r?.ok) {
        setOllamaProbe({ state: 'fail', text: r?.error ?? '连接失败，确认 Ollama 已启动' })
        return
      }
      const models = r.models ?? []
      setOllamaProbe({
        state: 'ok',
        models,
        openaiBaseUrl: r.openaiBaseUrl,
        text: models.length ? `发现 ${models.length} 个对话模型` : '没有对话模型，先 ollama pull 一个'
      })
    } catch (e) {
      setOllamaProbe({ state: 'fail', text: (e as Error).message })
    }
  }

  const useOllamaModel = (id: string): void => {
    const base = ollamaProbe.openaiBaseUrl || `${ollamaAddr.replace(/\/+$/, '').replace(/\/v1$/, '')}/v1`
    p({ aiBaseUrl: base, aiModel: id })
    setAiKeyHint(null)
    setAiTest({ state: 'idle' })
  }

  /** 展开配置时自动探测一次；之后改地址可手动重测 */
  useEffect(() => {
    if (!aiExpanded || ollamaProbe.state !== 'idle') return
    void detectOllama()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aiExpanded])

  /** 已配置本地 Base URL 时同步地址框，避免显示与实际不一致 */
  useEffect(() => {
    const raw = String(settings.aiBaseUrl ?? '').trim()
    if (isLocalAiBaseUrl(raw)) setOllamaAddr(raw.replace(/\/v1\/?$/, ''))
  }, [settings.aiBaseUrl])

  const sync = async () => {
    setSyncState('syncing')
    try {
      await window.api.onerSync()
      setSyncState('ok')
    } catch {
      setSyncState('fail')
    } finally {
      window.setTimeout(() => setSyncState('idle'), 2500)
    }
  }

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6">
      {!localStorage.getItem('introBarDismissed') && (
        <div className="glass-card hoverable flex items-center justify-between px-4 py-2.5 mb-0">
          <span className="text-xs text-slate-400">
            <span className="text-slate-200 font-medium">WorkOn</span> = 看得见的专注，有人陪你把一天过明白
          </span>
          <div className="flex items-center gap-3">
            <button className="text-xs text-neon-cyan hover:underline" onClick={() => setIntroOpen(true)}>查看全部功能</button>
            <button className="text-slate-500 hover:text-slate-300" onClick={() => { localStorage.setItem('introBarDismissed', '1'); /* force re-render via state */ setIntroOpen(false) }}>✕</button>
          </div>
        </div>
      )}
      {/* 0. 性能（忙时轻档） */}
      <Section title="性能" icon="zap">
        <Row label="忙时轻档（推荐开启）" desc="电脑忙到卡的时候，自动放慢 WorkOn 的后台节奏（读屏暂停、看窗口变慢）；不忙了自动恢复。">
          <Toggle checked={settings.loadGuardEnabled} onChange={(v) => p({ loadGuardEnabled: v })} />
        </Row>
        <Row label="读屏识别引擎" desc="系统快扫：Windows 自带识别，几乎不占 CPU（缺中文语言包时自动回落）；精细识别：本地 RapidOCR，更准但吃 CPU。">
          <div className="flex gap-2">
            {(
              [
                ['auto', '自动（推荐）'],
                ['system', '系统快扫'],
                ['rapidocr', '精细识别']
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                className={`rounded-full border px-2.5 py-0.5 text-xs transition-colors ${
                  (settings.ocrEngine || 'auto') === id
                    ? 'border-[var(--teal-border)] bg-[var(--teal-soft)] text-[var(--teal-deep)]'
                    : 'border-[var(--line)] text-slate-400 hover:text-slate-200'
                }`}
                onClick={() => p({ ocrEngine: id })}
              >
                {label}
              </button>
            ))}
          </div>
        </Row>
        <LoadPaceCard />
      </Section>
      {/* 1. 监控 */}
      <Section title="监控" icon="activity">
        <Row label="计划完成预测（监控页三色标注）" desc="监控/日历时间轴上按计划完成概率三色标注（绿=可完成 橙=可能延迟 红=高风险）">
          <Toggle checked={settings.planForecastEnabled} onChange={(v) => p({ planForecastEnabled: v })} />
        </Row>
        <Row label="会议模式" desc="检测到会议软件时的默认行为">
          <div className="flex gap-2">
            {(
              [
                ['ask', '每次询问'],
                ['stealth', '一键隐身'],
                ['quiet', '免打扰'],
                ['assist', '会议辅助']
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                className={`pill-btn${settings.meetingMode === id ? ' active' : ''}`}
                onClick={() => p({ meetingMode: id })}
              >
                {label}
              </button>
            ))}
          </div>
        </Row>
        <Row
          label="AI 助手监控"
          desc="开启后在悬浮窗/待办显示助手状态点；后台跑完会闪绿点。把产品拖进「监控中」或拖回「未监控」"
        >
          <Toggle
            checked={!!settings.aiAssistWatchEnabled}
            onChange={(v) =>
              p({
                aiAssistWatchEnabled: v,
                aiAssistWatchApps:
                  settings.aiAssistWatchApps?.length
                    ? settings.aiAssistWatchApps
                    : ['cursor', 'claude', 'chatgpt', 'windsurf']
              })
            }
          />
        </Row>
        {settings.aiAssistWatchEnabled ? <AiAssistWatchDrag settings={settings} patch={p} /> : null}
      </Section>
      {aiKeyHint ? (
        <div className="anim-fade-in flex items-center gap-1.5 rounded-xl border border-neon-amber/30 bg-neon-amber/10 px-4 py-2.5 text-xs text-neon-amber">
          <Icon name="alert" size={13} className="shrink-0" /> {aiKeyHint}
        </div>
      ) : null}
      <Section title="AI" icon="brain">
        <div className="py-1">
          <p className="mb-2 text-xs leading-relaxed text-slate-500">
            开启后解锁：LLM 深度画像、情境化建议、智能问答、提示词三层上下文。未开启时基础能力仍可用：规则分析（专注/效率指数、最佳时段、分心应用）、本地统计问答、习惯推导。
          </p>
          <div className="flex items-center justify-between gap-3">
            <Row label="启用">
              <div className="flex items-center gap-2">
                {aiEnabling ? <span className="text-xs text-slate-500">校验中…</span> : null}
                <Toggle
                  checked={settings.aiEnabled}
                  disabled={aiEnabling}
                  onChange={(v) => void toggleAI(v)}
                />
              </div>
            </Row>
            <button className="shrink-0 text-xs text-neon-cyan/70 transition-colors hover:text-neon-cyan" onClick={() => setAiExpanded((e) => !e)}>
              {aiExpanded ? '▾ 收起配置参数' : '▸ 展开配置参数'}
            </button>
          </div>
          {aiExpanded ? (
            <div className="anim-fade-in mt-1 flex flex-col divide-y divide-white/[0.05] border-l-2 border-neon-cyan/20 pl-3">
              <Row
                label="本机 Ollama"
                desc="填服务地址后检测已安装模型；点模型即回填下方 Base URL 与模型（免 API Key）"
              >
                <div className="flex items-center gap-2">
                  <input
                    className="glass-input w-52"
                    value={ollamaAddr}
                    onChange={(e) => setOllamaAddr(e.target.value)}
                    placeholder="http://127.0.0.1:11434"
                  />
                  <button
                    type="button"
                    className="glass-btn"
                    disabled={ollamaProbe.state === 'probing'}
                    onClick={() => void detectOllama()}
                  >
                    {ollamaProbe.state === 'probing' ? '检测中…' : '检测'}
                  </button>
                </div>
              </Row>
              {ollamaProbe.state !== 'idle' ? (
                <div className="anim-fade-in flex flex-col gap-1.5 py-2.5">
                  <div className={`text-xs ${ollamaProbe.state === 'fail' ? 'text-neon-amber' : 'text-slate-500'}`}>
                    {ollamaProbe.text}
                  </div>
                  {ollamaProbe.models?.length ? (
                    <div className="flex flex-wrap gap-1.5">
                      {ollamaProbe.models.map((m) => {
                        const active = settings.aiModel === m.id && isLocalAiBaseUrl(settings.aiBaseUrl)
                        return (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => useOllamaModel(m.id)}
                            className={`rounded-full border px-2.5 py-1 text-2xs transition-colors ${
                              active
                                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-1)]'
                                : 'border-[var(--line)] text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            {m.id}
                            {m.vision ? ' · 视觉' : ''}
                            {m.tools ? ' · 工具' : ''}
                            {m.thinking ? ' · 思考' : ''}
                          </button>
                        )
                      })}
                    </div>
                  ) : null}
                </div>
              ) : null}
              <Row label="API Key" desc="OpenAI 兼容接口密钥，仅存本地；本机 Ollama / 内网地址可留空">
                <TextSetting password value={settings.aiApiKey} placeholder="sk-…" onCommit={(v) => p({ aiApiKey: v })} />
              </Row>
              <Row label="Base URL">
                <TextSetting value={settings.aiBaseUrl} placeholder="https://api.openai.com/v1" onCommit={(v) => p({ aiBaseUrl: v })} />
              </Row>
              <Row label="模型">
                <TextSetting value={settings.aiModel} placeholder="gpt-4o-mini" width="w-40" onCommit={(v) => p({ aiModel: v })} />
              </Row>
              <Row label="固定刷新当日画像" desc="开启后当日画像重复利用，节省 token">
                <Toggle checked={settings.aiAutoRefresh} onChange={(v) => p({ aiAutoRefresh: v })} />
              </Row>
              <Row label="自动刷新间隔" desc="AI 画像自动刷新周期（关闭则只能手动刷新）">
                <div className="flex gap-1.5">
                  {(
                    [
                      [15, '15分钟'],
                      [30, '30分钟'],
                      [60, '60分钟'],
                      [0, '关闭']
                    ] as const
                  ).map(([min, label]) => (
                    <button
                      key={min}
                      className={`pill-btn${settings.aiAutoRefreshMin === min ? ' active' : ''}`}
                      onClick={() => p({ aiAutoRefreshMin: min })}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </Row>
              <Row label="连通性测试" desc="发送一条最小请求验证配置">
                <div className="flex flex-col items-end gap-1.5">
                  <button className="glass-btn primary" disabled={aiTest.state === 'testing'} onClick={() => void testAI()}>
                    <Icon name="zap" size={13} className={aiTest.state === 'testing' ? 'animate-pulse' : ''} />
                    {aiTest.state === 'testing' ? '测试中…' : '测试连接'}
                  </button>
                  {aiTest.text ? (
                    <div
                      className={`anim-fade-in max-w-[300px] text-right text-xs ${
                        aiTest.state === 'ok' ? 'text-neon-green' : 'text-neon-red'
                      }`}
                    >
                      {aiTest.state === 'ok' ? '✓ ' : aiTest.state === 'fail' ? '✗ ' : ''}
                      {aiTest.text}
                    </div>
                  ) : null}
                </div>
              </Row>
              {/* 提示词三层上下文（开发者选项开启时可见） */}
              {settings.devMode ? <PromptLayers /> : null}
            </div>
          ) : null}
          <details className="mt-3 text-xs">
            <summary className="cursor-pointer text-slate-400 hover:text-slate-200">查看能力边界</summary>
            <div className="mt-2 rounded-xl border border-white/10 p-3">
              <div className="grid grid-cols-3 gap-2 text-xs">
                <div className="font-medium text-slate-300">功能</div><div className="font-medium text-slate-400 text-center">无需 AI</div><div className="font-medium text-[var(--teal)] text-center">开启 AI 后增强</div>
                {['日报/周报生成|65% 覆盖|95% + 摘要/拆解','实际活动记录|✓ 本地规则|LLM 增强','快捷推荐|✗|AI 推荐','注意力曲线|✓ 算法|—','位置提醒|✓ 天气 API|—','文件夹解析|✓ 正则|LLM 归纳','任务排期（AI）|按预估工时排序|AI 智能排入每日计划','实时建议提醒|固定模板|AI 结合当前项目/状态生成','项目复盘|✓ 手动汇总|AI 自动生成复盘与改进建议'].map((r,i)=>{const [n,w,a]=r.split('|');return <Fragment key={i}><div className="text-slate-200">{n}</div><div className="text-slate-400 text-center">{w}</div><div className="text-[var(--teal)] text-center">{a}</div></Fragment>})}
              </div>
            </div>
          </details>
        </div>
      </Section>

      {/* 4. 外观 */}
      <Section title="桌面组件" icon="monitor">
        <div className="mb-2 rounded-lg border border-white/[0.05] bg-white/[0.02] px-2.5 py-1.5 text-xs text-slate-500">
          显隐 / 钉桌面 / 顶层 / 穿透都在这里调。
          「钉桌面」= 和桌面图标同层（显示桌面后仍在）；「沉底/关顶层」只是普通窗口往后排，不是钉桌面。
        </div>
        <div className="flex flex-col gap-3 py-1 text-xs">
          {/* 监控悬浮窗 */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <span className="font-medium text-slate-300">监控悬浮窗</span>
              <div className="flex items-center gap-3">
                <label className="flex items-center gap-1.5 text-slate-500">
                  <input type="checkbox" checked={settings.widgetPenetration ?? false} onChange={(e) => void patch({ widgetPenetration: e.target.checked })} /> 整窗穿透
                </label>
                <label className="flex items-center gap-1.5 text-slate-500">
                  <input type="checkbox" checked={settings.widgetOnTop !== false} onChange={(e) => void patch({ widgetOnTop: e.target.checked })} /> 顶层
                </label>
                <input type="range" min={0.3} max={1} step={0.05} value={settings.widgetOpacity ?? 1} className="w-20" onChange={(e) => void patch({ widgetOpacity: Number(e.target.value) })} title="透明度" />
              </div>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                className="glass-btn !px-2 !py-0.5 text-2xs"
                onClick={() => void patch({ widgetMode: 'mini', widgetDockEdge: null })}
              >
                收起到 mini
              </button>
              <button
                type="button"
                className="glass-btn !px-2 !py-0.5 text-2xs"
                onClick={() => void patch({ widgetDockEdge: null })}
              >
                清除贴边吸附
              </button>
              <span className="text-2xs text-slate-600">空区挖洞默认开；整窗穿透后需在此关闭</span>
            </div>
          </div>
          {/* 报表限频 */}
          <div className="flex flex-col gap-1.5 border-t border-white/[0.05] pt-2.5">
            <div className="flex items-center justify-between">
              <span className="font-medium text-slate-300">报表省 token</span>
              <div className="flex items-center gap-4 text-slate-500">
                <label className="flex items-center gap-1.5">
                  日报 AI 每日
                  <input type="number" min={1} max={10} className="w-12 rounded border border-[var(--line)] bg-transparent px-1 py-0.5 text-slate-300" value={settings.smartDailyMaxPerDay ?? 2} onChange={(e) => void patch({ smartDailyMaxPerDay: Number(e.target.value) || 1 })} /> 次
                </label>
                <label className="flex items-center gap-1.5">
                  曲线刷新
                  <input type="number" min={1} max={60} className="w-12 rounded border border-[var(--line)] bg-transparent px-1 py-0.5 text-slate-300" value={settings.curveRefreshMin ?? 5} onChange={(e) => void patch({ curveRefreshMin: Number(e.target.value) || 5 })} /> 分钟
                </label>
              </div>
            </div>
          </div>
          {/* 每日首启简报 */}
          <div className="flex flex-col gap-1.5 border-t border-white/[0.05] pt-2.5">
            <div className="flex items-center justify-between">
              <div>
                <div className="font-medium text-slate-300">每日首启简报</div>
                <div className="text-2xs text-slate-600">每天第一次进主窗出现一次，内容块可自选</div>
              </div>
              <Toggle
                checked={settings.briefingEnabled !== false}
                onChange={(v) => void patch({ briefingEnabled: v })}
              />
            </div>
            <div className="flex flex-wrap gap-3 text-xs text-slate-500">
              {(
                [
                  ['yesterday', '昨天活动'],
                  ['today', '今天计划'],
                  ['reminders', '到点提醒']
                ] as const
              ).map(([k, label]) => {
                const blocks = settings.briefingBlocks ?? { yesterday: true, today: true, reminders: true }
                return (
                  <label key={k} className="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={blocks[k]}
                      disabled={settings.briefingEnabled === false}
                      onChange={(e) => void patch({ briefingBlocks: { ...blocks, [k]: e.target.checked } })}
                    />
                    {label}
                  </label>
                )
              })}
            </div>
          </div>
        </div>
      </Section>

      <Section title="外观" icon="sparkles">
        <Row label="强调色主题" desc="全局高亮色，切换立即生效">
          <div className="flex gap-2">
            {(
              [
                ['cyan', '#22D3EE', '青'],
                ['violet', '#A78BFA', '紫'],
                ['green', '#34D399', '绿'],
                ['amber', '#FBBF24', '琥珀'],
                ['ink', '#C2410C', '墨']
              ] as const
            ).map(([id, color, label]) => (
              <button
                key={id}
                className={`pill-btn flex items-center gap-1.5${settings.theme === id ? ' active' : ''}`}
                onClick={() => p({ theme: id })}
              >
                <span className="h-3 w-3 rounded-full" style={{ background: color, boxShadow: `0 0 6px ${color}` }} />
                {label}
              </button>
            ))}
          </div>
        </Row>
        <div className="flex items-center gap-4 py-2.5">
          <div className="min-w-0 flex-1">
            <div className="text-sm text-slate-300">亮暗模式</div>
            <div className="mt-0.5 text-xs text-slate-500">跟随系统时随操作系统自动切换</div>
          </div>
        </div>
        {/* 外观三卡：浅色 / 深色 / 跟随系统（绑定 settings.appearanceMode） */}
        <div className="grid grid-cols-3 gap-3 pb-3 pt-1">
          {(
            [
              ['light', '#ffffff', '浅色', '明亮界面，日间使用'],
              ['dark', '#111114', '深色', '低蓝光，夜间更护眼'],
              ['auto', 'linear-gradient(135deg, #ffffff 50%, #111114 50%)', '跟随系统', '随操作系统亮暗自动切换']
            ] as const
          ).map(([id, swatch, label, desc]) => {
            const active = settings.appearanceMode === id
            return (
              <button
                key={id}
                onClick={() => p({ appearanceMode: id })}
                className="rounded-xl px-3 py-3 text-left transition-all duration-150 hover:scale-[1.02]"
                style={{
                  border: `2px solid ${active ? 'var(--teal)' : 'var(--line)'}`,
                  background: active ? 'var(--surface-2)' : 'transparent',
                  boxShadow: active ? 'var(--glow-t)' : 'var(--shadow-sm)'
                }}
              >
                <span className="flex items-center gap-2">
                  <span className="h-4 w-4 shrink-0 rounded-full border" style={{ background: swatch, borderColor: 'var(--line-strong)' }} />
                  <span className={`text-sm font-medium ${active ? 'text-slate-100' : 'text-slate-300'}`}>{label}</span>
                  <span
                    className="ml-auto h-1.5 w-1.5 shrink-0 rounded-full transition-all"
                    style={{ background: active ? 'var(--teal)' : 'transparent', boxShadow: active ? '0 0 6px var(--teal)' : 'none' }}
                  />
                </span>
                <span className="mt-1 block text-2xs leading-relaxed text-slate-500">{desc}</span>
              </button>
            )
          })}
        </div>
        <Row label="深色底色" desc={settings.appearanceMode === 'light' ? '当前是浅色外观，此项不可用；切到深色后再选底色' : '仅深色（或跟随系统为深）时生效：主窗口 / 侧栏 / 页面底'}>
          <div className={`flex gap-2 ${settings.appearanceMode === 'light' ? 'pointer-events-none opacity-40' : ''}`}>
            {(
              [
                ['void', '深邃黑', '#050505', '#111'],
                ['navy', '深蓝灰', '#0B101B', '#151c24']
              ] as const
            ).map(([id, label, c1, c2]) => {
              const active = (settings.darkTone ?? 'void') === id && settings.appearanceMode !== 'light'
              return (
                <button
                  key={id}
                  type="button"
                  disabled={settings.appearanceMode === 'light'}
                  className="flex items-center gap-2 rounded-xl px-2.5 py-2 text-left transition-all disabled:cursor-not-allowed"
                  style={{
                    border: `2px solid ${active ? 'var(--teal)' : 'var(--line)'}`,
                    background: active ? 'var(--surface-2)' : 'transparent'
                  }}
                  onClick={() => {
                    if (settings.appearanceMode === 'light') return
                    void p({ darkTone: id })
                  }}
                >
                  <span
                    className="h-8 w-8 shrink-0 overflow-hidden rounded-lg border border-white/10"
                    style={{ background: `linear-gradient(145deg, ${c1}, ${c2})` }}
                  />
                  <span className={`text-xs ${active ? 'text-slate-100' : 'text-slate-400'}`}>{label}</span>
                </button>
              )
            })}
          </div>
        </Row>
      </Section>

      {/* Oner 数据同步（能力 + 开关 + 折叠详情） */}
      <IntegrationSection
        title="Oner 数据同步"
        icon="refresh"
        description="桌搭可以与 Oner 备忘同步工时数据，实现跨设备效率数据流转。开启后按计划间隔自动拉取待办。"
        enabled={settings.onerAutoSyncMin > 0}
        onToggle={(v) => p({ onerAutoSyncMin: v ? Math.max(5, settings.onerAutoSyncMin || 30) : 0 })}
      >
        <Row label="接口地址" desc="GET {endpoint}/plans 拉取，PATCH 回写状态">
          <TextSetting value={settings.onerEndpoint} placeholder="https://oner.example.com" onCommit={(v) => p({ onerEndpoint: v })} />
        </Row>
        <Row label="Token" desc="Bearer 鉴权">
          <TextSetting password value={settings.onerToken} onCommit={(v) => p({ onerToken: v })} />
        </Row>
        <Row label="自动同步间隔">
          <NumberSetting value={settings.onerAutoSyncMin} min={5} max={1440} suffix="分钟" onCommit={(v) => p({ onerAutoSyncMin: v })} />
        </Row>
        <Row label="手动同步">
          <button className="glass-btn primary" disabled={syncState === 'syncing'} onClick={() => void sync()}>
            <Icon name="refresh" size={13} className={syncState === 'syncing' ? 'animate-spin' : ''} />
            {syncState === 'syncing' ? '同步中…' : syncState === 'ok' ? '已同步 ✓' : syncState === 'fail' ? '同步失败' : '立即同步'}
          </button>
        </Row>
      </IntegrationSection>

      {/* 9. 本地集成（能力 + 开关 + 折叠详情） */}
      <IntegrationSection
        title="本地集成"
        icon="zap"
        description="WorkOn 可将实时状态广播给其他本地工具（如桌搭、外部脚本），支持 WebSocket 广播与 state.json 快照输出。"
        enabled={settings.wsEnabled}
        onToggle={(v) => p({ wsEnabled: v })}
      >
        <Row label="WS 端口" desc="仅监听 127.0.0.1；连接必须携带下方访问令牌，桌面状态含窗口标题，请只接入可信工具">
          <NumberSetting value={settings.wsPort} min={1024} max={65535} onCommit={(v) => p({ wsPort: v })} />
        </Row>
        <Row label="访问令牌" desc={`连接地址：ws://127.0.0.1:${settings.wsPort}?token=<令牌>（也支持 Authorization: Bearer）`}>
          <div className="flex items-center gap-1.5">
            <code className="max-w-[180px] truncate rounded bg-black/25 px-2 py-1 text-2xs text-slate-400" title={settings.wsToken}>
              {settings.wsToken || '未生成'}
            </code>
            <button
              className="glass-btn !px-2.5 !py-1 !text-xs"
              onClick={() => {
                void window.api?.writeClipboard?.(settings.wsToken).then(() => {
                  setIntegrationTokenCopied(true)
                  window.setTimeout(() => setIntegrationTokenCopied(false), 1500)
                })
              }}
            >
              {integrationTokenCopied ? '已复制' : '复制'}
            </button>
          </div>
        </Row>
        <Row label="写 state.json 快照" desc="供外部程序（如桌搭）读取；关闭后不再更新快照文件">
          <Toggle checked={settings.stateSnapshot} onChange={(v) => p({ stateSnapshot: v })} />
        </Row>
      </IntegrationSection>

      {/* 10. 系统 */}
      {/* 节点模式（P0）：外部电脑接入 */}
      <Section title="外部节点" icon="monitor">
        <Row label="允许局域网接入" desc="关闭时仅本机可连接（适合 SSH 隧道）；开启后同一网段的电脑可用配对码接入。公共网络请勿开启。">
          <Toggle checked={settings.nodeLanEnabled} onChange={(v) => p({ nodeLanEnabled: v })} />
        </Row>
        <Row label="接入另一台电脑" desc="在另一台电脑运行 WorkOn 节点，用配对码出站连回本机。新节点默认只读，执行权限需手动授予。">
          <button
            className="glass-btn primary !px-3 !py-1 !text-xs"
            onClick={() => void window.api?.createNodePairing?.().then((x) => setPairing(x as typeof pairing))}
          >
            {pairing ? `重新生成配对码` : '生成配对码'}
          </button>
        </Row>
        {pairing ? (
          <div className="py-2 text-xs leading-relaxed text-slate-400">
            <div className="text-neon-cyan">配对码 {pairing.code} · 5 分钟内有效</div>
            <div className="mt-1.5 text-slate-500">在节点电脑执行（Node ≥ 22；更早版本先 npm i ws）：</div>
            <code className="mt-1 block break-all rounded-lg bg-black/30 px-2 py-1.5 text-2xs text-slate-300">
              node tools/workon-node/index.js --server ws://
              {pairing.addresses.find((a) => a !== '127.0.0.1') ?? '127.0.0.1'}:{pairing.port} --code {pairing.code}
            </code>
              {(pairing.addresses.length > 2 || !settings.nodeLanEnabled) ? (
                <div className="mt-1 text-slate-600">
                  {settings.nodeLanEnabled
                    ? `本机地址：${pairing.addresses.join(' / ')}（选与节点同网段的）`
                    : '当前仅监听 127.0.0.1；跨电脑直连前请先开启“允许局域网接入”，或使用 SSH 隧道转发。'}
                </div>
              ) : null}
          </div>
        ) : null}
        {nodes.length === 0 ? (
          <div className="py-2 text-xs text-slate-500">还没有已配对的节点。</div>
        ) : (
          nodes.map((n) => (
            <Row
              key={n.id}
              label={`${n.label}${n.online ? ' · 在线' : ' · 离线'}`}
              desc={`${n.os}/${n.arch} · 当前授权：${n.authLevel === 'exec' ? '执行作业（高风险）' : n.authLevel === 'write' ? '读写文件' : '只读'} · 最近心跳 ${new Date(n.lastSeen).toLocaleString()}`}
            >
              <div className="flex items-center gap-1.5">
                <select
                  className="glass-input !w-auto !px-2 !py-1 !text-xs"
                  value={n.authLevel}
                  title="执行权限允许该节点接收并运行作业，请仅授予可信设备"
                  onChange={(e) => void window.api?.setNodeAuthLevel?.(n.id, e.target.value as 'read' | 'write' | 'exec')}
                >
                  <option value="read">只读</option>
                  <option value="write">读写</option>
                  <option value="exec">执行作业</option>
                </select>
                <button className="glass-btn danger !px-2.5 !py-1 !text-xs" onClick={() => void window.api?.revokeNode?.(n.id)}>
                  移除
                </button>
              </div>
            </Row>
          ))
        )}
      </Section>

      <Section title="系统" icon="settings">
        <Row label="开机自启">
          <Toggle checked={settings.launchAtLogin} onChange={(v) => p({ launchAtLogin: v })} />
        </Row>
        <Row label="欢迎界面" desc="启动时显示欢迎动画（约 8 秒）。关闭后直接进入主界面，启动更快">
          <Toggle checked={settings.showSplash} onChange={(v) => p({ showSplash: v })} />
        </Row>
        <Row label="动效" desc="开启保留过渡与动画；关闭后全局禁用，界面更省资源、切换更直接">
          <Toggle checked={settings.animationsEnabled} onChange={(v) => p({ animationsEnabled: v })} />
        </Row>
        <Row label="开发者选项" desc="识别引擎、行为探针、性能面板、数据导出等调试项；日常使用保持关闭，默认配置已是最优">
          <Toggle checked={settings.devMode} onChange={(v) => p({ devMode: v })} />
        </Row>
        {settings.devMode ? (
        <Row label="识别引擎" desc="纯规则=不用小模型；影子=规则出状态、小模型只记账（推荐）；模型优先=模型高置信时接管状态">
          <div className="flex items-center gap-1.5">
            {(['rules', 'shadow', 'model_first'] as const).map((m) => (
              <button
                key={m}
                className={`glass-btn !px-2.5 !py-1 !text-xs ${settings.recognitionMode === m ? 'primary' : ''}`}
                onClick={() => p({ recognitionMode: m })}
              >
                {m === 'rules' ? '纯规则' : m === 'shadow' ? '影子' : '模型优先'}
              </button>
            ))}
          </div>
        </Row>
        ) : null}
        {settings.devMode ? (
        <Row label="行为探针" desc="全局键鼠聚合计数（只记次数与快捷键组合，不记录任何键入内容），供小模型识别真实行为。关闭后识别回退占位特征">
          <Toggle checked={settings.inputProbeEnabled} onChange={(v) => p({ inputProbeEnabled: v })} />
        </Row>
        ) : null}
        {settings.devMode ? <PerfPanel /> : null}
        {settings.devMode ? (
          <Row label="OCR 数据集（开发者）" desc="本地导出截图/结构化数据，或批量 OCR 生成标注集（数据不出本机）">
            <div className="flex items-center gap-2">
              <button className="glass-btn !px-2.5 !py-1 !text-xs" onClick={() => void exportOcr()} title="导出结构化快照 + 截屏清单">
                <Icon name="folder" size={12} /> 导出数据
              </button>
              <button className="glass-btn !px-2.5 !py-1 !text-xs" onClick={() => void batchOcr()} title="对全部截屏批量 RapidOCR 生成标注集">
                <Icon name="scan" size={12} /> 批量 OCR 标注
              </button>
              <button className="glass-btn !px-2.5 !py-1 !text-xs" onClick={() => void exportPrompts()} title="导出 AI 提示词/规则集，用于训练本地小模型">
                <Icon name="brain" size={12} /> 导出提示词集
              </button>
            </div>
            {devOcrNote ? <div className="anim-fade-in mt-1 text-xs text-neon-green">{devOcrNote}</div> : null}
          </Row>
        ) : null}
      </Section>

      {/* v3.2 天气 */}
      <Section title="天气" icon="activity">
        <Row label="和风 API Key" desc="和风天气密钥，在 console.qweather.com 申请，仅存本地">
          <TextSetting password value={settings.weatherApiKey ?? ''} placeholder="和风天气 Key" onCommit={(v) => p({ weatherApiKey: v })} />
        </Row>
        <Row label="和风 API Host" desc="控制台设置页的专属域名，形如 xxxxx.qweatherapi.com">
          <TextSetting value={settings.weatherApiHost ?? ''} placeholder="xxxxx.qweatherapi.com" onCommit={(v) => p({ weatherApiHost: v })} />
        </Row>
        <Row label="显示时间范围" desc="右上角天气图标展示未来几小时的趋势，有雨时优先显示降雨">
          <div className="flex gap-1">
            {[3, 6, 12].map((h) => (
              <button
                key={h}
                onClick={() => p({ weatherHours: h })}
                className={`rounded-md px-2.5 py-1 text-xs transition-colors ${(settings.weatherHours ?? 3) === h ? 'bg-neon-cyan/20 text-neon-cyan' : 'bg-white/[0.05] text-slate-400 hover:bg-white/[0.1]'}`}
              >
                {h}h
              </button>
            ))}
          </div>
        </Row>
      </Section>

      {/* v3.0 文件夹 ingestion */}
      <Section title="工作文件夹" icon="folder">
        <p className="mb-3 text-xs text-slate-500">
          添加工作目录后，其中的 随手记(.md) / 会议纪要 / 数据表(.csv) 将自动融入日报周报生成。
        </p>
        <WatchedFolders />
      </Section>

      {introOpen && (
        <ModalShell open onClose={() => setIntroOpen(false)} bare>
          <div className="glass-card anim-scale-in w-[460px] max-h-[70vh] overflow-auto" style={{ background: 'var(--bg-deep)', borderRadius: 'var(--r-lg)', boxShadow: 'var(--shadow-lg)' }}>
            <h3 className="mb-4 text-xl font-semibold tracking-tight text-slate-100">WorkOn 功能介绍</h3>
            <div className="space-y-4 text-sm leading-relaxed text-slate-300">
              <p><span className="font-semibold text-slate-100">WorkOn</span> = 看得见的专注，有人陪你把一天过明白。</p>
              <div className="space-y-2">
                {[
                  ['今天', '每日全景', '结论 + 时间轴 + 一分钟校对'],
                  ['计划', '从想法到执行', '手动新建 + 会议纪要一键导入'],
                  ['回顾', '日报 / 周报 / 知识沉淀', '五维评分 + 实际活动记录'],
                  ['日历', '注意力热度', '热力图 + 日/周视图'],
                  ['更多', '主线 / 问答 / 画像 / 隐私', '低频能力收在二级入口']
                ].map(([tag, title, desc]) => (
                  <div key={title} className="flex gap-2">
                    <span className="shrink-0 rounded px-1.5 py-0.5 text-2xs text-slate-500" style={{ background: 'var(--surface-2)' }}>{tag}</span>
                    <div>
                      <span className="font-medium text-slate-200">{title}</span>
                      <br />
                      <span className="text-xs text-slate-500">{desc}</span>
                    </div>
                  </div>
                ))}
              </div>
              <div className="border-t pt-3 text-xs text-slate-500" style={{ borderColor: 'var(--line)' }}>
                <p>数据隐私：只分析窗口标题与应用名称，不触碰文件内容或私密信息。注意力评分完全本地计算，AI 可选开启。</p>
              </div>
            </div>
            <div className="mt-4 flex justify-end">
              <button className="glass-btn primary" onClick={() => setIntroOpen(false)}>知道了</button>
            </div>
          </div>
        </ModalShell>
      )}
    </div>
  )
}

/* ── 忙时轻档：后台节奏实时面板（人话） ── */
interface PaceRow { key: string; label: string; human: string }
interface LoadStatusRow { cpuPercent: number; memPercent: number; pressure: 'normal' | 'high'; engaged: boolean; enabled: boolean; paces: PaceRow[] }

function LoadPaceCard() {
  const [st, setSt] = useState<LoadStatusRow | null>(null)
  useEffect(() => {
    let alive = true
    const pull = (): void => {
      void window.api
        ?.getLoadStatus?.()
        .then((s) => { if (alive) setSt(s as LoadStatusRow) })
        .catch(() => undefined)
    }
    pull()
    const t2 = window.setInterval(pull, 3000)
    return () => { alive = false; window.clearInterval(t2) }
  }, [])
  if (!st) return null
  const mood = st.engaged
    ? { text: '电脑有点忙 · 轻档运行中', cls: 'text-amber-400' }
    : st.cpuPercent >= 60 || st.memPercent >= 80
      ? { text: '电脑有点忙，准备进入轻档…', cls: 'text-amber-300/80' }
      : { text: '电脑很顺畅', cls: 'text-[var(--teal)]' }
  return (
    <div className="px-4 py-3">
      <div className={`mb-1.5 text-xs font-medium ${mood.cls}`}>
        {mood.text}（CPU {st.cpuPercent}% · 内存 {st.memPercent}%）
      </div>
      <div className="flex flex-col gap-0.5">
        {st.paces.map((row) => (
          <div key={row.key} className="flex items-center justify-between text-xs">
            <span className="text-slate-500">{row.label}</span>
            <span className="tabular-nums text-slate-300">{row.human}</span>
          </div>
        ))}
      </div>
      {!st.enabled ? <div className="mt-1 text-2xs text-slate-600">忙时轻档已关闭，WorkOn 会一直保持全速</div> : null}
    </div>
  )
}
