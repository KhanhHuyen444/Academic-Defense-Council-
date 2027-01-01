import type { AIAssessment, IndependentAssessment, IndependentDraft, LecturerIdentity } from '../review.types'
import { dimensions, scoreOptions } from '../review.workflow'
import styles from '../review.module.css'

type Scores = IndependentDraft['dimensions']
type Props = {
  independent: IndependentAssessment
  ai: AIAssessment
  scores: Scores
  onChange: (scores: Scores) => void
  indices: number[]
} & ({ lecturer: LecturerIdentity; identify: (value: LecturerIdentity) => void; inspect?: never }
  | { inspect: (index: number) => void; lecturer?: never; identify?: never })

export function FinalComparison({ independent, ai, scores, onChange, indices, lecturer, identify, inspect }: Props) {
  return <>
    <h3>Đối chiếu và hiệu chỉnh</h3>
    <p>So sánh mức <strong>Độc lập</strong> (đã khóa) với mức <strong>AI</strong> (sơ bộ) và chọn mức <strong>Mức cuối dự kiến</strong> cho từng tiêu chí. Diễn giải và dẫn chứng nhập tại đây sẽ hiển thị cho sinh viên.</p>
    <div className={styles.comparison}>
      {dimensions.map(code => {
        const row = scores[code]
        const own = independent.dimensions[code], model = ai.dimensions[code]
        const same = own.score === model.score
        const differed = row.score !== null && row.score !== ai.dimensions[code].score
        const patch = (changes: Partial<typeof row>) => onChange({ ...scores, [code]: { ...row, ...changes } })
        return <div key={code}>
          <div className={styles.compareLine}>
            <strong>{code}</strong>
            <span>Độc lập <b className="editorial-numeric">{independent.dimensions[code].score}</b></span>
            <span>AI <b className="editorial-numeric">{ai.dimensions[code].score}</b></span>
            <label>Mức cuối dự kiến <span className="sr-only">{code}</span>
              <select className="editorial-numeric" value={row.score ?? ''} onChange={e => patch({
                score: scoreOptions.find(score => String(score) === e.target.value) ?? null,
              })}>
                <option value="">Chọn mức</option>
                {scoreOptions.map(score => <option key={score} value={score}>{score}</option>)}
              </select>
            </label>
          </div>
          {inspect && <>
            <span className={same ? undefined : styles.diffTag}>{same ? 'Giống nhau' : 'Khác nhau'}</span>
            <details>
              <summary>Nhận xét và minh chứng {code}</summary>
              {[own, model].map((source, i) => <p className="whitespace-pre-wrap" key={i}>
                <strong>{i ? 'AI' : 'Độc lập'} · </strong>{source.rationale}
                {source.evidence_turns.map(index => <button type="button" key={index}
                  className="editorial-link ml-2" onClick={() => inspect(index)}>Xem lượt {index}</button>)}
              </p>)}
            </details>
          </>}
          {differed && <p className={styles.diffTag}>Đã hiệu chỉnh so với AI - cần ghi lý do hiệu chỉnh bên dưới.</p>}
          <details>
            <summary>Diễn giải và dẫn chứng {code}</summary>
            <label>Diễn giải {code}
              <textarea rows={2} value={row.rationale} onChange={e => patch({ rationale: e.target.value })} />
            </label>
            <fieldset className={styles.evidence}>
              <legend>Lượt dẫn chứng {code}</legend>
              {indices.map(index => <label key={index} className="editorial-numeric">
                <input type="checkbox" checked={row.evidence_turns.includes(index)}
                  onChange={e => patch({ evidence_turns: e.target.checked ?
                    [...row.evidence_turns, index].sort((a, b) => a - b) : row.evidence_turns.filter(i => i !== index) })} />
                {index}
              </label>)}
            </fieldset>
          </details>
        </div>
      })}
    </div>
    {lecturer && <fieldset className={styles.identity}>
      <legend>Giảng viên xác nhận · DEMO</legend>
      <p>Nhập thông tin giả lập. Danh tính chưa được xác thực.</p>
      <div>
        <label>Mã giảng viên
          <input required placeholder="Ví dụ: GV-DEMO-01" value={lecturer.id} onChange={e => identify({ ...lecturer, id: e.target.value })} />
        </label>
        <label>Tên hiển thị
          <input required placeholder="Ví dụ: TS. Nguyễn Văn Mẫu (DEMO)" value={lecturer.name} onChange={e => identify({ ...lecturer, name: e.target.value })} />
        </label>
      </div>
    </fieldset>}
  </>
}
