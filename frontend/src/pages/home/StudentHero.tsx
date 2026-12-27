import { ArrowDownRight, ArrowRight } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import {
  EDITORIAL_EASE,
  HeroFadeUp,
  MaskedLine,
} from '@/components/motion/EditorialMotion'
import { Button } from '@/components/ui/button'
import { AnimatedDefensePreview } from './AnimatedDefensePreview'
import { HeroAmbientMesh } from './HeroAmbientMesh'

interface StudentHeroProps {
  hasReadyDocument: boolean
  onStartPractice: () => void
  onJumpToHistory: () => void
}

const editorialSteps = [
  {
    index: '01',
    title: 'Tải lên tài liệu PDF',
    detail: 'Kiểm tra định dạng luận văn và ngữ cảnh chuyên ngành.',
  },
  {
    index: '02',
    title: 'Đối thoại hội đồng',
    detail: 'Trả lời câu hỏi theo lượt bằng văn bản hoặc giọng nói.',
  },
  {
    index: '03',
    title: 'Xem lại lịch sử',
    detail: 'Theo dõi toàn bộ lập luận và tiếp tục phiên bất kỳ lúc nào.',
  },
] as const

export function StudentHero({
  hasReadyDocument,
  onStartPractice,
  onJumpToHistory,
}: StudentHeroProps) {
  const reduced = useReducedMotion()

  return (
    <section
      aria-labelledby="hero-heading"
      className="relative border-b border-border pb-12 sm:pb-16 lg:pb-20"
    >
      <HeroAmbientMesh />

      <div className="relative z-10 grid items-center gap-10 lg:grid-cols-12 lg:gap-12">
        <div className="min-w-0 lg:col-span-7">
          <motion.div
            initial={reduced ? false : { opacity: 0, x: -12 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ duration: reduced ? 0 : 0.45, delay: reduced ? 0 : 0.04, ease: EDITORIAL_EASE }}
            className="flex items-center gap-3 text-[11px] font-semibold tracking-[0.14em] uppercase text-burgundy"
          >
            <motion.span
              initial={reduced ? false : { scaleX: 0 }}
              animate={{ scaleX: 1 }}
              transition={{ duration: reduced ? 0 : 0.48, delay: reduced ? 0 : 0.08, ease: EDITORIAL_EASE }}
              className="inline-block h-[2px] w-7 origin-left bg-primary"
              aria-hidden="true"
            />
            <span>Không gian luyện tập sinh viên</span>
            <motion.span
              initial={reduced ? false : { scaleX: 0 }}
              animate={{ scaleX: 1 }}
              transition={{ duration: reduced ? 0 : 0.48, delay: reduced ? 0 : 0.08, ease: EDITORIAL_EASE }}
              className="inline-block h-[2px] w-7 origin-right bg-primary"
              aria-hidden="true"
            />
          </motion.div>

          <h1
            id="hero-heading"
            className="mt-5 text-[1.75rem] font-extrabold tracking-[-0.025em] leading-[1.16] text-foreground sm:text-[2.25rem] lg:text-[2.15rem] lg:leading-[1.14] xl:text-[2.6rem]"
          >
            <MaskedLine delay={0.12} className="lg:whitespace-nowrap">
              Vững vàng bảo vệ <span className="whitespace-nowrap">luận văn</span>
            </MaskedLine>
            <MaskedLine delay={0.24} className="lg:whitespace-nowrap">
              trước{' '}
              <span className="text-primary sm:whitespace-nowrap">
                hội đồng <span className="whitespace-nowrap">phản biện</span>
              </span>
            </MaskedLine>
          </h1>

          <HeroFadeUp delay={0.36}>
            <p className="mt-5 max-w-[52ch] text-base leading-[1.72] text-muted-foreground sm:text-[1.0625rem]">
              Luyện tập bảo vệ khóa luận cùng hội đồng phản biện ảo, nhận câu hỏi chuyên sâu và
              đánh giá năng lực phản biện trước kỳ bảo vệ chính thức.
            </p>
          </HeroFadeUp>

          <HeroFadeUp delay={0.46}>
            <div className="mt-8 flex flex-wrap items-center gap-4 sm:gap-6">
              <Button
                type="button"
                onClick={onStartPractice}
                className="px-6 py-3.5 text-sm font-semibold tracking-tight sm:px-7"
              >
                <span>Bắt đầu luyện tập</span>
                <ArrowRight
                  size={16}
                  aria-hidden="true"
                  className="transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:translate-x-1"
                />
              </Button>

              <button
                type="button"
                onClick={onJumpToHistory}
                className="editorial-link py-1.5 text-sm font-semibold text-foreground transition-colors hover:text-primary"
              >
                <span>
                  {hasReadyDocument
                    ? 'Xem phiên đang chờ & lịch sử'
                    : 'Tiếp tục phiên & xem lịch sử'}
                </span>
                <ArrowDownRight size={15} aria-hidden="true" />
              </button>
            </div>
          </HeroFadeUp>

          <HeroFadeUp delay={0.58}>
            <div className="mt-11 grid gap-6 border-t border-border/80 pt-6 sm:grid-cols-3">
              {editorialSteps.map((step, idx) => (
                <motion.div
                  key={step.index}
                  initial={reduced ? false : { opacity: 0, y: 14 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{
                    duration: reduced ? 0 : 0.48,
                    delay: reduced ? 0 : 0.6 + idx * 0.07,
                    ease: EDITORIAL_EASE,
                  }}
                  className="min-w-0"
                >
                  <div className="text-[11px] font-bold tracking-[0.12em] text-primary">
                    {step.index}
                  </div>
                  <h2 className="mt-1.5 text-sm font-semibold text-foreground">{step.title}</h2>
                  <p className="mt-1 text-xs leading-[1.6] text-muted-foreground">{step.detail}</p>
                </motion.div>
              ))}
            </div>
          </HeroFadeUp>
        </div>

        <div className="min-w-0 lg:col-span-5 lg:pl-2">
          <AnimatedDefensePreview />
        </div>
      </div>
    </section>
  )
}
