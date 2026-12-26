import { useRef, useState } from 'react'
import { BookOpen, LockKeyhole, MessagesSquare } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import type { Rubric3Assessment as Result, DimensionEvaluation } from '@/types/contract'
import { blank, difference, keys, rubric, scores, validate, type Detail, type Draft, type View } from './workflow'

const roles = {
  RESEARCH_AGENT: ['Nghiên cứu','bg-blue-50 text-blue-700'],
  METHOD_AGENT: ['Phương pháp','bg-emerald-50 text-emerald-700'],
  CRITICAL_REVIEWER: ['Phản biện','bg-amber-50 text-amber-800'],
}
const panel = 'rounded-lg border border-slate-200 bg-white p-5 space-y-4 min-w-0'
function jump(i: number) {
  const el = document.getElementById('turn-' + i)
  el?.focus()
  el?.scrollIntoView({block:'center'})
}

export function TranscriptViewer({turns}: Pick<Detail,'turns'>) {
  return <aside className={panel + ' lg:sticky lg:top-4 lg:max-h-[calc(100vh-2rem)] overflow-y-auto'}>
    <h2 className="flex items-center gap-2 font-semibold"><MessagesSquare size={18}/> Biên bản phản biện · {turns.length} lượt</h2>
    {!turns.length && <p>Chưa có nội dung hội thoại.</p>}
    {turns.map(t => <article key={t.turn_id} tabIndex={-1} id={'turn-'+t.turn_index}
      className="space-y-3 border-t pt-4 text-sm leading-6 whitespace-pre-wrap break-words focus:outline-blue-600">
      <div className="flex items-center gap-3 text-xs font-medium">Lượt {t.turn_index}
        <span className={'rounded px-2 py-1 '+roles[t.agent_role][1]}>Agent · {roles[t.agent_role][0]}</span></div>
      <p className="font-medium">{t.raw_ai_question}</p>
      <div className="rounded-md bg-slate-50 p-3"><strong className="block text-xs text-slate-600">Sinh viên</strong>
        {t.student_answer || 'Chưa có câu trả lời được ghi nhận.'}</div>
      {t.evidence_chunks.map(c => <details key={c.chunk_id}>
        <summary className="cursor-pointer text-blue-800">Khóa luận · Trang {c.page_number}</summary>
        <blockquote className="border-l-2 pl-3">{c.snippet}</blockquote></details>)}
    </article>)}
  </aside>
}

function ReadOnly({label, value}: {label:string, value:DimensionEvaluation}) {
  return <div className="rounded-md bg-slate-50 p-3 text-sm break-words">
    <p className="font-semibold">{label} · {value.score}</p>
    <p className="my-2 whitespace-pre-wrap">{value.rationale}</p>
    {value.evidence_turns.map(i => <button type="button" className="mr-3 cursor-pointer text-blue-800 underline"
      key={i} onClick={()=>jump(i)}>Lượt {i}</button>)}
  </div>
}

export function Review({view, save}: {view:View, save:(value:Result)=>Promise<void>}) {
  const {detail,ai} = view
  const {independent,final,turns} = detail
  const [draft,setDraft] = useState<Draft>(()=>independent ? structuredClone(independent.dimensions) : blank())
  const [feedback,setFeedback] = useState(independent?.overall_feedback ?? '')
  const [reason,setReason] = useState('')
  const [errors,setErrors] = useState<string[]>([])
  const [busy,setBusy] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const editing = !final && (!independent || !!ai) && turns.length > 0
  const action = independent ? 'Phê duyệt kết quả cuối' : 'Nộp và khóa điểm độc lập'
  async function confirm() {
    if (!editing || busy) return
    dialog.current?.close()
    setBusy(true)
    try {
      await save({session_id:detail.session_id, scorer_type:independent?'FINAL_POST_HITL':'LECTURER_INDEPENDENT',
        dimensions:structuredClone(draft) as Result['dimensions'], overall_feedback:feedback,
        ...(independent ? {override_reason:reason} : {})})
    } catch {
      setErrors(['Chưa xác nhận được kết quả. Hãy kiểm tra lại trạng thái phiên trước khi gửi lại.'])
      setBusy(false)
    }
  }
  return <div className="grid items-start gap-5 lg:grid-cols-[2fr_3fr]">
    <TranscriptViewer turns={turns}/>
    <form className="min-w-0 space-y-4" onSubmit={e=>{
      e.preventDefault()
      const issues = validate(draft,turns,independent ? reason : undefined)
      setErrors(issues)
      if (editing && !busy && !issues.length) dialog.current?.showModal()
    }}>
      <section className={panel}>
        <h2 className="flex gap-2 items-center font-semibold"><BookOpen size={18}/>Rubric 3 · {final?'Đã phê duyệt và khóa':independent?'Đã khóa điểm độc lập':'Chấm độc lập'}</h2>
        <p className="text-sm text-slate-600">{!independent?'Chấm theo đóng góp của sinh viên. Chỉ xem kết quả AI sau khi nộp và khóa điểm.':
          !ai?'Đang chờ kết quả AI chính thức. Hãy kiểm tra lại sau.':
          final?'Ba bản kết quả được hiển thị riêng.':'Đối chiếu AI với điểm độc lập. Bản cuối khởi tạo từ điểm của bạn, có thể hiệu chỉnh từng tiêu chí.'}</p>
        {editing && <p className="text-xs leading-5">NE-O · Thiếu cơ hội đánh giá. NE-V · Chưa thể xác minh. Phản hồi yếu không mặc định là NE.</p>}
      </section>
      {keys.map(k=>{
        const [title,...items] = rubric[k]
        const d = draft[k]
        const patch = (part:Partial<Draft[typeof k]>)=>setDraft({...draft,[k]:{...d,...part}})
        const delta = ai && independent ? difference(ai.dimensions[k].score,independent.dimensions[k].score) : null
        return <section key={k} className={panel}>
          <h3 className="font-semibold">{k} · {title}</h3>
          <details className="text-sm text-slate-600"><summary className="cursor-pointer">Hướng dẫn · {items.length} chỉ báo</summary>
            {items.map((v,i)=><p key={v} className="mt-2">{k}.{i+1} · {v}</p>)}</details>
          {independent && <div className="grid gap-2 sm:grid-cols-2">
            <ReadOnly label="Giảng viên độc lập" value={independent.dimensions[k]}/>
            {ai && <ReadOnly label="AI pre-HITL" value={ai.dimensions[k]}/>}
          </div>}
          {ai && <p className="text-xs text-slate-600">{delta===null?'Có mã NE · Không tính chênh lệch':'AI − giảng viên = '+delta}</p>}
          {final && <ReadOnly label="Kết quả cuối" value={final.dimensions[k]}/>}
          {editing && <fieldset className="space-y-3 text-sm" disabled={busy}>
            <legend className="mb-2 font-medium">{k} · {independent?'Điểm cuối':'Điểm độc lập'}</legend>
            <div className="grid grid-cols-6 gap-1">{scores.map(score=><label key={score} className="cursor-pointer">
              <input className="peer sr-only" type="radio" name={k} checked={d.score===score} onChange={()=>patch({score})}/>
              <span className="block rounded-md border py-2 text-center font-medium peer-focus-visible:ring-2 peer-checked:bg-slate-900 peer-checked:text-white">{score}</span>
            </label>)}</div>
            <label className="block">Lý do đánh giá {k} *
              <Textarea className="mt-1" value={d.rationale} onChange={e=>patch({rationale:e.target.value})}/></label>
            <p>Lượt bằng chứng · {d.evidence_turns.length} đã chọn · Bắt buộc với điểm 1–4</p>
            <div className="flex max-h-32 flex-wrap gap-2 overflow-auto">{turns.map(({turn_index:i})=>
              <div key={i} className="flex items-center gap-2 rounded border px-2 py-1">
                <input type="checkbox" aria-label={k+' chọn lượt '+i} checked={d.evidence_turns.includes(i)}
                  onChange={e=>patch({evidence_turns:e.target.checked?[...d.evidence_turns,i]:d.evidence_turns.filter(n=>n!==i)})}/>
                <button type="button" className="cursor-pointer underline" onClick={()=>jump(i)}>Lượt {i}</button>
              </div>)}</div>
          </fieldset>}
        </section>
      })}
      <section className={panel+' text-sm break-words'}>
        {independent && <p>Nhận xét độc lập · {independent.overall_feedback || 'Không có'}</p>}
        {ai && <p>Nhận xét AI · {ai.overall_feedback || 'Không có'}</p>}
        {final && <><p>Nhận xét cuối · {final.overall_feedback || 'Không có'}</p><p>Lý do phê duyệt · {final.override_reason}</p></>}
        {editing && <>
          <label className="block">Nhận xét chung<Textarea disabled={busy} value={feedback} onChange={e=>setFeedback(e.target.value)}/></label>
          {independent && <label className="block">Lý do giữ nguyên hoặc hiệu chỉnh *<Textarea disabled={busy} value={reason} onChange={e=>setReason(e.target.value)}/></label>}
          {!!errors.length && <ul role="alert" className="text-red-700">{errors.map(s=><li key={s}>{s}</li>)}</ul>}
          <Button disabled={busy} type="submit"><LockKeyhole/>{busy?'Đang gửi…':action}</Button>
          <dialog ref={dialog} aria-label={action} className="m-auto max-w-md rounded-lg p-6 backdrop:bg-slate-900/40">
            <h3 className="font-semibold">{action}?</h3>
            <p className="my-4">{keys.map(k=>k+' · '+draft[k].score).join('  /  ')}</p>
            <p className="mb-5">Bạn sẽ không thể chỉnh sửa bản điểm này sau khi khóa.</p>
            <Button type="button" variant="outline" onClick={()=>dialog.current?.close()}>Quay lại</Button>
            <Button type="button" className="ml-3" onClick={confirm}>Xác nhận</Button>
          </dialog>
        </>}
      </section>
    </form>
  </div>
}
