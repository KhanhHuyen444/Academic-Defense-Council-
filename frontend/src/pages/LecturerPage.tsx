import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { ArrowLeft, ArrowRight, RefreshCw } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Review } from '@/components/hitl/Review'
import { load, type HitlSource, type Session, type View } from '@/components/hitl/workflow'

export function SessionList({rows,open}: {rows:Session[],open:(row:Session)=>void}) {
  if (!rows.length) return <p role="status">Chưa có phiên được phân công.</p>
  return <Card className="gap-0 divide-y py-0 shadow-none">
    {rows.map(row=><article key={row.session_id} className="flex flex-wrap items-center justify-between gap-4 p-5">
      <div className="max-w-xl space-y-1">
        <p className="text-sm text-slate-600">{[row.student,row.date].filter(Boolean).join(' · ')}</p>
        <h2 className="font-semibold">{row.title || row.session_id}</h2>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Badge variant="outline">{{ACTIVE:'Đang bảo vệ',COMPLETED:'Đã kết thúc',FAILED_SYSTEM:'Lỗi hệ thống'}[row.status]}</Badge>
        <div className="text-xs leading-5">Độc lập · {row.independent_locked?'Đã khóa':'Chưa khóa'}<br/>
          HITL · {row.approved?'Đã duyệt':'Chưa duyệt'}</div>
        <Button disabled={row.status!=='COMPLETED'} onClick={()=>open(row)}>{row.approved?'Xem kết quả':'Mở phiên'}<ArrowRight/></Button>
      </div>
    </article>)}
  </Card>
}

function Workspace({source,row,back}:{source:HitlSource,row:Session,back:()=>void}) {
  const [view,setView] = useState<View>()
  const [error,setError] = useState(false)
  const [revision,setRevision] = useState(0)
  const refresh = ()=>{ setView(undefined); setError(false); setRevision(n=>n+1) }
  useEffect(()=>{
    let active = true
    load(source,row.session_id,()=>active).then(data=>{ if(active) setView(data) })
      .catch(()=>{ if(active) setError(true) })
    return ()=>{ active=false }
  },[source,row.session_id,revision])
  return <>
    <div className="flex flex-wrap items-center gap-3">
      <Button variant="outline" onClick={back}><ArrowLeft/>Danh sách</Button>
      <div><h2 className="font-semibold">{row.title}</h2><p className="text-sm text-slate-600">{row.student}</p></div>
      {(error || (view?.detail.independent_locked && !view.ai)) &&
        <Button variant="outline" onClick={refresh}><RefreshCw/>Kiểm tra lại</Button>}
    </div>
    {error ? <p role="alert">Không thể xác minh dữ liệu phiên. Vui lòng thử lại.</p> :
      view ? <Review view={view} save={async record=>{await source.submit(record); refresh()}}/> :
      <p role="status">Đang kiểm tra phiên…</p>}
  </>
}

export function ListState({failed, retry, rows, open}: {
  failed:boolean, retry:()=>void, rows?:Session[], open:(row:Session)=>void
}) {
  if (failed) return <div role="alert">Không tải được danh sách phiên. <Button onClick={retry}>Thử lại</Button></div>
  return rows ? <SessionList rows={rows} open={open}/> : <p role="status">Đang tải danh sách phiên…</p>
}

function Dashboard({source}:{source:HitlSource}) {
  const [row,setRow] = useState<Session>()
  const [rows,setRows] = useState<Session[]>()
  const [retry,setRetry] = useState(0)
  const [failed,setFailed] = useState(false)
  useEffect(()=>{
    if (row) return
    let active = true
    source.list().then(data=>{ if(active) setRows(data) }).catch(()=>{ if(active) setFailed(true) })
    return ()=>{active=false}
  },[source,retry,row])
  return <div className="space-y-5">
    {source.mode==='demo' && <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      <strong>Chế độ demo — dữ liệu giả lập</strong> · Chỉ lưu trong bộ nhớ. Tải lại trang sẽ đặt lại kết quả.
    </div>}
    {row ? <Workspace key={row.session_id} source={source} row={row} back={()=>{setRows(undefined); setRow(undefined)}}/> :
      <ListState failed={failed} rows={rows} open={setRow} retry={()=>{setFailed(false);setRetry(n=>n+1)}}/>}
  </div>
}

export default function LecturerPage({source}:{source?:HitlSource}) {
  const [params] = useSearchParams()
  const demo = import.meta.env.DEV && !source && params.get('demo')==='1'
  const [fixture,setFixture] = useState<HitlSource>()
  const [failed,setFailed] = useState(false)
  useEffect(()=>{
    if (!demo) return
    let active=true
    import('@/components/hitl/demo').then(m=>{if(active) setFixture(m.createDemo())})
      .catch(()=>{if(active) setFailed(true)})
    return ()=>{active=false}
  },[demo])
  const service = source ?? (demo ? fixture : undefined)
  return <div className="space-y-6">
    <header><p className="mb-1 text-sm font-medium text-slate-600">Giảng viên / Rubric 3</p>
      <h1 className="text-2xl font-semibold tracking-tight">Đánh giá phiên bảo vệ</h1></header>
    {service ? <Dashboard key={service.mode} source={service}/> :
      demo ? <p role="status">{failed?'Không tải được bản demo.':'Đang tải bản demo…'}</p> :
      <Card className="items-start p-6 shadow-none">Chưa kết nối dịch vụ chấm độc lập.
        {import.meta.env.DEV && <a className="underline" href="?demo=1">Mở bản demo với dữ liệu giả lập</a>}</Card>}
  </div>
}
