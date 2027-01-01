import type { Ref } from 'react'
import { Academy } from './HistoryMasthead'

export function LecturerHeader({ heading }: { heading?: Ref<HTMLHeadingElement> }) {
  return (
    <header className="relative isolate pb-3 sm:pb-4">
      <div className="relative z-10 sm:max-w-[62%]">
        <p className="flex items-center gap-3 text-[11px] font-bold tracking-[0.15em] text-primary">
          <span className="h-px w-8 bg-primary" />HỘI ĐỒNG PHẢN BIỆN<span className="h-px w-8 bg-primary" />
        </p>
        <h1 ref={heading} tabIndex={-1} className="mt-1.5 text-[26px] leading-snug font-bold tracking-tight text-balance outline-none sm:text-[32px]">
          Không gian giảng viên
        </h1>
        <p className="mt-1.5 max-w-[58ch] text-[15px] leading-6 text-muted-foreground">
          Duyệt biên bản phản biện và xác nhận kết quả đánh giá của sinh viên.
        </p>
      </div>
      <Academy className="pointer-events-none hidden sm:block absolute bottom-0 right-0 w-[44%] max-w-[440px] text-burgundy opacity-70 [mask-image:linear-gradient(to_right,transparent,black_22%,black_84%,transparent)] dark:opacity-55" />
    </header>
  )
}
