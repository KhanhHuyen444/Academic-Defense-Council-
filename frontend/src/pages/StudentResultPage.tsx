import { CircleCheck, Target, BookOpen, FlaskConical, Scale, MessagesSquare, Quote, ArrowUpRight, ArrowLeft, ArrowRight, ChevronDown, ArrowDownRight } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import { EDITORIAL_EASE, HeroFadeUp, ScrollReveal } from '@/components/motion/EditorialMotion'
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Card } from '@/components/ui/card'
import { HeroAmbientMesh } from './home/HeroAmbientMesh'
import { isHistoryExample } from './historyDemo'
import { COUNCIL_EXPERTS, COUNCIL_EXPERT_BY_ROLE, type ExpertIconKey } from '@/config/councilExperts'
import { createApi, isHttpApiMode, type Transcript } from '@/services/api'
import { demoAssessment, demoOverview, demoTurns, dimensionNames } from '@/services/demoAssessment'

const EXPERT_ICONS: Record<ExpertIconKey, typeof BookOpen> = {
  research: BookOpen,
  method: FlaskConical,
  critical: Scale,
}

const INPUT_MODE_LABELS: Record<string, string> = {
  CHAT: 'Văn bản',
  VOICE: 'Giọng nói',
}

const label = 'text-xs font-semibold text-burgundy'
const heading = 'text-xl font-bold tracking-tight sm:text-2xl'
type Criterion = keyof typeof dimensionNames
const names: Record<Criterion, string> = {
  D1: 'Hiểu biết về nghiên cứu',
  D2: 'Lập luận học thuật',
  D3: 'Lý giải dựa trên bằng chứng',
  D4: 'Phản hồi câu hỏi',
  D5: 'Tư duy phản biện',
}

function ReportTitle() {
  const httpMode = isHttpApiMode()
  return (
    <header>
      <p className="mb-3 flex items-center gap-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-burgundy">
        <span className="h-0.5 w-7 bg-primary" aria-hidden="true" />
        {httpMode ? 'Phiên bảo vệ' : <>Phiên luyện tập · <span>DEMO</span></>}
      </p>
      <h1 className="text-[1.75rem] font-extrabold leading-tight tracking-[-0.025em] sm:text-4xl">
        Kết quả <span className="text-primary">phản biện</span>
      </h1>
    </header>
  )
}

const highlights = [
  { id: 'D4', title: 'Điểm mạnh', icon: CircleCheck, iconClass: 'text-status-success' },
  { id: 'D3', title: 'Điểm cần cải thiện', icon: Target, iconClass: 'text-status-warning' },
] as const

function Overview({ onEvidence, onCouncil }: { onEvidence: (id: Criterion) => void; onCouncil: () => void }) {
  const { dimensions, overall_feedback } = demoAssessment
  const turns = demoTurns
  return (
    <div className="grid items-center gap-7 lg:grid-cols-[0.8fr_1.2fr] lg:gap-10">
      <HeroFadeUp>
        <p className="max-w-[46ch] text-sm leading-6 text-muted-foreground sm:text-base">
          Ví dụ minh họa · Dự báo nhu cầu tồn kho theo tuần
        </p>
        <div className="mt-5 flex flex-wrap gap-x-5 gap-y-3 text-sm font-medium">
          <a href="#transcript" className="editorial-link editorial-numeric py-1 hover:text-primary">
            <MessagesSquare size={16} aria-hidden="true" className="text-burgundy" />
            {turns.length} câu hỏi
          </a>
          <a href="#rubric" className="editorial-link editorial-numeric py-1 hover:text-primary">
            <BookOpen size={16} aria-hidden="true" className="text-burgundy" />
            {axes.length} tiêu chí
          </a>
        </div>
        <button type="button" onClick={onCouncil} className="editorial-link mt-4 text-sm font-semibold text-primary">
          Xem góc nhìn hội đồng <ArrowDownRight size={16} aria-hidden="true" />
        </button>
      </HeroFadeUp>
      <HeroFadeUp delay={0.1} className="border-t border-border-strong pt-6 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-10">
        <div className="flex flex-wrap items-center gap-x-8 gap-y-4">
          <div>
            <p className={label}>Điểm tổng quan · DEMO</p>
            <strong className="editorial-numeric mt-1 block text-4xl font-semibold tracking-tight text-primary">{demoOverview}</strong>
          </div>
          <section className="min-w-[12rem] flex-1">
            <h2 className={label}>Nhận xét hệ thống</h2>
            <p className="mt-1.5 text-lg font-semibold leading-snug tracking-tight">{overall_feedback}</p>
          </section>
        </div>
        <div className="mt-5 grid gap-5 border-t pt-5 sm:grid-cols-2 sm:gap-8">
          {highlights.map(({ id, title, icon: Icon, iconClass }) => (
            <section key={id} className="flex flex-col items-start">
              <h3 className="flex items-center gap-2 text-sm font-semibold">
                <Icon size={16} aria-hidden="true" className={iconClass} />{title}
              </h3>
              <p className="mt-1.5 flex-1 text-sm leading-6 text-muted-foreground">{dimensions[id].rationale}</p>
              <button type="button" onClick={() => onEvidence(id)}
                className="editorial-link mt-2 py-1 text-xs font-semibold text-primary">
                Xem minh chứng {id} <ArrowDownRight size={14} aria-hidden="true" />
              </button>
            </section>
          ))}
        </div>
      </HeroFadeUp>
    </div>
  )
}

const axes = [
  { id: 'D1', title: 'Nghiên cứu', x: 50, y: 8 },
  { id: 'D2', title: 'Lập luận', x: 86, y: 36 },
  { id: 'D3', title: 'Bằng chứng', x: 73, y: 90 },
  { id: 'D4', title: 'Phản hồi', x: 27, y: 90 },
  { id: 'D5', title: 'Phản biện', x: 14, y: 36 },
] as const

function point(index: number, level: number) {
  const angle = index * 2 * Math.PI / axes.length
  const radius = 104 * level / 4
  return [220 + Math.sin(angle) * radius, 166 - Math.cos(angle) * radius]
}

function Radar({ selected, select }: { selected: Criterion; select: (id: Criterion) => void }) {
  const reduced = useReducedMotion()
  const vertices = axes.map(({ id }, index) => {
    const { score } = demoAssessment.dimensions[id]
    return typeof score === 'number' ? point(index, score) : null
  })
  return (
    <div className="relative mx-auto aspect-[440/330] w-full max-w-[31rem]">
      <svg viewBox="0 0 440 330" aria-hidden="true" className="absolute inset-0 w-full overflow-visible">
        {[4, 3, 2, 1].map(level => (
          <polygon key={level} points={axes.map((_, i) => point(i, level).join(',')).join(' ')}
            className="fill-primary/[0.025] stroke-border-strong" />
        ))}
        {axes.map(({id}, i) => {
          const [x, y] = point(i, 4)
          return <line key={id} x1="220" y1="166" x2={x} y2={y} className={selected === id ? 'stroke-primary' : 'stroke-border-strong'} strokeDasharray="3 4" />
        })}
        <motion.g style={{ transformOrigin: '220px 166px' }}
          initial={reduced ? false : { scale: 0.65, opacity: 0 }}
          whileInView={{ scale: 1, opacity: 1 }} viewport={{ once: true }}
          transition={{ duration: reduced ? 0 : 0.7, ease: EDITORIAL_EASE }}>
          {vertices.every(Boolean) && (
            <polygon points={vertices.join(' ')} strokeWidth="2.5" strokeLinejoin="round" className="fill-primary/25 stroke-primary" />
          )}
          {vertices.map((vertex, i) => {
            if (!vertex) return null
            const { id } = axes[i]
            const active = selected === id
            return (
              <g key={id} transform={'translate(' + vertex.join(' ') + ')'} onClick={() => select(id)} className="group cursor-pointer">
                <circle r="17" className={active ? 'fill-primary/20' : 'fill-transparent group-hover:fill-primary/10'} />
                <circle r={active ? 8 : 5} strokeWidth="2.5" className="fill-primary stroke-card" />
              </g>
            )
          })}
        </motion.g>
      </svg>
      <dl className="pointer-events-none absolute inset-0">
        {axes.map(({id, title, x, y}) => (
          <div key={id} className="absolute -translate-x-1/2 -translate-y-1/2" style={{ left: x + '%', top: y + '%' }}>
            <dt>
              <button type="button" aria-pressed={selected === id} aria-controls="criterion-detail"
                aria-label={names[id] + ' · ' + id + ' · ' + demoAssessment.dimensions[id].score + ' trên 4'}
                onClick={() => select(id)}
                className={'pointer-events-auto min-h-11 rounded-md px-1 py-1 text-[11px] font-semibold whitespace-nowrap transition-colors sm:px-2 sm:text-sm ' +
                  (selected === id ? 'bg-btn-primary text-primary-foreground' : 'hover:bg-muted')}>
                <span className="mr-1 hidden text-[10px] opacity-85 sm:inline">{id}</span>{title}
                <span className="editorial-numeric mt-0.5 block">{demoAssessment.dimensions[id].score} / 4</span>
              </button>
            </dt>
            <dd className="sr-only">{id}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

function Evidence({
  id,
  current,
  select,
  onJumpToTurn,
}: {
  id: Criterion
  current: number
  select: (id: Criterion, turn?: number) => void
  onJumpToTurn: (turnIndex: number) => void
}) {
  const reduced = useReducedMotion()
  const { score, rationale, evidence_turns } = demoAssessment.dimensions[id]
  const turn = demoTurns.find(item => item.turn_index === current)
  const turnExpert = turn ? COUNCIL_EXPERT_BY_ROLE[turn.agent_role] : null
  const TurnExpertIcon = turnExpert ? EXPERT_ICONS[turnExpert.iconKey] : null
  const related = axes.filter(axis => axis.id !== id && demoAssessment.dimensions[axis.id].evidence_turns.includes(current))
  return (
    <motion.div initial={reduced ? false : { opacity: 0, y: 5 }}
      animate={{ opacity: 1, y: 0 }} transition={{ duration: reduced ? 0 : 0.26, ease: EDITORIAL_EASE }}>
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-burgundy">Tiêu chí {id} · Phiên mẫu</p>
          <h3 className="mt-2 text-lg font-bold tracking-tight sm:text-xl">{names[id]}</h3>
        </div>
        <p className="editorial-numeric shrink-0 text-sm font-medium text-muted-foreground"><strong className="text-3xl font-bold text-primary">{score}</strong> / 4</p>
      </div>
      <p className="mt-3 text-sm leading-6">{rationale}</p>
      <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t pt-5">
        <h4 className="text-base font-bold tracking-tight">Câu hỏi và trích đoạn theo tiêu chí</h4>
        <div className="flex gap-1">
          {evidence_turns.map(number => (
            <button key={number} type="button" aria-pressed={current === number} onClick={() => select(id, number)}
              className="editorial-numeric rounded-sm px-2.5 py-2 text-xs font-semibold text-muted-foreground transition-colors hover:bg-muted aria-pressed:bg-primary/10 aria-pressed:text-burgundy">
              Câu {number}
            </button>
          ))}
        </div>
      </div>
      {turn && turnExpert && TurnExpertIcon && (
        <motion.div key={current} initial={reduced ? false : { opacity: 0 }} animate={{ opacity: 1 }}
          transition={{ duration: reduced ? 0 : 0.22 }} className="mt-3 text-sm leading-6">
          <p
            style={{ color: `var(${turnExpert.accentVar})` }}
            className="mb-1 inline-flex items-center gap-1.5 text-xs font-semibold leading-5"
          >
            <TurnExpertIcon size={13} strokeWidth={1.8} aria-hidden="true" />
            <span>{turnExpert.name} hỏi</span>
          </p>
          <p className="font-medium">{turn.raw_ai_question}</p>
          <blockquote className="mt-3 flex items-start gap-3 rounded-sm bg-background p-4 text-muted-foreground">
            <Quote size={18} aria-hidden="true" className="mt-1 shrink-0 text-primary" />
            <div className="min-w-0 flex-1">
              <p className="mb-1 text-xs font-semibold text-burgundy">Trích đoạn câu trả lời</p>
              <p className="line-clamp-2">{turn.student_answer ?? 'Chưa trả lời'}</p>
              <button
                type="button"
                onClick={() => onJumpToTurn(turn.turn_index)}
                className="editorial-link mt-2 text-xs font-semibold text-primary"
              >
                Xem đầy đủ <ArrowDownRight size={14} aria-hidden="true" />
              </button>
            </div>
          </blockquote>
        </motion.div>
      )}
      {related.length > 0 && (
        <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          <span className="text-muted-foreground">Tiêu chí liên quan</span>
          {related.map(axis => (
            <button key={axis.id} type="button" onClick={() => select(axis.id, current)}
              className="editorial-link py-1 font-semibold text-burgundy">{axis.id} · {axis.title}</button>
          ))}
        </div>
      )}
    </motion.div>
  )
}

const shortTitles = {
  RESEARCH_AGENT: 'Nội dung',
  METHOD_AGENT: 'Phương pháp',
  CRITICAL_REVIEWER: 'Lập luận',
} as const

// Explanatory copy for the fixed example only. Scores and cited turns come from the rubric fixture.
const answerNotes: Record<string, Partial<Record<Criterion, string>>> = {
  'sample-1': {
    D1: 'Em đã nêu rõ mục tiêu dự báo tồn kho, đối tượng là từng sản phẩm và chu kỳ là một tuần. Câu trả lời chưa nêu dữ liệu được thu thập trong bao lâu.',
  },
  'sample-2': {
    D1: 'Em xác định rõ 8 tuần cuối là giai đoạn kiểm thử. Để làm rõ phạm vi dữ liệu, em có thể nêu thêm khoảng thời gian dùng để huấn luyện.',
    D2: 'Em giải thích được vì sao phải chia theo thời gian để tránh dùng dữ liệu tương lai. Một ví dụ về cách chia sai sẽ làm lập luận thuyết phục hơn.',
    D3: 'Em nêu mức giảm từ 18% xuống 14% nhưng chưa cho biết đó là chỉ số sai số nào và cách tính. Vì vậy, người nghe chưa thể kiểm chứng mức cải thiện.',
  },
  'sample-3': {
    D4: 'Em trả lời trực tiếp rằng chưa thể khẳng định mô hình dự báo tốt mùa lễ, giải thích lý do và nêu cách kiểm tra tiếp theo.',
    D5: 'Em nhận ra giới hạn của dữ liệu một năm và đề xuất kiểm thử trên nhiều năm. Em có thể nói rõ sẽ so sánh sai số giữa những mùa lễ nào.',
  },
}

function CouncilFeedback({
  index,
  onSelectIndex,
  onEvidence,
  onJumpToTurn,
}: {
  index: number
  onSelectIndex: (next: number) => void
  onEvidence: (id: Criterion, turn: number) => void
  onJumpToTurn: (turnIndex: number) => void
}) {
  const reduced = useReducedMotion()
  const expert = COUNCIL_EXPERTS[index]
  const turn = demoTurns.find(item => item.agent_role === expert.id)
  const notes = turn ? axes.filter(({ id }) =>
    demoAssessment.dimensions[id].evidence_turns.includes(turn.turn_index)) : []

  return (
    <div className="grid gap-7 p-5 sm:p-7 lg:grid-cols-[0.95fr_1.05fr] lg:gap-10 lg:p-8">
      <div className="min-w-0">
        <p className="flex items-center gap-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-burgundy">
          <span aria-hidden="true" className="h-0.5 w-7 bg-primary" />Phiên mẫu · DEMO
        </p>
        <h2 id="council-title" className="mt-3 text-xl font-bold tracking-tight sm:text-2xl">Góc nhìn hội đồng</h2>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">Chọn chuyên gia để đối chiếu câu trả lời với từng tiêu chí.</p>
        <div role="group" aria-label="Chọn chuyên gia" className="mt-6 grid max-w-md grid-cols-3 items-start gap-1 sm:gap-3">
          {COUNCIL_EXPERTS.map((member, i) => {
            const active = i === index
            const Icon = EXPERT_ICONS[member.iconKey]
            const accent = `var(${member.accentVar})`
            const soft = `var(${member.softVar})`
            return (
              <button key={member.id} type="button" aria-controls="council-feedback"
                aria-pressed={active} aria-label={member.name}
                onClick={() => onSelectIndex(i)}
                className="group relative flex flex-col items-center gap-3 pb-3 text-[11px] font-semibold sm:text-sm">
                <span
                  style={
                    active
                      ? { borderColor: accent, backgroundColor: soft, color: accent }
                      : { color: accent }
                  }
                  className={'grid size-12 place-items-center rounded-full border transition-colors duration-200 sm:size-14 ' +
                    (active ? 'shadow-surface' : 'border-border-strong bg-card group-hover:bg-muted/50')}
                >
                  <Icon size={22} strokeWidth={1.7} aria-hidden="true" />
                </span>
                <span
                  style={active ? { color: accent } : undefined}
                  className={active ? 'font-bold' : 'text-muted-foreground group-hover:text-foreground'}
                >
                  {shortTitles[member.id]}
                </span>
                {active && <motion.span aria-hidden="true" layoutId="active-council-expert"
                  style={{ backgroundColor: accent }}
                  transition={{ duration: reduced ? 0 : 0.26, ease: EDITORIAL_EASE }}
                  className="absolute bottom-0 h-0.5 w-8" />}
              </button>
            )
          })}
        </div>
        {turn && (
          <motion.div key={turn.turn_id} initial={reduced ? false : { opacity: 0, y: 5 }}
            animate={{ opacity: 1, y: 0 }} transition={{ duration: reduced ? 0 : 0.24, ease: EDITORIAL_EASE }}
            className="mt-6 border-t pt-5">
            <p
              style={{ color: `var(${expert.accentVar})` }}
              className="editorial-numeric text-xs font-semibold"
            >
              Câu {turn.turn_index} · {expert.name}
            </p>
            <h3 className="mt-2 text-base font-semibold leading-snug tracking-tight sm:text-lg">{turn.raw_ai_question}</h3>
            <blockquote
              style={{ borderLeftColor: `var(${expert.accentVar})` }}
              className="mt-4 rounded-sm border border-border border-l-2 bg-background px-4 py-3.5 text-sm leading-6"
            >
              <p className="mb-1 text-xs font-semibold text-burgundy">Trích đoạn câu trả lời</p>
              <p className="line-clamp-2 text-muted-foreground">{turn.student_answer ?? 'Chưa trả lời'}</p>
              <button
                type="button"
                onClick={() => onJumpToTurn(turn.turn_index)}
                className="editorial-link mt-2 text-xs font-semibold text-primary"
              >
                Xem đầy đủ <ArrowDownRight size={14} aria-hidden="true" />
              </button>
            </blockquote>
          </motion.div>
        )}
      </div>
      <div id="council-feedback" aria-live="polite" className="min-w-0 border-t pt-6 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-10">
        <motion.div key={expert.id} initial={reduced ? false : { y: 6, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }} transition={{ duration: reduced ? 0 : 0.3, ease: EDITORIAL_EASE }}>
          <h3 className="text-xl font-bold tracking-tight">Vì sao có số điểm này?</h3>
          <p className="mt-2 text-sm leading-6 text-muted-foreground">
            Điểm của từng tiêu chí trong phiên mẫu. Chọn tiêu chí để đối chiếu trên radar.
          </p>
          {turn && notes.length ? (
            <div className="mt-4 divide-y border-t">
              {notes.map(({ id }) => {
                const { score, evidence_turns, rationale } = demoAssessment.dimensions[id]
                const explanation = answerNotes[turn.turn_id]?.[id]
                return (
                  <section key={id} className="py-4">
                    <h4>
                      <button type="button" onClick={() => onEvidence(id, turn.turn_index)}
                        aria-label={'Xem minh chứng ' + id + ' cho câu ' + turn.turn_index}
                        className="group flex w-full items-center gap-2 text-left text-sm font-semibold transition-colors hover:text-primary">
                        <span className="text-xs font-bold text-primary">{id}</span>
                        <span className="flex-1">{names[id]}</span>
                        <span className="editorial-numeric shrink-0 text-lg text-burgundy">
                          {score}<span className="text-xs font-normal text-muted-foreground"> / 4</span>
                        </span>
                        <ArrowUpRight size={15} aria-hidden="true" className="text-burgundy transition-transform motion-safe:group-hover:-translate-y-0.5" />
                      </button>
                    </h4>
                    <p className="mt-1.5 text-sm leading-6">{explanation ?? rationale}</p>
                    {evidence_turns.length > 1 && (
                      <p className="mt-2 text-xs leading-5 text-muted-foreground">
                        Điểm {id} dựa trên cả câu {evidence_turns.join(' và câu ')}.
                      </p>
                    )}
                  </section>
                )
              })}
            </div>
          ) : <p className="mt-4 text-sm text-muted-foreground">Chưa có nhận xét cho câu trả lời này.</p>}
        </motion.div>
      </div>
    </div>
  )
}

type AnalysisTab = 'rubric' | 'council'
const ANALYSIS_TABS: readonly { id: AnalysisTab; label: string }[] = [
  { id: 'rubric', label: 'Theo tiêu chí' },
  { id: 'council', label: 'Góc nhìn hội đồng' },
]

function RubricExample({ onJumpToTurn }: { onJumpToTurn: (turnIndex: number) => void }) {
  const reduced = useReducedMotion()
  const [activeTab, setActiveTab] = useState<AnalysisTab>('rubric')
  const [selected, setSelected] = useState<Criterion>('D3')
  const [current, setCurrent] = useState(demoAssessment.dimensions.D3.evidence_turns[0])
  const [expertIndex, setExpertIndex] = useState(0)
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([])

  function select(id: Criterion, turn = demoAssessment.dimensions[id].evidence_turns[0]) {
    setSelected(id)
    setCurrent(turn)
  }

  function showEvidence(id: Criterion, turn?: number) {
    setActiveTab('rubric')
    select(id, turn)
    window.requestAnimationFrame(() => {
      const panel = document.getElementById('criterion-detail')
      panel?.focus({ preventScroll: true })
      panel?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' })
    })
  }

  function showCouncil() {
    setActiveTab('council')
    window.requestAnimationFrame(() => {
      const card = document.getElementById('rubric')
      card?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' })
    })
  }

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, idx: number) {
    let nextIdx: number | null = null
    if (event.key === 'ArrowRight') nextIdx = (idx + 1) % ANALYSIS_TABS.length
    else if (event.key === 'ArrowLeft') nextIdx = (idx - 1 + ANALYSIS_TABS.length) % ANALYSIS_TABS.length
    else if (event.key === 'Home') nextIdx = 0
    else if (event.key === 'End') nextIdx = ANALYSIS_TABS.length - 1
    if (nextIdx !== null) {
      event.preventDefault()
      setActiveTab(ANALYSIS_TABS[nextIdx].id)
      tabRefs.current[nextIdx]?.focus()
    }
  }

  return (
    <>
      <Overview onEvidence={showEvidence} onCouncil={showCouncil} />
      <ScrollReveal id="rubric" delay={0.12} className="mt-9">
        <Card className="border-t-2 border-t-primary shadow-elevated">
          <div
            role="tablist"
            aria-label="Phân tích kết quả"
            className="flex flex-wrap border-b border-border bg-muted/40 px-2 sm:px-5"
          >
            {ANALYSIS_TABS.map((tab, idx) => {
              const isSelected = activeTab === tab.id
              return (
                <button
                  key={tab.id}
                  ref={el => { tabRefs.current[idx] = el }}
                  id={`analysis-tab-${tab.id}`}
                  role="tab"
                  type="button"
                  aria-selected={isSelected}
                  aria-controls={`analysis-panel-${tab.id}`}
                  tabIndex={isSelected ? 0 : -1}
                  onClick={() => setActiveTab(tab.id)}
                  onKeyDown={e => handleTabKeyDown(e, idx)}
                  className={
                    'relative min-h-11 px-4 py-3 text-sm font-semibold transition-colors ' +
                    (isSelected ? 'text-primary' : 'text-muted-foreground hover:text-foreground')
                  }
                >
                  <span>{tab.label}</span>
                  {isSelected && (
                    <motion.span
                      aria-hidden="true"
                      layoutId="result-analysis-tab-rule"
                      transition={{ duration: reduced ? 0 : 0.24, ease: EDITORIAL_EASE }}
                      className="absolute right-2 bottom-0 left-2 h-0.5 bg-primary"
                    />
                  )}
                </button>
              )
            })}
          </div>

          {activeTab === 'rubric' ? (
            <div
              role="tabpanel"
              id="analysis-panel-rubric"
              aria-labelledby="analysis-tab-rubric"
              className="grid lg:grid-cols-[0.95fr_1.05fr]"
            >
              <div className="min-w-0 border-b bg-[radial-gradient(ellipse_at_center,var(--adc-mesh-rose),transparent_72%)] py-6 sm:px-5 lg:border-r lg:border-b-0">
                <div className="mb-5 text-center">
                  <h2 className={heading}>Đánh giá theo tiêu chí</h2>
                  <p className="mt-2 px-3 text-xs leading-5 text-muted-foreground">Rubric 3 · Chọn tiêu chí để xem câu hỏi và trích đoạn</p>
                </div>
                <Radar selected={selected} select={select} />
              </div>
              <div id="criterion-detail" tabIndex={-1} aria-live="polite" className="flex min-w-0 flex-col justify-between gap-5 p-5 sm:p-7 lg:p-8">
                <Evidence key={selected} id={selected} current={current} select={select} onJumpToTurn={onJumpToTurn} />
                <a href="#transcript" className="editorial-link w-fit text-sm font-semibold text-primary">
                  Xem lịch sử hỏi đáp <ArrowDownRight size={16} aria-hidden="true" />
                </a>
              </div>
            </div>
          ) : (
            <div
              role="tabpanel"
              id="analysis-panel-council"
              aria-labelledby="analysis-tab-council"
            >
              <CouncilFeedback
                index={expertIndex}
                onSelectIndex={setExpertIndex}
                onEvidence={showEvidence}
                onJumpToTurn={onJumpToTurn}
              />
            </div>
          )}
        </Card>
      </ScrollReveal>
    </>
  )
}

function TranscriptEntry({
  turn,
  expanded,
  onToggle,
  highlighted,
}: {
  turn: typeof demoTurns[number]
  expanded: boolean
  onToggle: () => void
  highlighted: boolean
}) {
  const answerId = useId()
  const expert = COUNCIL_EXPERT_BY_ROLE[turn.agent_role]
  const ExpertIcon = EXPERT_ICONS[expert.iconKey]
  const accent = `var(${expert.accentVar})`

  return (
    <li
      id={'transcript-turn-' + turn.turn_index}
      tabIndex={-1}
      className={
        'grid gap-y-2 py-6 [overflow-wrap:anywhere] transition-colors lg:grid-cols-[16rem_minmax(0,1fr)] lg:gap-x-8 ' +
        (highlighted ? 'rounded-sm bg-status-info-soft/60 px-3 -mx-3' : '')
      }
    >
      <div className="text-xs font-medium leading-5 text-muted-foreground lg:row-span-2">
        <span style={{ color: accent }} className="editorial-numeric mr-2 font-bold lg:mb-1 lg:block">
          Câu {turn.turn_index}
        </span>
        <span style={{ color: accent }} className="inline-flex items-center gap-1.5 font-semibold">
          <ExpertIcon size={13} strokeWidth={1.8} aria-hidden="true" />
          <span>{expert.name}</span>
        </span>
      </div>
      <p>
        <button type="button" aria-expanded={expanded} aria-controls={answerId}
          onClick={onToggle}
          className="flex w-full items-start justify-between gap-4 text-left font-medium whitespace-pre-wrap transition-colors hover:text-primary">
          {turn.raw_ai_question}
          <ChevronDown aria-hidden="true" size={18} className={'mt-1 text-burgundy transition-transform ' + (expanded ? 'rotate-180' : '')} />
        </button>
      </p>
      <div id={answerId} hidden={!expanded} className="editorial-prose mt-1 border-l-2 pl-4 text-sm text-muted-foreground">
        <strong className="text-xs font-semibold">
          Sinh viên{turn.input_mode && ' · ' + (INPUT_MODE_LABELS[turn.input_mode] ?? turn.input_mode)}
        </strong>
        <p className="mt-1 whitespace-pre-wrap">{turn.student_answer ?? 'Chưa trả lời'}</p>
      </div>
    </li>
  )
}

function SessionResult({ id, example }: { id: string | null; example: boolean }) {
  const reduced = useReducedMotion()
  const [session, setSession] = useState<Transcript>()
  const [error, setError] = useState(false)
  const [empty, setEmpty] = useState(example)
  const [collapsedTurns, setCollapsedTurns] = useState<Record<number, boolean>>({})
  const [highlightedTurn, setHighlightedTurn] = useState<number | null>(null)

  useEffect(() => {
    if (highlightedTurn === null) return
    const timer = window.setTimeout(() => setHighlightedTurn(null), 2200)
    return () => window.clearTimeout(timer)
  }, [highlightedTurn])

  function handleJumpToTurn(turnIndex: number) {
    setCollapsedTurns(prev => (prev[turnIndex] ? { ...prev, [turnIndex]: false } : prev))
    setHighlightedTurn(turnIndex)
    window.requestAnimationFrame(() => {
      const target = document.getElementById('transcript-turn-' + turnIndex)
      target?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'center' })
      target?.focus({ preventScroll: true })
    })
  }

  useEffect(() => {
    if (example) return
    let active = true
    const api = createApi('STUDENT')
    async function load() {
      try {
        const selected = id ?? (await api.getRecentSessions())
          .filter(item => item.status === 'COMPLETED' && !isHistoryExample(item.thesis_id))
          .sort((a, b) => Date.parse(b.ended_at!) - Date.parse(a.ended_at!))[0]?.session_id
        if (!active) return
        if (!selected) {
          setEmpty(true)
          return
        }
        const transcript = await api.getSession(selected)
        if (active) setSession(transcript)
      } catch {
        if (active) setError(true)
      }
    }
    void load()
    return () => { active = false }
  }, [id, example])

  if (error) {
    return (
      <p role="alert" className="rounded-sm border-l-2 border-status-danger bg-status-danger-soft px-4 py-3 text-sm font-medium text-status-danger">
        Không tìm thấy phiên phản biện. Hãy kiểm tra lại liên kết hoặc mở phiên gần đây.
      </p>
    )
  }
  if (!empty && !session) return <p role="status" className="py-4 text-sm text-muted-foreground">Đang tải kết quả…</p>
  if (session && session.status !== 'COMPLETED') return (
    <p className="rounded-sm border-l-2 border-status-warning bg-status-warning-soft px-4 py-3 text-sm text-foreground">
      Phiên này chưa có kết quả. <Link to={'/defense/' + session.session_id} className="editorial-link font-semibold text-primary">Xem phiên</Link>
    </p>
  )
  if (!session && !example && isHttpApiMode()) {
    return (
      <section className="rounded-sm border border-border border-l-2 border-l-status-info bg-card p-5 shadow-surface sm:p-6">
        <h2 className="text-base font-bold tracking-tight text-foreground sm:text-lg">
          Chưa có phiên hoàn thành
        </h2>
        <p className="editorial-prose mt-2 text-sm text-muted-foreground sm:text-[15px]">
          Khi bạn kết thúc một phiên phản biện, toàn văn hỏi đáp và trạng thái chờ đánh giá sẽ hiển thị tại đây.
        </p>
        <Link className="editorial-link mt-4 text-sm font-semibold text-primary" to="/history">
          Xem lịch sử phiên <ArrowRight size={16} aria-hidden="true" />
        </Link>
      </section>
    )
  }
  const turns = session?.turns ?? demoTurns
  return (
    <>
      {session ? (
        <section className="rounded-sm border border-border border-l-2 border-l-status-info bg-card p-5 shadow-surface sm:p-6">
          <h2 className="text-base font-bold tracking-tight text-foreground sm:text-lg">
            {isHistoryExample(session.thesis_id) ? 'Phiên mẫu chưa có đánh giá' : 'Chưa có đánh giá cho phiên này'}
          </h2>
          <p className="editorial-prose mt-2 text-sm text-muted-foreground sm:text-[15px]">
            {isHistoryExample(session.thesis_id)
              ? 'Lịch sử hỏi đáp bên dưới thuộc phiên mẫu đã chọn. Phiên mẫu này chưa có đánh giá.'
              : 'Chưa có đánh giá cho phiên này. Bạn có thể xem lại từng câu hỏi và câu trả lời bên dưới.'}
          </p>
          <Link
            className="editorial-link mt-4 text-sm font-semibold text-primary"
            to={'/result?example=rubric&from=' + encodeURIComponent(session.session_id)}
          >
            Xem ví dụ chấm điểm một phiên khác <ArrowRight size={16} aria-hidden="true" />
          </Link>
        </section>
      ) : <RubricExample onJumpToTurn={handleJumpToTurn} />}
      <ScrollReveal id="transcript" tabIndex={-1} viewport={{ once: true, amount: 'some' }} className="mt-12 border-t border-border-strong pt-7">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className={heading}>Lịch sử hỏi đáp</h2>
          <p className="editorial-numeric text-xs text-muted-foreground">
            {session ? new Date(session.started_at).toLocaleString('vi-VN') : 'Phiên mẫu'} · {turns.length} lượt
          </p>
        </div>
        <ol className="mt-4 divide-y border-y">
          {[...turns].sort((a,b) => a.turn_index - b.turn_index).map(turn => (
            <TranscriptEntry
              key={turn.turn_id}
              turn={turn}
              expanded={!collapsedTurns[turn.turn_index]}
              onToggle={() => setCollapsedTurns(prev => ({ ...prev, [turn.turn_index]: !prev[turn.turn_index] }))}
              highlighted={highlightedTurn === turn.turn_index}
            />
          ))}
        </ol>
        {session && <Link className="editorial-link mt-6 text-sm font-semibold text-primary" to={'/defense/' + session.session_id}>Xem lại phiên <ArrowRight size={16} aria-hidden="true" /></Link>}
      </ScrollReveal>
    </>
  )
}

export function StudentResultPage({
  id,
  example,
  backLink,
  headerAside,
}: {
  id: string | null
  example: boolean
  backLink?: ReactNode
  headerAside?: ReactNode
}) {
  return (
    <article className="relative isolate mx-auto min-w-0 max-w-6xl">
      <div className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-80 opacity-50 [mask-image:radial-gradient(ellipse_at_38%_45%,black_10%,transparent_72%)]">
        <HeroAmbientMesh />
      </div>
      <div className="mb-7 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          {backLink && <div className="mb-3">{backLink}</div>}
          <ReportTitle />
        </div>
        {headerAside && <div className="w-full min-w-0 sm:w-auto">{headerAside}</div>}
      </div>
      <SessionResult key={example ? 'example:rubric' : 'session:' + id} id={id} example={example} />
      <Link to="/" className="editorial-link mt-8 text-sm font-semibold text-primary"><ArrowLeft size={16} aria-hidden="true" /> Về trang tải tài liệu</Link>
    </article>
  )
}
