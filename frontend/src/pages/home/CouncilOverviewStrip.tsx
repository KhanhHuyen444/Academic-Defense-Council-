import { DefenseLogo } from '@/components/brand/DefenseLogo'
import { ScrollReveal } from '@/components/motion/EditorialMotion'
import { COUNCIL_EXPERTS } from '@/config/councilExperts'

function preventOrphanEnding(text: string) {
  const parts = text.trim().split(/\s+/)
  if (parts.length < 3) return text
  const tail = parts.slice(-2).join('\u00A0')
  return `${parts.slice(0, -2).join(' ')} ${tail}`
}

export function CouncilOverviewStrip() {
  return (
    <>
      <ScrollReveal
        aria-labelledby="council-overview-heading"
        className="mt-16 border-t border-border pt-12 sm:mt-20 sm:pt-14"
      >
        <div className="grid gap-8 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,2.35fr)] lg:gap-10">
          <div>
            <p className="text-[11px] font-semibold tracking-[0.14em] uppercase text-primary">
              Cấu trúc đối thoại
            </p>
            <h2
              id="council-overview-heading"
              className="mt-2 text-2xl font-bold tracking-tight text-foreground"
            >
              Ba góc nhìn trong một phiên phản biện
            </h2>
            <p className="mt-3 text-sm leading-[1.7] text-muted-foreground">
              Hệ thống luân phiên đặt câu hỏi theo từng lượt dựa trên ngữ cảnh luận văn, giúp bạn
              rèn phản xạ trả lời mạch lạc và có dẫn chứng.
            </p>
          </div>

          <div className="grid gap-6 sm:grid-cols-3 lg:gap-7">
            {COUNCIL_EXPERTS.map(expert => (
              <article
                key={expert.id}
                className="border-t-2 border-foreground pt-4"
              >
                <h3 className="text-[15px] font-semibold tracking-[-0.015em] text-foreground xl:text-[15.5px]">
                  {preventOrphanEnding(expert.name)}
                </h3>
                <p className="mt-2 text-sm leading-[1.65] text-muted-foreground">
                  {preventOrphanEnding(expert.description)}
                </p>
              </article>
            ))}
          </div>
        </div>
      </ScrollReveal>

      <footer className="mt-16 border-t border-border pt-8 pb-4 text-xs text-muted-foreground">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <DefenseLogo />
            <div className="leading-snug">
              <span className="block text-sm font-bold tracking-[-0.015em] text-foreground sm:text-[15px]">
                Hội đồng phản biện học thuật ảo
              </span>
              <span className="block text-xs font-medium tracking-normal text-burgundy">
                Không gian luyện tập học thuật
              </span>
            </div>
          </div>
          <p>
            Không gian luyện tập bảo vệ luận văn dành cho sinh viên · Dữ liệu DEMO lưu cục bộ.
          </p>
        </div>
      </footer>
    </>
  )
}
