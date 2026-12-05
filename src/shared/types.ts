/**
 * WorkOn 共享类型定义（主进程 / 渲染进程 / 预加载桥 / 外部集成协议共用）
 * 依据：PRD.md 第5节数据模型
 */

import type { Perspective } from './perspective'

// ───────────────────────── 工作状态 ─────────────────────────

/** 专注链路状态（v2 链路思维，悬浮窗/首页消费） */
export interface FocusChainState {
  active: boolean
  startTs: number
  sec: number
  apps: { app: string; sec: number }[]
  interruptionsToday: number
  longestChainSecToday: number
  chainsToday: number
}

// ───────────────────────── MotionLab 自动化（v7） ─────────────────────────

export interface AutomationAction {
  kind: 'genReport' | 'petCelebrate' | 'notify' | 'addTodo' | 'exportReport' | 'runWorkflow' | 'renderDeliverable'
  /** notify 文案 / addTodo 待办标题 / petCelebrate 台词 */
  text?: string
  /** exportReport / renderDeliverable 的输出格式 */
  format?: 'md' | 'html' | 'pdf' | 'png'
  /** exportReport 模板 */
  template?: 'brief' | 'report' | 'deck' | 'poster'
  /** runWorkflow：工作流 id */
  workflowId?: string
  /** renderDeliverable：已审批任务 id（不允许运行时新建草案） */
  approvedSpecId?: string
}

export interface AutomationTrigger {
  kind: 'daily' | 'appSwitch' | 'focusReached' | 'weekly'
  /** daily：HH:MM */
  time?: string
  /** appSwitch：目标应用（appName 包含匹配） */
  app?: string
  /** weekly：每周几触发（1=周一） */
  weekday?: number
  /** focusReached：连续专注小时数阈值 */
  focusHours?: number
  /** 仅工作日（周一至五） */
  workdayOnly?: boolean
}

export interface AutomationRule {
  id: string
  name: string
  enabled: boolean
  trigger: AutomationTrigger
  /** 附加条件：今日专注 ≥Nh（不填不检查） */
  minFocusHours?: number
  actions: AutomationAction[]
  /** 运行态：同触发键冷却 */
  lastFiredKey?: string
  lastFiredTs?: number
}


/** 13 种工作态 */
export type WorkState =
  | 'focus' // 专注
  | 'slack' // 摸鱼
  | 'writing' // 写文档
  | 'coding' // 编程
  | 'aiqa' // AI 问答
  | 'aidev' // AI 开发
  | 'meeting' // 会议
  | 'idle' // 空闲
  | 'break' // 休息
  | 'away' // 离开
  | 'relax' // 放松（媒体粘性）
  | 'lunch' // 午休
  | 'remote' // 远程协作
  | 'other' // 其他：未识别/无法判定的诚实态（不假装专注）

export interface WorkStateMeta {
  label: string
  color: string
  emoji: string
}

// ───────────────────────── 采集与轨迹 ─────────────────────────

/** 每条前台采样，落库为原始轨迹 */
export interface ActivityRecord {
  id?: number
  ts: number // 采样时间戳
  app: string // 进程名（devenv.exe → 友好名另算）
  appName?: string // 友好名（VSCode / WeChat / Chrome…）
  title: string // 窗口标题
  state: WorkState
  screen: number // 屏幕索引
  startTs: number // 段起始时间戳（段变化才刷新）
  active: boolean // 是否激活窗（鼠标下的窗口；时间轴主记录）
  idleSec?: number // 系统空闲秒数
}

/** 前台窗口信息（winInfo P/Invoke 返回） */
export interface ForegroundWindowInfo {
  app: string // 进程文件名
  title: string
  x: number
  y: number
  width: number
  height: number
  screen: number // 反查得到所在屏幕索引
  exePath?: string // 进程完整路径（提取图标/主题色用）
}

/** UIAutomation 焦点元素信息（深度模式） */
export interface UIElementInfo {
  name: string          // 元素名称
  controlType: string   // 控件类型（如 Button, Edit, List）
  className: string     // WPF/Win32 类名
  automationId: string  // 自动化 ID
  value: string         // 当前值（文本框内容等）
  selectedText: string  // 选中文本
  docLength: number     // 焦点文档/编辑框全文长度（识别特征用，截断上限 20000）
  processId: number     // 所属进程 ID
  isFocused: boolean    // 是否当前焦点
}

/** UIAutomation UI 树节点（精简版） */
export interface UITreeNode {
  name: string
  controlType: string
  automationId: string
  value?: string
  children?: UITreeNode[]
}

/** 合并轨迹片段（墙钟） */
export interface TrailSegment {
  id?: string // s${startTs} 派生，富化结果关联用（v2.8）
  startTs: number
  endTs: number
  durationMin: number
  mainState: WorkState // 主屏主导态
  auxState: WorkState | null // 副屏主导态（无副屏并行时为 null）
  mainApp: string
  auxApp: string | null
  mainTitle?: string // 主屏代表记录的窗口标题（v2.8 富化用）
  auxTitle?: string // 副屏代表记录的窗口标题（v2.8 富化用）
  screens: number[] // 本片段涉及的屏幕索引
  /** 短切换（<30s 停留）：只是瞄了一眼/路过，不算有效作业段 */
  glance?: boolean
  /** v3.0 操作痕迹：OCR 识别的具体操作（如 "VSCode 编辑 monitor.ts"） */
  operation?: string
  /** 推断的微观活动标签（如 "写码"、"调试"） */
  microActivity?: string | null
  /** 关联的计划 ID（拖拽分配） */
  planId?: string
}

/** 双屏合并轨迹 */
export interface MergedTrail {
  date: string // YYYY-MM-DD
  totalMin: number // 墙钟总分钟（并行屏只计一次）
  dualMin: number // 双屏并行分钟
  dualRatio: number // 双屏并行占比 0-1
  screenMinutes: Record<number, number> // 各屏独立占用分钟（可 > totalMin）
  mainState: WorkState // 主屏主导态
  auxTopState: WorkState | null // 副屏主导态
  dualWorkSlackMin: number // "主工作+副摸鱼"并行分钟
  glanceMin: number // 短切换（<30s 停留）分钟，非有效作业
  segments: TrailSegment[]
  stateMinutes: Record<WorkState, number> // 各状态墙钟分钟（不含短切换）
}

// ───────────────────────── 日历 / 计划 ─────────────────────────

export type EntrySource = 'manual' | 'monitor' | 'import' | 'ai'

export interface TimeEntry {
  id: string
  date: string // YYYY-MM-DD
  startMin: number // 当日分钟 0-1440
  endMin: number
  title: string
  state?: WorkState
  source: EntrySource
  ts: number
}

export type PlanStatus = 'planned' | 'in_progress' | 'partial' | 'done' | 'delayed' | 'cancelled'
export type PlanType = 'reminder' | 'phase' | 'task' | 'burst'
export type PlanSource = 'manual' | 'oner' | 'import' | 'qa-confirm' | 'session' | 'goal' | 'intel' | 'knowledge' | 'watch'
export type PlanCategory = string // 内置分类 id（ai-dev/work-customer/leader/personal/other）或自定义分类 id

export interface PlanItem {
  id: string
  date: string
  title: string
  category: PlanCategory
  startMin?: number
  endMin?: number
  durationMin?: number
  status: PlanStatus
  source: PlanSource
  /** 计划类型：reminder=提醒(里程碑) / phase=持续工作(默认) / task=待办 */
  planType?: PlanType
  /** 会话派生（devSession 自动记录的机动片段） */
  sessionDerived?: boolean
  linkedProjectId?: string
  /** reminder 是否已触发（触发一次后不再重复弹通知） */
  fired?: boolean
  /** 完成比例 0-1（拖动设置；1=完成） */
  completionRatio?: number
  /** 延期目标日期与原因 */
  delayToDate?: string
  delayReason?: string
  /** 是否来自问答确认（浏览器行为确认 / 手动确认） */
  confirmedFromQA?: boolean
  archived?: boolean // 已归档：不再出现在计划列表/统计，只在确认归档区可查
  confirmContext?: string
  browserDerived?: boolean
  extId?: string // oner 外部 id（增量去重依据）
  note?: string
  ts: number
  /** 关联项目（项目 AI 开发管理）：该计划归入哪个项目 */
  projectId?: string
  /** 关联到项目的具体任务（二级关联） */
  projectTaskId?: string
  /** 子待办父级（粘贴分拣 / AI 拆解生成子待办）；桌面待办窗会挂在父项下 */
  parentPlanId?: string
  /** 完成时刻（毫秒）：转入 done 时写入，同步给 Oner */
  completedAt?: number
  /** 跨日顺延标记：今日视图收纳近几日未完成项时附带（计算字段，不落库） */
  carried?: boolean
  carriedFrom?: string
}

/** 计划分类（内置不可删 + 用户自定义） */
export interface CustomCategory {
  id: string
  label: string
  color: string
  emoji: string
  stateHints?: string[] // 关联工作状态（planVsActual 匹配用）
  isBuiltIn: boolean
  ts: number
}

/* ── 项目 AI 开发管理（跨天项目 + 任务 + 开发时间归类） ── */

export type ProjectStatus = 'active' | 'paused' | 'done' | 'archived'
export type ProjectTaskStatus = 'todo' | 'in_progress' | 'done' | 'blocked'

/** 项目：跨多天的开发目标容器 */
export interface Project {
  id: string
  name: string
  status: ProjectStatus
  priority: 'low' | 'medium' | 'high'
  goal?: string      // 目标/需求描述
  color?: string
  deadline?: string  // 上线目标日（YYYY-MM-DD）：「距上线终点」刻度
  /** 工作域（词汇包标签）：dev/ops/impl/ai_dev/exam/finance/startup/office/creative 或自定义；空=跟随主角色 */
  domain?: string
  /** 属性袋（v7.1）：自由维度，每个项目各长各的样（预算/客户/章节/工序…）。有数据才渲染 */
  attrs?: Record<string, string | number>
  /** 属性卡顺序（可拖动小卡排序持久化） */
  attrOrder?: string[]
  /** 项目内过程笔记分类（手建 + 识别确认后写入） */
  noteCategories?: ProcessNoteCategory[]
  createdAt: number
  updatedAt: number
}

/** 项目过程笔记分类 */
export interface ProcessNoteCategory {
  id: string
  name: string
  createdAt: number
}

/** 项目下的开发任务（AI 可拆解生成 / 手动创建） */
export interface ProjectTask {
  id: string
  projectId: string
  title: string
  status: ProjectTaskStatus
  priority: 'low' | 'medium' | 'high'
  estMin?: number     // 预估工时（分钟）
  actualMin?: number  // 实际投入（分钟，自动累计）
  tags?: string[]     // 关联标签/技术栈
  isMilestone?: boolean // 里程碑：粗颗粒节点（按项目类型模板生成），进度轨上以菱形呈现
  note?: string
  aiGenerated?: boolean
  sort: number
  createdAt: number
  updatedAt: number
}

/** 开发时间归类：把某时段/某应用归入某项目（手动归类） */
export interface ProjectTimeLink {
  id: string
  projectId: string
  date: string
  app: string        // 关联的应用（进程名小写）
  min: number        // 该应用当日时长归入此项目
  source: 'manual' | 'auto'
  ts: number
}


/** AI 分类推断结果（独立存储，不污染热轨迹；仅展示用） */
export interface CategoryInference {
  id: string            // `${date}:${segId}` 去重键
  date: string
  segId: string
  app: string
  title: string
  category: WorkState   // AI 推断主态（仅展示，不参与评分/链路）
  microActivity: string | null
  confidence: number    // 0-1
  ts: number
}

/** 时间轴段 → 计划 拖拽关联（持久化，重启后保持） */
export interface SegmentPlanLink {
  id: string            // `${date}:${segStartTs}:${app}` 去重键
  date: string
  segStartTs: number
  app?: string // 应用维度（双屏同刻段不误伤）
  planId: string
  ts: number
}

export interface UserHabits {
  lunchTime?: string // 如 "12:00-13:00"
  meetingTimes?: string[] // 如 ["10:00", "14:30"]
  preferredWorkHours?: string // 如 "9:00 / 14:00 / 20:00"
  commonBreakApps?: string[] // 休息时常用的应用名
  workStyle?: string // 如 "双屏并行型"、"连续专注型"
  dailyAverageWorkMin?: number
  dailyAverageSlackMin?: number
  lastUpdated: number
}

/** 计划完成/延期预测 */
export interface PlanForecast {
  planId: string
  completionProb: number // 0-100
  delayProb: number // 0-100
  factors: ForecastFactor[]
  recommendation: string
  estimatedEndMin?: number
}

export interface ForecastFactor {
  label: string
  impact: 'positive' | 'negative' | 'neutral'
  detail: string
}

/** 计划 vs 实际 */
export interface PlanVsActualItem {
  plan: PlanItem
  coveredMin: number // 被实际工作覆盖的分钟
  matched: boolean
}
export interface PlanVsActual {
  date: string
  plannedMin: number
  actualWorkMin: number // 墙钟，不重复计并行屏
  achievement: number // 0-100 封顶
  matchedCount: number
  deviationMin: number
  items: PlanVsActualItem[]
}

// ───────────────────────── AI 画像 / 反馈 ─────────────────────────

export interface DualScreenProfile {
  isRegularDual: boolean // 是否常态双屏
  mainWork: string // 主屏工作描述
  auxActivity: string // 副屏活动描述
  workSlackRatio: number // 主工作+副摸鱼占比 0-1
  slackWithAiDev: boolean // 摸鱼时做 AI 开发特征
}

export interface UserProfile {
  focusScore: number // 0-100
  efficiencyScore: number // 0-100
  topCategories: string[] // 高频类别
  bestHours: number[] // 高效时段（小时）
  distractingApps: string[] // 易分心应用
  strengths: string[]
  risks: string[]
  dualScreen: DualScreenProfile
}

export interface UserAnalysis {
  id: string
  date: string
  profile: UserProfile
  daily: string // 当日小结
  patterns: string[] // 规律
  questions: string[] // 轻问诊候选
  suggestions: string[] // 可执行建议
  source: 'llm' | 'rule'
  ts: number
}

export interface UserFeedback {
  id: string
  ctx: string // 情境 key（如 dual-aidev-relax）
  question: string
  answer: 'yes' | 'no'
  ts: number
  /** 确认后关联的计划项 ID（问答维护计划用） */
  planItemId?: string
  /** 浏览器来源信息（浏览器行为确认的区分标记） */
  browserInfo?: {
    app: string
    title: string
    url?: string
  }
}

export interface QAMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  ts: number
}

// ───────────────────────── 纠错 / 备忘 / 用量 ─────────────────────────

export interface ActivityCorrection {
  id: string
  date: string
  startMin: number
  endMin: number
  screen: number
  app?: string
  title?: string
  state?: WorkState
  ts: number
}

/** 常驻纠偏规则：宁漏勿误，三个条件全满足才命中 */
export interface CorrectionRule {
  id: string
  screen: number
  matchApp: string
  matchTitleContains: string
  setApp?: string
  setState?: WorkState
  /** 多条命中时的优先级（大者优先），默认 0 */
  weight?: number
  enabled: boolean
  /** 命中统计（引擎命中时自动写回） */
  hitCount?: number
  lastHitAt?: number
  /** 连续 3 次命中后自动确认生效（用户可据此判断规则已稳定工作） */
  confirmed?: boolean
  ts: number
}

export interface MemoRecord {
  id: string
  text: string
  source: 'import' | 'manual' | 'pet' | 'ai-tool'
  ts: number
  /** 已沉淀进本地知识库的时间；有值则 knowledge 页可见对应条目 */
  sedimentedAt?: number
  /** 沉淀后对应的 KnowledgeItem.id */
  knowledgeId?: string
}

/** 知识库条目与结构化实体的关联（项目 / 计划 / 备忘等） */
export type KnowledgeLinkType = 'project' | 'plan' | 'memo' | 'task' | 'workflow'

export interface KnowledgeLink {
  type: KnowledgeLinkType
  id: string
  title?: string
}

/**
 * 本地知识库条目（先落盘，后续再同步外部知识库产品）。
 * kind 仅内部兼容保留，界面不再区分「结构/非结构」——用户看到的就是一条笔记。
 */
export interface KnowledgeItem {
  id: string
  title: string
  body: string
  /** @deprecated 界面不再展示；入库默认 unstructured */
  kind: 'unstructured' | 'structured'
  source: 'manual' | 'memo' | 'import' | 'ai-tool' | 'pet' | 'upload' | 'paste' | 'process' | 'workflow' | 'qa' | 'watch'
  links: KnowledgeLink[]
  tags: string[]
  /** 来源文件名（上传/截图时可选） */
  fileName?: string
  /** 过程笔记分类（项目内） */
  categoryId?: string
  categoryName?: string
  /** process = 过程案卷（合并沉淀）；普通笔记可不填 */
  dossierKind?: 'note' | 'process'
  /** 沉淀时间（从备忘/粘贴进入知识库） */
  sedimentedAt: number
  ts: number
  /** 预留：同步到外部知识库产品的时间 */
  syncedAt?: number | null
}

/** 过程草稿中的一条旁记 */
export interface ProcessDraftNote {
  id: string
  text: string
  categoryId?: string
  categoryName?: string
  source: 'manual' | 'paste' | 'ai'
  ts: number
}

/** 过程草稿中的 AI 问答片段 */
export interface ProcessDraftAiSnippet {
  id: string
  question: string
  answer: string
  ts: number
}

/**
 * 当日/当前过程草稿：操作输入 + 旁记 + AI 细节，确认后合并成知识库过程案卷。
 */
export interface ProcessDraft {
  id: string
  date: string
  startedAt: number
  updatedAt: number
  apps: string[]
  windowTitles: string[]
  pathHints: string[]
  projectId?: string | null
  projectName?: string
  planId?: string | null
  notes: ProcessDraftNote[]
  aiSnippets: ProcessDraftAiSnippet[]
  /** 已确认沉淀对应的 KnowledgeItem.id */
  sedimentedKnowledgeId?: string
  closedAt?: number
}

export interface ScreenshotRecord {
  id: string
  ts: number
  path: string
  ocrText?: string
}

export interface UsageStat {
  id: string
  date: string
  model: string
  tokens: number
  qaCount: number
  costUsd: number
}

// ───────────────────────── 实时状态 / 集成协议 ─────────────────────────

/** 每屏实时状态 */
export interface ScreenPresence {
  screen: number
  state: WorkState
  app: string
  appName: string
  title: string
  sinceTs: number
  active?: boolean // 是否激活屏
  stickyRelax: boolean // 媒体粘性
}

/** presence 引擎输出的整体状态 */
export interface PresenceSnapshot {
  ts: number
  state: WorkState // 整体主导态
  focusLevel: number // 0-100
  context: string // 如 dual-aidev-relax
  screens: ScreenPresence[]
  mainScreen: number
  continuousSlackSec: number // 持续摸鱼秒数
  continuousFocusSec: number
  idleSec: number
  /** 当前活动关联的计划标题（拖拽归类/会话归属） */
  planTitle?: string | null
  /** 当前活动归属的项目名 */
  projectName?: string | null
  ocrContext?: string // 深度模式 OCR 识别的屏幕内容摘要
  uiaContext?: string // 深度模式 UIAutomation 焦点元素摘要
  /** 主屏前台窗口矩形（桌宠窗口本地坐标；桌宠漫游避让用，60s 无更新自动失效） */
  winRect?: { x: number; y: number; width: number; height: number }
}

/** PAD 情感 */
export interface PADEmotion {
  pleasure: number // -1..1
  arousal: number // -1..1
  dominance: number // -1..1
}

/**
 * 桌宠动作意图（业务发标签，渲染查表播 clip）
 * WorkState→空间态仍是底噪；intent 为短时打断（庆祝/提醒等）
 */
export type PetIntent =
  | 'idle'
  | 'focus'
  | 'slack'
  | 'rest'
  | 'away'
  | 'overworked'
  | 'celebrate'
  | 'nudge'
  | 'chat_open'
  | 'block'
  | 'offwork'
  | 'overtime'
  | 'meeting'

/** 桌宠状态（WS 协议 / pet 窗口共享） */
export interface PetState {
  workState: WorkState
  emotion: PADEmotion
  energy: number // 0-1
  intimacy: number // 关系亲密度等级 1-5
  message: string | null // 气泡消息
  characterId: string // 当前角色
  visible: boolean
  /** 动作意图；配合 intentAt 触发一次性播放 */
  intent?: PetIntent | null
  /** 意图发出时间戳；变化时桌宠重播，同 intent 可连发 */
  intentAt?: number
}

/** 对外广播的实时桌面状态 */
export interface DesktopState {
  ts: number
  presence: PresenceSnapshot
  pet: PetState
  todayMin: number
  planAchievement: number | null
}

/** WS 双向回写消息 */
export type WsInboundMessage =
  | { type: 'pet'; patch: Partial<PetState> }
  | { type: 'memo'; text: string }
  | { type: 'ping' }

// ───────────────────────── 注意力评分（v2.6） ─────────────────────────

/** 用户类型（六类分群；权重与默认目标见 shared/attention.ts USER_TYPE_META） */
export type UserType = 'office_worker' | 'exam_candidate' | 'freelancer' | 'student' | 'creator' | 'entrepreneur' | 'developer'

/** 评分等级（950/900/800/700/600/500 分档，见 v2.6 §2.3） */
export type ScoreGrade = 'S+' | 'S' | 'A' | 'B' | 'C' | 'D' | 'F'

/** 单日注意力评分（每日结算产物，数据结构照 v2.6 §5.1） */
export interface AttentionScore {
  date: string // YYYY-MM-DD
  userType: UserType
  /** 五维原始分数，各 0-100 */
  dimensions: { depth: number; sustain: number; resist: number; rhythm: number; recover: number }
  /** 五维原始信号（16 项，AI 洞察分析用） */
  rawSignals: {
    deepFocusTotalMin: number // 深度专注总时长（分钟）
    deepFocusMaxStreak: number // 最长连续深度时段（分钟）
    deepFocusCount: number // 深度时段次数
    effectiveWorkMin: number // 有效工作时长（分钟）
    targetWorkMin: number // 目标工作时长（分钟）
    distractionCount: number // 分心次数
    distractionAvgMin: number // 单次摸鱼平均时长（分钟）
    recoveryAvgMin: number // 分心后恢复时间（分钟）
    socialDistractionRatio: number // 社交媒体分心占比 0-1
    pomodoroCompleted: number // 番茄钟完成数
    pomodoroTarget: number // 目标番茄钟数
    rhythmStability: number // 周期稳定性 0-1
    restQuality: number // 休息合理性 0-1
    recoveryAfterBreak: number // 午休后提升 0-1
    fatigue3hDecay: number // 3h 衰减率 0-1
    weeklyVariance: number // 周波动 0-1
  }
  weightedScore: number // 加权后 0-100
  finalScore: number // 含附加分 0-1000
  grade: ScoreGrade
  /** 附加分明细 */
  bonus: {
    streakDays: number // 连续打卡天数
    streakBonus: number // 连续打卡加分
    planAchievement: number // 计划达成率 0-1
    planBonus: number // 计划达成加分
    milestoneBonus: number // 里程碑加分（预留，当前恒 0）
  }
  vsYesterday: number // 与昨日差值
  vsLastWeekAvg: number // 与上周均值差值
  ts: number
}

/** 成就徽章（定义见 shared/achievements.ts，解锁判定在 main 进程执行） */
export interface Achievement {
  id: string
  name: string
  description: string
  type: 'milestone' | 'type_specific' | 'rare_title'
  category: string // streak | score | dimension | challenge
  userType?: UserType // 类型专属成就才有
  rarity: 'common' | 'rare' | 'epic' | 'legendary'
  condition: {
    metric: string
    operator: '>=' | '<=' | '==' | 'streak'
    threshold: number
    duration?: number // 连续天数（operator 为 streak 时使用）
  }
  unlocked: boolean
  unlockedAt?: number
}

// ───────────────────────── 用户画像（v2.7，命名 UserPersona 避让上方 UserProfile） ─────────────────────────

/** 隐私等级（L4 核心隐私 AI 永久禁止访问，不建模开关） */
export type PrivacyLevel = 'L0' | 'L1' | 'L2' | 'L3' | 'L4'

/** 画像数据来源 */
export type DataSource = 'manual' | 'auto_app' | 'auto_search' | 'auto_task' | 'auto_rhythm' | 'auto_inference'

/** 带出处与置信度的画像字段（自动推断数据低置信度不参与 AI 决策） */
export interface ProfileField<T> {
  value: T
  source: DataSource
  confidence: number // 0-1
  lastUpdated: number
  userConfirmed: boolean // 用户是否确认过
}

/** 八层用户画像（见 v2.7 §1.2；单机版 id 固定 'me'） */
export interface UserPersona {
  id: string // 固定 'me'
  completeness: number // 0-100，计算口径见 shared/personaMeta.ts completenessOf
  lastUpdated: number
  /** L0 基础信息层：AI 可直接引用 */
  basicInfo: { nickname: string; userType: UserType; avatarId: string; timezone: string; language: string; registrationTs: number; daysActive: number }
  /** L1 身份画像层：AI 摘要引用 */
  identity: { occupation?: ProfileField<string>; industry?: ProfileField<string>; experienceLevel?: ProfileField<'junior' | 'mid' | 'senior' | 'expert'>; workMode?: ProfileField<'office' | 'remote' | 'hybrid'> }
  /** L1 偏好设定层：AI 摘要引用 */
  preferences: { workStyle?: ProfileField<'pomodoro' | 'flow' | 'flexible' | 'structured'>; communicationStyle?: ProfileField<'direct' | 'encouraging' | 'minimal'>; interventionTolerance?: ProfileField<'high' | 'medium' | 'low'>; preferredWorkHours?: { start: string; end: string } }
  /** L2 行为模式层：AI 聚合统计引用 */
  behavioral: {
    dailyRhythm: { peakHours: string[]; lowEnergyHours: string[]; averageStart: string; averageEnd: string; weekendPattern: 'work' | 'rest' | 'mixed' }
    appUsagePattern: { primaryApps: { category: string; avgDailyMin: number }[]; appSwitchFrequency: number; deepWorkAppCategories: string[]; distractionAppCategories: string[] }
    focusStreakHistory: { bestStreak: number; avgDailyFocusMin: number; focusTrend: 'improving' | 'stable' | 'declining' }
  }
  /** L2 兴趣爱好层：AI 聚合引用 */
  interests: {
    /** userConfirmed 的条目不参与自动删除（v2.7 §3.3 用户确认优先） */
    detectedInterests: { tag: string; confidence: number; source: DataSource; lastSeen: number; userConfirmed?: boolean }[]
    learningTopics: { topic: string; progress: 'exploring' | 'learning' | 'practicing' | 'mastered'; startedAt: number }[]
    hobbies: string[]
  }
  /** L2 能力技能层：AI 聚合引用 */
  capabilities: {
    /** userConfirmed 的条目不被自动采集覆盖名称/熟练度，只刷 lastUsed/trend */
    skillTags: { name: string; proficiency: number; category: 'language' | 'framework' | 'tool' | 'soft_skill'; lastUsed: number; trend: 'growing' | 'stable' | 'declining'; confidence: number; userConfirmed?: boolean }[]
    learningGoals: { goal: string; targetTs: number; currentProgress: number }[]
  }
  /** L3 心理画像层：AI 策略内化（不在回复中引用具体数值） */
  psychological: { stressTolerance: number; motivationType: 'intrinsic' | 'extrinsic' | 'mixed'; attentionStyle: 'sustained' | 'selective' | 'divided'; energyCycle: 'morning' | 'afternoon' | 'evening' | 'night'; burnoutRisk: number; resilienceScore: number; confidence: number; lastAnalyzed: number }
  /** L3 关系数据层：AI 策略内化（不在回复中引用具体数值） */
  relationship: { intimacyLevel: number; intimacyScore: number; daysTogether: number; totalInteractions: number; interactionPattern: { avgDailyInteractions: number; responseRate: number; dismissRate: number }; emotionalHistory: { dominantEmotions: string[]; emotionStability: number; recentTrend: 'positive' | 'neutral' | 'negative' } }
  /** 逐层 AI 访问开关（L4 永远 false，不建模） */
  privacySettings: { aiAccess: { L0: boolean; L1: boolean; L2: boolean; L3: boolean } }
  ts: number
}

/** AI 访问日志（脱敏网关记录，保留 30 天，用户可追溯） */
export interface AccessLog { id: string; ts: number; requester: string; layer: PrivacyLevel; fields: string[]; desensitized: boolean; ruleApplied: string; output: string }

/** QA 回复中的画像引用标记 */
export interface ProfileReference { layer: PrivacyLevel; field: string; logId: string; summary: string }

// ───────────────────────── 设置 ─────────────────────────

export type WidgetMode = 'mini' | 'compact' | 'full'

/** 吸附态左右圆环可展示的内容 */
export type DockRingContent = 'app' | 'focus' | 'chain' | 'project' | 'minutes'

/** 桌面叠层各形态显示选项（桌搭页可配） */
export interface WidgetDisplayOptions {
  dock: { left: DockRingContent; right: DockRingContent }
  mini: {
    focusRing: boolean
    project: boolean
    chain: boolean
    emptyHint: boolean
    classifyBtn: boolean
    penetrationBtn: boolean
    aiDots: boolean
  }
  full: {
    status: boolean
    projectChip: boolean
    focusMinutes: boolean
    askBtn: boolean
    attrPlans: boolean
    petBubble: boolean
    idleHint: boolean
    aiRing: boolean
  }
  todo: {
    projects: boolean
    todos: boolean
    life: boolean
  }
}

export const DEFAULT_WIDGET_DISPLAY: WidgetDisplayOptions = {
  dock: { left: 'app', right: 'focus' },
  mini: {
    focusRing: true,
    project: true,
    chain: true,
    emptyHint: true,
    classifyBtn: true,
    penetrationBtn: true,
    aiDots: true
  },
  full: {
    status: true,
    projectChip: true,
    focusMinutes: true,
    askBtn: true,
    attrPlans: true,
    petBubble: true,
    idleHint: true,
    aiRing: true
  },
  todo: { projects: true, todos: true, life: true }
}

// ───────────────────────── 识别引擎（规则 + 小模型） ─────────────────────────

/** 状态判定来源：correction 用户纠偏 > idle 空闲 > model 小模型 > rule 规则表 > fallback 兜底 */
export type RecognitionSource = 'correction' | 'idle' | 'model' | 'rule' | 'fallback'

/** 识别模式：rules 纯规则（旧行为）/ shadow 影子记账（默认）/ model_first 高置信模型优先 */
export type RecognitionMode = 'rules' | 'shadow' | 'model_first'

/** 每轮采样的双管道识别记录（影子模式记账，重训数据源） */
export interface RecognitionLogRecord {
  id?: number
  ts: number
  screen: number
  app: string
  title: string
  mode: RecognitionMode
  featuresJson: string
  ruleState: WorkState
  finalState: WorkState
  finalSource: RecognitionSource
  modelLabel?: string | null
  modelProb?: number | null
  modelState?: WorkState | null
}

export interface AppSettings {
  theme: 'cyan' | 'violet' | 'green' | 'amber' | 'ink' // 强调色主题；ink=墨与琥珀（暖纸/真墨），默认 cyan
  appearanceMode: 'light' | 'dark' | 'auto' // 亮暗模式，默认 dark
  /** 深色底色：void=深邃黑（类灵动岛）；navy=深蓝灰（旧款） */
  darkTone: 'void' | 'navy'
  /** 桌面叠层玻璃效果：待办组件 / 状态浮窗半透明毛玻璃（关=实心黑，避 Windows 透框） */
  overlayGlass: boolean
  monitorInterval: number // 采样间隔 ms，默认 5000
  monitorSmart: boolean // 智能轮询：专注≥80→10s，摸鱼→3s，默认 false
  deepMode: boolean // 深度 OCR，默认 false
  activityRetentionDays: number // 活动记录留存天数，默认 60
  aiAutoRefreshMin: number // AI 画像自动刷新间隔分钟，0=关闭，默认 30
  devMode: boolean // 开发者调试模式（资源占用面板等），默认 false
  calAnalysisBands: boolean // 日历日视图叠加用户分析背景带（午休/高效时段），默认 false
  /** 动效开关：开启=保留过渡/动画，关闭=全局禁用（prefers-reduced-motion 等价） */
  animationsEnabled: boolean
  reportExcludeSlack: boolean // 报表默认排除摸鱼数据，默认 false
  reportTemplate: string // 日报导出模板（{{date}} {{totalMin}} {{workMin}} {{slackMin}} {{topApps}} {{bestHours}} 变量），空=默认格式
  planForecastEnabled: boolean // 时间轴/日历上的计划完成预测三色标注，默认开
  aiEnabled: boolean
  aiApiKey: string
  aiBaseUrl: string // OpenAI 兼容接口
  aiModel: string
  aiModelFast: string // 快速模型（桌宠短回复、连接测试），空=使用 aiModel
  aiModelComplex: string // 复杂模型（分析、报表、深度问答），空=使用 aiModel
  aiAutoRefresh: boolean // 固定刷新当日画像省 token
  aiStreaming: boolean // 启用流式输出（打字机效果），默认 true
  onerEndpoint: string
  onerToken: string
  onerAutoSyncMin: number // 0=关闭
  /** 局域网节点接入开关；默认 false，仅允许本机/已配置的隧道连接 */
  nodeLanEnabled: boolean
  wsEnabled: boolean
  wsPort: number // 默认 18765
  /** 本地 WS 访问令牌；首次启动自动生成，外部工具需通过 ?token= 或 Authorization 传入 */
  wsToken: string
  stateSnapshot: boolean // 写 state.json 快照
  meetingMode: 'stealth' | 'quiet' | 'assist' | 'ask' // 会议检测默认行为，默认 ask（每次询问）
  recordingPaused: boolean // 手动暂停采集（托盘勾选），暂停期间不记录任何活动
  focusChainV2: boolean // 专注判定 v2（链路思维）：链路内切换计入专注；false 回退 v1 严格口径
  petEnabled: boolean
  petCharacter: string // 默认 'ling'
  petClickThrough: boolean
  petScale: number // 桌宠缩放 0.5-1.5，默认 1
  petRoam: boolean // 允许自由游荡，默认关（常驻右下角）
  suppressTransitionOnPageSwitch: boolean // 页面切换期间抑制桌宠状态切换，默认开
  petFpsTier: 'eco' | 'standard' | 'smooth' | 'ultra' // 桌宠帧率档位，默认 smooth
  petGuideShown: boolean // 养成引导是否已展示过
  introPlayed: boolean // 首次启动 CG 是否已播放过
  petRememberPos: boolean // 记住拖拽位置（重启后恢复），默认开
  petReturnMin: number // 闲置自动归位分钟数，默认 30
  todoWidgetVisible: boolean // 待办树小组件显隐，默认关
  todoWidgetOnTop: boolean // 待办树小组件顶层（false=底层沉底，不自动穿透），默认 true
  todoWidgetOpacity: number // 待办树小组件不透明度 0.3-1
  todoWidgetPenetration: boolean // 待办树小组件鼠标穿透（与顶层独立）
  todoWidgetPosX?: number
  todoWidgetPosY?: number
  /** 展开态记住的宽高（收起胶囊不写入，避免被 100×36 污染） */
  todoWidgetWidth?: number
  todoWidgetHeight?: number
  /** 待办组件是否收起成胶囊（可由状态浮窗一键展开） */
  todoWidgetCollapsed?: boolean
  /**
   * 待办组件钉在桌面层（Win：挂到 WorkerW，「显示桌面」仍可见）。
   * 与状态浮窗独立；开启后该组件「顶层显示」暂不生效。默认关。
   */
  todoWidgetDesktopPin: boolean
  /**
   * 状态浮窗钉在桌面层（同上，独立开关）。默认关。
   */
  widgetDesktopPin: boolean
  widgetOnTop: boolean // 监控悬浮窗顶层（迷你/展开态）
  /** 吸附态（贴边水滴）是否顶层；可与 widgetOnTop 分开，默认 true */
  widgetDockOnTop: boolean
  petOpacity: number // 桌宠不透明度 0.3-1
  smartDailyMaxPerDay: number // 智能日报每日 AI 生成次数上限（省 token）
  curveRefreshMin: number // 报表头部曲线数据最短刷新间隔（分钟）
  /** 每日首启简报：每天第一次进主窗时出现一次，内容块可自选 */
  briefingEnabled?: boolean
  briefingBlocks?: { yesterday: boolean; today: boolean; reminders: boolean }
  petCareEnabled: boolean // 桌宠关怀调度（休息提醒/里程碑庆祝/整点问候），默认开
  petDndUntilTs: number // 桌宠免打扰截止时间戳（右键菜单「免打扰 1 小时」）
  petPosX: number // 上次拖拽放置位置 X（petRememberPos 用）
  petPosY: number // 上次拖拽放置位置 Y
  /** 桌搭互动开关（关闭即注销对应行为，降低开销） */
  petInteractions: {
    click: boolean // 点击互动
    drag: boolean // 拖拽移动
    dragPhysics: boolean // 拖拽物理（摆动/抛物线），默认关：仅跟手位移
    follow: boolean // 页面跟随（主窗口翻页时联动）
    costume: boolean // 换装响应（预留，单角色版本暂不可用）
    emotion: boolean // 表情反馈，默认关（角色偏小表情不可见，保留接口）
    chat: boolean // 右键对话
  }
  ocrCleanupDays: number // 截屏缓存自动清理周期（天），0=永不
  ocrAutoCompress: boolean // 截屏自动压缩（节省约 50% 存储）
  ocrCacheLimit: number // 截屏缓存上限（张），默认 200
  privacyExcludedApps: string[] // 隐私快标：不截屏/不OCR/不记标题的应用
  /** AI 编程助手监控条：手动开启后，悬浮窗/待办显示名单状态点 */
  aiAssistWatchEnabled: boolean
  /** 正在监控的助手进程名（小写、可无 .exe），可从候选池拖入 */
  aiAssistWatchApps: string[]
  workChains: string[][] // 已确认的作业链路（应用切换序列，如 ["WeChat","Excel","Browser"]）
  widgetVisible: boolean
  widgetMode: WidgetMode
  widgetOpacity: number // 0.2-1
  widgetPenetration: boolean
  widgetAccent?: string // 悬浮窗强调色（hex，如 #22D3EE）；空 = 默认 cyan
  widgetPosX?: number // 悬浮窗位置 X（-1 = 未保存；兼容旧字段，与当前形态同步）
  widgetPosY?: number // 悬浮窗位置 Y
  /** mini 气泡贴边吸附：left/right/top/bottom；null=自由悬浮 */
  widgetDockEdge?: 'left' | 'right' | 'top' | 'bottom' | null
  widgetSizes?: Partial<Record<WidgetMode, { w: number; h: number }>> // 每个模式的自定义尺寸
  /**
   * 悬浮窗使用习惯：分形态记位置（自由 mini / 吸附 / full），启动时恢复上次形态
   * lastLayout: mini=自由胶囊 dock=贴边 full=完整面板
   */
  widgetHabit?: {
    lastLayout?: 'mini' | 'dock' | 'full'
    mini?: { x: number; y: number }
    full?: { x: number; y: number }
    dock?: { edge: 'left' | 'right' | 'top' | 'bottom'; x: number; y: number }
    penetration?: boolean
    onTop?: boolean
  }
  /**
   * 桌面叠层「显示什么」：吸附双环 / 迷你胶囊 / full 面板 / 待办分区
   * 在桌搭页配置；情境告警（会议/归属问诊等）始终强制显示
   */
  widgetDisplay?: WidgetDisplayOptions
  /** 用户自定义应用分类：进程名 → 业务分类（覆盖默认映射；UI 拖拽归类后持久化） */
  appCategoryOverride?: Record<string, string>
  /** 用户自定义工作/摸鱼归属：进程名 → work | life（星图拖拽调整后持久化） */
  appColumnOverride?: Record<string, string>
  launchAtLogin: boolean
  /** 启动时显示欢迎界面（splash），默认开 */
  showSplash: boolean
  slackHideSec: number // 持续摸鱼自动隐身阈值，默认 180
  slackAutoHide: boolean // 启用摸鱼自动隐身，默认开
  recognitionMode: RecognitionMode // 识别引擎模式，默认 shadow（规则出状态，模型只记账）
  performanceMode: boolean // 性能模式：停屏幕 OCR 采集/降桌宠负载，保留监控与识别核心
  loadGuardEnabled: boolean // 忙时轻档：整机卡顿时自动放慢后台节奏，回落后恢复
  // ── v2.6 注意力评分 ──
  userType?: UserType // 用户类型；未设置时自动识别
  userTypeAuto: boolean // 自动识别用户类型，默认开
  targetWorkMin?: number // 覆盖类型默认目标工作时长（分钟）
  targetPomodoros?: number // 覆盖类型默认目标番茄钟数
  employmentMode?: 'full' | 'part' | 'student' // 全职/兼职/兼读；默认 full
  scorePetAdapt: boolean // 评分驱动桌宠策略，默认开
  // ── v2.8 智能报表 ──
  smartReportAI: boolean // 智能日报 AI 增强开关，默认 true
  // ── v3.0 硬件自适应 ──
  hardwareTier?: 'L0' | 'L1' | 'L2' // 硬件等级（自动检测，可手动覆盖）
  petVrmPath?: string // 自定义 VRM 角色文件路径（L1 上传入口）
  petFpsTierAuto?: boolean // 帧率档位由硬件分级自动设置中（用户手动改档位后置 false 停止接管）
  inputProbeEnabled: boolean // 行为探针：全局键鼠聚合计数供识别特征（不记录内容），默认开
  ocrEngine?: 'tesseract' | 'rapidocr' | 'system' | 'auto' // 读屏引擎：auto=系统快扫优先（不可用回落精细）
  folders?: string[] // v3.0 文件夹 ingestion：用户配置的工作目录
  mutualExclusive?: boolean // v3.1 互斥模式：桌面形象与浮窗互相排斥
  city?: string // v3.1 用户城市（天气/通勤提醒用）
  weatherEnabled?: boolean // 已废弃：天气为默认能力，UI 不再有开关（字段保留兼容旧数据）
  weatherHours?: number // v3.2 右上角天气显示时间范围（小时），默认 3
  weatherApiKey?: string // v3.2 和风天气 API Key（免费版，控制台申请）；不再内置共享 Key（隐私与配额）
  /** 隐私同意门：granted 才启动窗口采集/键鼠探针/目录监控 */
  privacyConsent: 'pending' | 'granted' | 'declined'
  /** v10 工作台拆出窗：右页独立窗口的位置尺寸记忆 */
  v10WorkbenchBounds?: { x: number; y: number; width: number; height: number }
  /** 主窗口位置尺寸记忆（含最大化状态） */
  mainWindowBounds?: { x: number; y: number; width: number; height: number; maximized?: boolean }
  /** 消息监控（v10 signals·隐私红线）：默认关；开启后 IM 未读上升→截屏 OCR→来件进对话流 */
  messageWatchEnabled?: boolean
  /** EdgeDock 边缘分组（用户 2026-11-02）：三边 Dock 应用分组+排序+批量启动 */
  edgeDocks?: {
    top: { title: string; items: Array<{ id: string; appKey: string; label: string; icon: string; order: number }> }
    left: { title: string; items: Array<{ id: string; appKey: string; label: string; icon: string; order: number }> }
    right: { title: string; items: Array<{ id: string; appKey: string; label: string; icon: string; order: number }> }
  }
  /** v10 玻璃双窗：问/右页 位置尺寸记忆 */
  v10AskBounds?: { x: number; y: number; width: number; height: number }
  v10PaperBounds?: { x: number; y: number; width: number; height: number }
  /** 音乐信号（v10 signals）：切歌/播放状态变化→折下轻通知 */
  musicWatchEnabled?: boolean
  weatherApiHost?: string // v3.4 和风天气 API Host（形如 xxxxx.qweatherapi.com，控制台设置页查看）
  widgetCompact?: boolean // 浮窗紧凑模式，默认 false
  reportAutoRefreshMin?: number // 报表自动刷新间隔分钟，0=关闭，默认 120
  /** 日视角手动锁：null/未设置=按时钟自动（晨架构师/昼工作者/晚管理者），设值=锁死 */
  perspectiveLock?: Perspective | null
  /** 桌宠旋转角度（弧度）：用户 360° 拖拽旋转的习惯朝向，重启恢复 */
  petRotY?: number
  /** 桌宠点击好感计数（亲密度升级进度，落盘防重启清零） */
  petAffectionClicks?: number
  /** 待办小组件窗口位置（拖动后记忆；非法/离屏时回落默认右下角） */
  todoWidgetPos?: { x: number; y: number }
  
  petVrmUploadEnabled?: boolean // v3.0 VRM 照片生成：入口占位开关，默认 true
}

export const DEFAULT_SETTINGS: AppSettings = {
  monitorInterval: 5000,
  monitorSmart: false,
  deepMode: false,
  activityRetentionDays: 60,
  aiAutoRefreshMin: 30,
  devMode: false,
  calAnalysisBands: false,
  animationsEnabled: true,
  reportExcludeSlack: false,
  reportTemplate: '',
  planForecastEnabled: true,
  theme: 'cyan',
  appearanceMode: 'light',
  darkTone: 'void',
  overlayGlass: true,
  aiEnabled: false,
  aiApiKey: '',
  aiBaseUrl: 'https://api.openai.com/v1',
  aiModel: 'gpt-4o-mini',
  aiModelFast: '', // 空=回退到 aiModel
  aiModelComplex: '', // 空=回退到 aiModel
  aiAutoRefresh: true,
  aiStreaming: true, // 默认开启流式输出
  onerEndpoint: '',
  onerToken: '',
  onerAutoSyncMin: 0,
  nodeLanEnabled: false,
  wsEnabled: true,
  wsPort: 18765,
  wsToken: '',
  stateSnapshot: true,
  meetingMode: 'ask',
  recordingPaused: false,
  focusChainV2: true,
  petEnabled: true,
  petCharacter: 'ling',
  petClickThrough: true,
  petScale: 1,
  petRoam: false,
  suppressTransitionOnPageSwitch: true,
  petFpsTier: 'smooth',
  petGuideShown: false,
  introPlayed: false,
  petRememberPos: true,
  petReturnMin: 30,
  todoWidgetVisible: false,
  todoWidgetOnTop: true,
  todoWidgetOpacity: 0.72,
  todoWidgetPenetration: false,
  todoWidgetPosX: -1,
  todoWidgetPosY: -1,
  todoWidgetWidth: 300,
  todoWidgetHeight: 480,
  todoWidgetCollapsed: false,
  todoWidgetDesktopPin: false,
  widgetDesktopPin: false,
  widgetOnTop: true,
  widgetDockOnTop: true,
  petOpacity: 1,
  smartDailyMaxPerDay: 2,
  curveRefreshMin: 5,
  briefingEnabled: true,
  briefingBlocks: { yesterday: true, today: true, reminders: true },
  petCareEnabled: true,
  petDndUntilTs: 0,
  petPosX: -1,
  petPosY: -1,
  petInteractions: { click: true, drag: true, dragPhysics: false, follow: false, costume: false, emotion: false, chat: true },
  ocrCleanupDays: 14,
  ocrAutoCompress: false,
  ocrCacheLimit: 200,
  privacyExcludedApps: [],
  aiAssistWatchEnabled: false,
  aiAssistWatchApps: ['cursor', 'claude', 'chatgpt', 'windsurf', 'zcode', 'devin', 'trae', 'codebuddy'],
  workChains: [],
  widgetVisible: false, // 悬浮卡片默认隐藏（设置里可手动开启），状态由桌宠对话泡泡提供
  widgetMode: 'mini',
  widgetOpacity: 1,
  widgetPenetration: false,
  widgetPosX: -1,
  widgetPosY: -1,
  widgetDockEdge: null,
  widgetHabit: { lastLayout: 'mini', penetration: false, onTop: true },
  widgetDisplay: DEFAULT_WIDGET_DISPLAY,
  launchAtLogin: false,
  showSplash: true,
  slackHideSec: 180,
  slackAutoHide: true,
  recognitionMode: 'shadow',
  performanceMode: false,
  loadGuardEnabled: true,
  inputProbeEnabled: true,
  // v2.6：userType/targetWorkMin/targetPomodoros 留空 = 自动识别 / 用类型默认值
  userTypeAuto: true,
  employmentMode: 'full',
  scorePetAdapt: true,
  smartReportAI: true,
  ocrEngine: 'auto',
  city: '',
  weatherEnabled: true,
  weatherHours: 3,
  weatherApiKey: '',
  weatherApiHost: 'jv6r7339hc.re.qweatherapi.com',
  /** 隐私同意门：新装首次启动需用户明确同意后才开始采集；老用户迁移为 granted */
  privacyConsent: 'pending' as 'pending' | 'granted' | 'declined',
  widgetCompact: false,
  perspectiveLock: null,
  reportAutoRefreshMin: 120
}

// ───────────────────────── 轻问诊 ─────────────────────────

export interface SuggestionQuestion {
  id: string
  ctx: string
  question: string
  ts: number
  /** confirmQueue 附加：drift / unattributed 等 */
  kind?: string
  projectId?: string
  projectName?: string
  apps?: string[]
  windowTitle?: string
  /** 工作区/路径线索（Cursor 多项目分段用） */
  pathHint?: string
  /** 为什么像这个项目 */
  reason?: string
  /** 建议项目（未归属时可选） */
  suggestedProjectId?: string
  suggestedProjectName?: string
}

// ───────────────────────── ID 工具 ─────────────────────────

let idSeq = 0
export function genId(prefix = 'id'): string {
  idSeq = (idSeq + 1) % 10000
  return `${prefix}_${Date.now().toString(36)}_${idSeq.toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

// ───────────────────────── 智能报表（v2.8/v2.9） ─────────────────────────

export type SubjectType = 'person' | 'client' | 'team' | 'vendor' | 'internal' | 'unknown'
export type LocationType = 'server' | 'cloud' | 'repository' | 'system' | 'local' | 'unknown'
export type OutputType = 'document' | 'code' | 'config' | 'deploy' | 'design' | 'communication' | 'data' | 'other'
export type EnrichLevel = 'raw' | 'basic' | 'enriched' | 'verified'
export type ReportTimeSlot = 'morning' | 'afternoon' | 'evening' | 'night'

/** 五维富化结果（规则引擎/LLM/用户确认的并集，v2.9 模块 B） */
export interface EnrichmentResult {
  subject?: { name: string; type: SubjectType; confidence: number }
  contentTag?: { category: string; confidence: number }
  project?: { name: string; confidence: number }
  location?: { target: string; type: LocationType; confidence: number }
  output?: { type: OutputType; name: string; confidence: number }
}

/** 报表结构化条目（聚合后的最小汇报单元，v2.8 §2.2） */
export interface ReportEntry {
  id: string
  date: string // YYYY-MM-DD
  startTs: number
  endTs: number
  durationMin: number
  timeSlot: ReportTimeSlot
  state: WorkState
  stateLabel: string // "会议沟通" / "文档撰写" / "AI开发" / "远程部署"
  app?: string
  // 五维信息（从 segment 聚合）
  subject?: string // "客户甲"
  subjectType?: SubjectType
  contentTag?: string // "方案讨论"
  contentSummary?: string // "讨论Q3营销方案第二版修改意见"
  project?: string // "Q3营销方案"
  location?: string // "腾讯会议"
  output?: string // "方案v2修改稿"
  outputType?: OutputType
  // 来源与置信度
  dataSource: ('auto' | 'manual' | 'ai_inferred' | 'calendar' | 'meeting' | 'ocr')[]
  confidence: number // 整体置信度 0-1
  needsReview: boolean // confidence < 0.6
  planItemId?: string // 关联的计划项
  ts: number
}

/** 模板段落类型（v2.8 §2.3） */
export type SectionType = 'time_block' | 'category_group' | 'project_summary' | 'achievement' | 'plan_tomorrow' | 'metric_summary' | 'free_text' | 'meeting_log' | 'issue_note'

/** 条目筛选条件（如只显示 meeting 状态、过滤碎片） */
export interface EntryFilter {
  states?: WorkState[]
  timeSlot?: ReportTimeSlot[]
  subjectType?: SubjectType[]
  outputType?: OutputType[]
  minDuration?: number // 最短时长（分钟）
}

/** 模板字段定义 */
export interface TemplateField {
  key: string // "subject" | "contentTag" | "project" | ...
  label: string // "沟通对象" / "工作内容" / "项目名称"
  required: boolean
  format?: string // 显示格式模板 "{subject} - {contentSummary}"
  maxLength?: number
  fallback?: string // 数据缺失时的默认文案 "（未记录）"
}

/** 模板段落 */
export interface TemplateSection {
  id: string
  title: string // "上午工作" / "会议记录" / "项目进展"
  type: SectionType
  timeRange?: { start: string; end: string } // "09:00" - "12:00"
  groupBy?: 'time' | 'project' | 'subject' | 'state' | 'location'
  sortBy?: 'chronological' | 'duration' | 'priority'
  fields: TemplateField[] // 这个段落需要哪些字段
  repeatable: boolean // 是否多条目（如"多个会议"）
  filter?: EntryFilter
}

/** 报表模板（用户导入 / 公司模板 / 预置 / AI 生成） */
export interface ReportTemplate {
  id: string
  name: string // "我的日报格式" / "公司周报模板"
  type: 'daily' | 'weekly' | 'monthly' | 'custom'
  source: 'user_paste' | 'company_import' | 'preset' | 'ai_generated'
  rawContent?: string // 用户粘贴的原始文本（首次导入时保存）
  sections: TemplateSection[]
  // 学习数据
  usageCount: number
  lastUsed?: number
  userCorrections: number // 用户修正次数（越少说明匹配越好）
  isDefault: boolean
  ts: number
}

/** 计划达成（v2.9 模块 C） */
export interface PlanAchievement {
  planId: string
  title: string
  plannedMin: number // 计划时长
  actualMin: number // 实际关联时长
  achievementRate: number // 达成率
  status: 'completed' | 'partial' | 'missed' | 'overtime'
  relatedSegmentIds: string[] // 关联的 segment ID
}

/** 模式检测（v2.9 模块 E，纯算法） */
export interface WorkPattern {
  peakHours: { slot: string; avgFocusScore: number; primaryState: WorkState; confidence: number }[] // 峰时段
  dipHours: { slot: string; avgFocusScore: number; primaryReason: 'slack' | 'meeting' | 'fragmented'; confidence: number }[] // 谷时段
  workStartAvg: number // 平均开始工作时间（当日分钟）
  workEndAvg: number
  workStartConsistency: number // 0-1，开始时间一致性
  workEndConsistency: number
  fragmentationScore: number // 0-100，越高越碎片化
  contextSwitches: number // 日均上下文切换次数
  avgSegmentLength: number // 平均段时长（分钟）
  bestWeekday: number // 效率最高的星期几（0-6）
  worstWeekday: number
  weekdayConsistency: number // 周间一致性
  patternTags: string[] // 模式标签 ["晨型人", "碎片化严重", "下午低谷"]
}

/** OCR 结构化快照（不存原文，隐私，v2.9 模块 D） */
/** 自定义动作资产（动作工坊产出）：骨骼四元数关键帧（模型空间，构建时按 VRM0 翻转） */
export interface MotionFrame {
  t: number // 秒
  rot: Record<string, [number, number, number, number]> // VRM 骨名 → 四元数 xyzw
}
export interface MotionClipData {
  version: 1
  fps: number
  duration: number
  frames: MotionFrame[]
}

/** 动作库元信息 */
export interface MotionMeta {
  id: string
  name: string
  duration: number
  fps: number
  createdAt: number
  cost: number // 积分价（0=免费）
  owned: boolean // 是否已解锁
}

/** 智能报表条目人工修正（按 date+entryId 持久化） */
export interface ReportEntryPatch {
  id: string // `${date}:${entryId}`
  date: string
  entryId: string
  patch: Record<string, unknown>
  ts: number
}

/** 积分流水 */
export interface PointsEntry {
  id: string
  ts: number
  delta: number // 正=获得 负=消耗
  reason: string // focus / redeem:<名称> / adjust
}

/** 截图↔OCR 索引（backlog P0）：截图文件与结构化快照的关联记录（按时间窗召回用） */
export interface OcrShot {
  id: string
  ts: number // 截图时刻（= 文件名时间戳，非 OCR 完成时刻）
  file: string // 截图绝对路径
  app: string
  state: WorkState
  keywords: string[] // 行业关键词（复用 ocrCollector 提取）
  classify?: string | null // 内容类别（classifyOcrText）
}

export interface OcrSnapshot {
  id: string
  ts: number
  app: string
  state: WorkState
  documentNames: string[] // 提取的文档名
  personNames: string[] // 人名/客户名
  keywords: string[] // 关键业务词
  urls: string[]
  codeSnippets: string[] // 代码片段标识
}

/** 统一记忆事件：屏幕/音频/文件/应用/笔记都落这里，供 searchMemory 检索 */
export interface MemoryEvent {
  id: string
  ts: number
  source: 'screen' | 'audio' | 'file' | 'app' | 'note'
  text: string
  ref: string
}

/** 日历订阅源（ICS / CalDAV） */
export interface CalendarFeed {
  id: string
  name: string
  url: string
  ts: number
}

/** 时间统计（v2.9 模块 A，纯本地计算） */
export interface ReportStats {
  totalWorkMin: number
  totalSlackMin: number
  workSlackRatio: number
  stateBreakdown: { state: WorkState; label: string; minutes: number; percentage: number; color: string }[]
  appRanking: { app: string; minutes: number; percentage: number; primaryState: WorkState }[]
  slotBreakdown: { slot: ReportTimeSlot; label: string; workMin: number; slackMin: number; focusScore: number }[]
  focusScore: number // 0-100
  focusTrend: number[] // 每小时专注分趋势
  vsYesterday?: { workMinDelta: number; focusDelta: number; slackDelta: number }
  vsLastWeekSameDay?: { workMinDelta: number; focusDelta: number }
}

/** 生成结果（v2.8 §4.3 填充引擎输出） */
export interface GeneratedEntry {
  reportEntry: ReportEntry
  fieldValues: Record<string, { value: string; confidence: number; source: string }>
  needsReview: boolean
}

export interface GeneratedSection {
  sectionId: string
  title: string
  entries: GeneratedEntry[]
  unfilledFields: string[] // 没有数据填充的字段
}

export interface GeneratedReport {
  templateId: string
  date: string
  sections: GeneratedSection[]
  entries: ReportEntry[] // 当日全部结构化条目
  stats: ReportStats
  achievements: PlanAchievement[]
  patterns: WorkPattern | null
  aiStatus: 'enhanced' | 'fallback_to_base' | 'disabled' // AI 增强状态（v2.9 分层）
  coverage: number // 数据覆盖率 0-1
  pendingReview: ReportEntry[] // 低置信度待确认条目
}

/** 智能周报单日切片（v2.10）：单日管线结果的子集 */
export interface WeeklyDayReport {
  date: string
  entries: ReportEntry[]
  stats: ReportStats
  achievements: PlanAchievement[]
}

/** 周级聚合统计（7 天求和/均值） */
export interface WeeklyStats {
  totalWorkMin: number
  totalSlackMin: number
  workSlackRatio: number // 口径同 ReportStats（无摸鱼且有为 999）
  daysWithData: number // 有条目的天数
  avgFocusScore: number // 有数据天的专注分均值（无数据为 0）
}

/** 智能周报生成结果（v2.10：startDate 起 7 天单日管线聚合） */
export interface WeeklyGeneratedReport {
  startDate: string // 含
  endDate: string // 含
  templateId: string
  days: WeeklyDayReport[]
  weekStats: WeeklyStats
  achievements: PlanAchievement[] // 跨天合并（按 planId 去重，actualMin 累加重算）
  patterns: WorkPattern | null // 以 endDate 为基准的近 14 天模式
  aiStatus: 'enhanced' | 'fallback_to_base' | 'disabled'
  coverage: number // 全部条目字段覆盖率 0-1
  pendingReview: ReportEntry[] // 低置信度待确认条目（7 天合并）
}

// ───────────────────────── 人生预期轨迹（v10 人生规划模拟） ─────────────────────────

/** 轨迹锚点：预期拆解出的中间里程碑 */
export interface GoalAnchor {
  id: string
  idx: number // 1-based 轨迹位置序号
  title: string // 「MVP 原型跑通」
  targetDate: string // YYYY-MM-DD
  /** 到该锚点累计应投入分钟数（轨迹上的位置刻度） */
  cumTargetMin: number
  status: 'pending' | 'hit' | 'missed'
  doneAt?: number
}

export type LifeGoalStatus = 'active' | 'achieved' | 'paused'

/** 人生预期：用户声明「什么时间什么事件算达成」，轨迹引擎持续对轨 */
export interface LifeGoal {
  id: string
  sourceText: string // 用户原话
  event: string // 结构化事件描述（「X 产品上线」）
  deadline: string // YYYY-MM-DD 预期达成日
  /** 归因规则：哪些桌面行为算在这条轨迹上 */
  attribution: {
    projectIds: string[] // 绑定既有项目（吃项目软绑定+当日归类）
    keywords: string[] // 窗口标题/应用关键词
  }
  anchors: GoalAnchor[]
  /** 计划轨迹斜率：每天应投入分钟数 */
  dailyTargetMin: number
  status: LifeGoalStatus
  /** 已发预警去重（key → 触发日），避免同警连发 */
  alertsSent?: Record<string, string>
  /** 上次高度预估推送时间（周期建议节流） */
  lastForecastNotifyAt?: number
  createdAt: number
  updatedAt: number
}

/** 每日归因结算（goalId:date 唯一，幂等覆盖） */
export interface GoalDayState {
  id: string // `${goalId}:${date}`
  goalId: string
  date: string
  investedMin: number // 当日归因到该目标的分钟数
  cumMin: number // 创建至今累计投入
  ts: number
}

/** 工作流改善杠杆：what-if 模拟「把可转化时间投进来能到什么高度」 */
export interface GoalLever {
  label: string // 「摸鱼时段转化一半」
  gainMinPerDay: number // 等效每天多出的可归因分钟
  newCompletionPct: number // 0-1 改善后预计完成度
}

/** 高度预估：按近期真实速率外推到期落点（不持久化，现算） */
export interface GoalForecast {
  goalId: string
  computedAt: number
  paceMinPerDay: number // 近 14 天实际速率
  requiredMinPerDay: number // 到期达标还需的日投入
  projectedCumMin: number // 到期预计累计投入
  completionPct: number // 0-1 = projectedCum/totalTarget
  projectedAnchorIdx: number // 预计最后能到的锚点 idx（0=一个都到不了）
  projectedAnchorTitle: string // 「预计落在 A3：公测」的锚点名
  levers: GoalLever[]
}

/** 预期拆解草稿（goals:decompose 返回；确认后走 goals:create 落库） */
export interface GoalDraft {
  event: string
  deadline: string
  dailyTargetMin: number
  keywords: string[]
  /** 事件/关键词与既有项目名模糊命中的绑定建议 */
  projectIds: string[]
  anchors: { title: string; targetDate: string; cumTargetMin: number }[]
  source: 'ai' | 'local'
}

/** 目标树草案：一句话 → 目标 → 路径 → 里程碑 → 本周执行块 */
export interface GoalTreeDraft {
  event: string
  deadline: string
  dailyTargetMin: number
  keywords: string[]
  paths: PathDraft[]
  source: 'ai' | 'local'
  confidence: number
  weekBlocks: WeekBlockDraft[]
}

export interface PathDraft {
  id: string
  title: string
  /** 投入占比 0-1，各路径合计为 1 */
  weight: number
  rationale: string
  skills: string[]
  milestones: MilestoneDraft[]
}

export interface MilestoneDraft {
  id: string
  title: string
  targetDate: string
  deliverables: string[]
  projectName?: string
  bindProjectId?: string
}

export interface WeekBlockDraft {
  date: string
  startMin: number
  durationMin: number
  title: string
  milestoneId: string
}

export interface GoalTreeApplyResult {
  goalId: string
  projectIds: string[]
  planIds: string[]
  todayCount: number
}

/** v10 块渲染用聚合视图（goals:list 返回） */
/** v10 会话：气泡/消息归档成可继续追问的 session（右键加入会话） */
export interface ChatSessionItem {
  role: 'user' | 'ai'
  text: string
  time: number
}
/** 会话目标：本机，或已配对的远程节点（P0 节点模式） */
export type SessionTarget = { kind: 'local' } | { kind: 'node'; nodeId: string }

export interface ChatSession {
  id: string
  title: string
  topic: 'project' | 'life' | 'general'
  projectId?: string
  items: ChatSessionItem[]
  /** 目标机器：缺省视为本机（历史会话兼容） */
  target?: SessionTarget
  /** 会话级群组：参与本会话的 Agent id（@Agent 派发 / 分支继承） */
  participants?: string[]
  /** 子会话：接续自哪个上游会话（创建时快照上游最近消息） */
  parentSessionId?: string
  /** 归档：从会话列表隐藏，可在归档视图恢复 */
  archived?: boolean
  archivedAt?: number
  createdAt: number
  updatedAt: number
}

/** 远程节点持久化记录（主进程使用，token 只存 hash） */
export interface NodeRecord {
  id: string
  label: string
  hostname: string
  os: string
  arch: string
  /** P0 只开放只读 */
  authLevel: 'read' | 'write' | 'exec'
  tokenHash: string
  pairedAt: number
  lastSeen: number
}

/** 远程节点视图（渲染端使用，不含 token） */
export interface RemoteNodeInfo {
  id: string
  label: string
  hostname: string
  os: string
  arch: string
  authLevel: 'read' | 'write' | 'exec'
  pairedAt: number
  lastSeen: number
  online: boolean
}

export interface GoalView {
  goal: LifeGoal
  cumMin: number
  investedTodayMin: number
  plannedCumMin: number // 按斜率到今日应投入
  totalTargetMin: number // 到期总预算
  paceRatio: number // cumMin/plannedCumMin（>1 超前）
  remainingDays: number
  forecast: GoalForecast | null
  alerts: string[] // 当前活动中的偏离描述
}

// ───────────────────────── 关联图谱（P1 索引 / P2 关联面板 / P3 分析） ─────────────────────────

export type GraphNodeKind = 'project' | 'task' | 'session' | 'plan' | 'knowledge' | 'workflow' | 'goal'

export interface GraphNode {
  /** 稳定 id：`${kind}:${refId}` */
  id: string
  kind: GraphNodeKind
  refId: string
  label: string
  status?: string
  meta?: Record<string, string | number | boolean>
  ts: number
}

export type GraphEdgeKind = 'belongs' | 'references' | 'derived'

export interface GraphEdge {
  id: string
  from: string
  to: string
  kind: GraphEdgeKind
  weight?: number
  ts: number
}

export interface GraphStats {
  nodes: number
  edges: number
  byKind: Record<string, number>
  orphans: number
  components: number
  builtAt: number
}

export interface GraphViewData {
  nodes: GraphNode[]
  edges: GraphEdge[]
  stats: GraphStats
}

export interface GraphNeighbor {
  node: GraphNode
  edge: GraphEdge
  direction: 'in' | 'out'
}

export type GraphInsightKind = 'stalled' | 'isolated' | 'cluster' | 'critical'

export interface GraphInsight {
  kind: GraphInsightKind
  title: string
  detail: string
  nodeIds: string[]
}

export interface GraphCriticalPath {
  /** 项目 → 未完成任务（按优先级/排序） */
  nodes: GraphNode[]
  /** 预估剩余天数（按每日投入 120 分钟估算） */
  estimatedDays: number
  remainingMin: number
}

export interface GraphAnalysis {
  stats: GraphStats
  insights: GraphInsight[]
  criticalPath: GraphCriticalPath | null
}
