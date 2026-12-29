import { ArrowUpRight } from 'lucide-react'
import { Link } from 'react-router-dom'
import { HeroFadeUp } from '@/components/motion/EditorialMotion'

const defaultAcademyClass =
  'absolute bottom-0 right-0 w-[45%] max-w-44 text-burgundy opacity-75 [mask-image:linear-gradient(to_right,transparent,black_23%,black_82%,transparent)] sm:w-[48%] sm:max-w-[540px] dark:opacity-60'

// Architectural vignette drawn in the page's ink and paper colours.
export function Academy({ className = defaultAcademyClass }: { className?: string }) {
  return <svg aria-hidden="true" viewBox="0 0 600 184" fill="none" stroke="currentColor"
    strokeWidth="1.1" strokeLinejoin="round" strokeLinecap="round"
    className={className}>
    <defs>
      <pattern id="academy-shade" patternUnits="userSpaceOnUse" width="4" height="4">
        <path d="M0 4 4 0" strokeWidth=".7"/>
      </pattern>
      <g id="academy-bay">
        <path d="M0 171v-22a6 6 0 0 1 12 0v22zm0-39v-17h12v17z" fill="url(#academy-shade)"/>
        <path d="M-2 112h16m-16 22h16m-15 1h14m-16 36h18M6 116v16m0 11v28m-6-20h12"/>
      </g>
      <g id="academy-column">
        <path d="M-6 0H6v3H4v4H3l1 49h2v4H-6v-4h2l1-49h-1V3h-2Z" fill="var(--adc-bg)"/>
        <path d="M-4 3h8m-8 4h8M-4 55h8M-1 9v44M1 9v44" strokeWidth=".8"/>
      </g>
      <g id="academy-tree" fill="var(--adc-bg)">
        <path d="M0 180v-12c-8-1-10-9-8-16-4-9 0-13 0-20-1-8 1-17 3-19q0-16 5-25 4 7 4 20 4 9 3 20 4 10 1 19 4 14-8 21"/>
        <path d="M0 165q7-9 5-19 3-11 0-16 0-8-4-17Z" fill="url(#academy-shade)" stroke="none"/>
        <path d="M0 168v-35m0 23-4-7m4 0 4-9m-4 3-3-5" strokeWidth=".8"/>
      </g>
      <g id="academy-wing">
        <path d="M6 180h212V92H99L79 112H19l-19 16h88v52M2 131h85m-83 4h83m0-23 12-20"/>
        <path d="M84 180v-78h128v78m-131-78h135m-135 4h135m-132 32h128m-128 2h128m-128 35h128"/>
        <path d="M81 101 99 89h110v12Z" fill="url(#academy-shade)"/>
        {Array.from({length: 5}, (_, i) => <use key={i} href="#academy-bay" x={94+i*24}/>)}
        <path d="M194 180V80h32M191 84h33m-28 4h22"/>
        <use href="#academy-tree" x="58"/>
        <use href="#academy-tree" transform="translate(80 51) scale(.72)"/>
        <use href="#academy-tree" transform="translate(178 35) scale(.8)"/>
        <path d="M14 179h218m-196-4h103M46 99h89M93 82h75m-60-4h27" opacity=".55"/>
      </g>
    </defs>
    <circle cx="300" cy="110" r="105" stroke="none" fill="currentColor" opacity=".055"/>
    <path d="M128 55q6-1 10 4 3-7 10-8m16-16q4 0 7 3 1-4 6-6m254 28q5-1 9 3 3-6 9-7"/>
    <use href="#academy-wing"/>
    <use href="#academy-wing" transform="translate(600) scale(-1 1)"/>
    <path d="M300 1v12m-10 7 10-10 10 10zm3 0v11h14V20m-10 2v8m6-8v8M288 31h24v4h-24Z"/>
    <path d="M248 81q2-35 41-46h22q39 11 41 46Z" fill="url(#academy-shade)"/>
    <path d="M289 35q-26 17-26 42m31-42q-13 12-13 40m19-40v39m6-39q13 12 13 40m-8-40q26 17 26 42" strokeWidth="1.6"/>
    <path d="M244 81h112v5H244zm3 5v12h106V86m-98 0v9m89-9v9"/>
    <path d="M208 98 300 61l92 37v5H208Z" fill="var(--adc-bg)" strokeWidth="1.7"/>
    <path d="m222 96 78-31 78 31Zm13-3 65-25 65 25ZM208 99h184m-180 4v8h176v-8m-176 5h176"/>
    <circle cx="300" cy="83" r="8"/>
    <path d="M300 78v5l4 2m-35 1 17-6m45 6-17-6M216 111h168v60H216Z"/>
    {[237,262,287,313,338,363].map(x => <use key={x} href="#academy-bay" x={x-6}/>)}
    {[220,226,249,274,300,326,351,374,380].map(x => <use key={x} href="#academy-column" x={x} y="111"/>)}
    <path d="M211 171h178m-181 3h184m-188 3h192m-196 3h200M0 183h600" strokeWidth="1.3"/>
  </svg>
}

export function HistoryMasthead() {
  return <HeroFadeUp>
    <header className="relative isolate mb-5 border-b border-border-strong/80 pb-5 sm:mb-7 sm:pb-7">
      <div className="relative z-10 sm:max-w-[54%]">
        <h1 className="text-[1.75rem] font-extrabold leading-tight tracking-tight sm:text-4xl lg:text-[2.5rem]">
          Lịch sử <span className="text-primary">phản biện</span>
        </h1>
        <p className="mt-2 max-w-[46ch] text-sm leading-relaxed text-muted-foreground sm:mt-3 sm:text-base">
          Tiếp tục phiên đang dở hoặc xem lại những lần luyện tập trước.
        </p>
        <Link to="/#tai-lieu-luyen-tap" className="editorial-link mt-4 text-sm font-semibold text-burgundy sm:mt-5">
          Về trang tải tài liệu <ArrowUpRight size={16} aria-hidden="true"/>
        </Link>
      </div>
      <Academy/>
    </header>
  </HeroFadeUp>
}
