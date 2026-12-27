import { cn } from '@/lib/utils'

interface DefenseLogoProps {
  className?: string
}

/**
 * Logo geometric tối giản: sinh viên đứng phản biện tại bục trình bày.
 * Đồng bộ hình khối với favicon.svg; tự thích ứng màu sắc giữa nền sáng và nền tối.
 */
export function DefenseLogo({ className }: DefenseLogoProps) {
  return (
    <svg
      viewBox="0 0 28 28"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={cn('h-10 w-10 shrink-0 sm:h-14 sm:w-14', className)}
    >
      {/* Đầu và vai sinh viên đứng thẳng sau bục trình bày */}
      <circle cx="14" cy="4.4" r="2.9" className="fill-foreground" />
      <path
        d="M7.2 13.8C7.2 10.2 10.1 8.1 14 8.1C17.9 8.1 20.8 10.2 20.8 13.8"
        className="fill-foreground"
      />
      {/* Đường ve áo học thuật */}
      <path
        d="M12.1 8.3L14 11.6L15.9 8.3"
        className="stroke-card"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />

      {/* Bản thảo luận văn mở trên bục */}
      <path
        d="M5.8 12.9L14 14.6L22.2 12.9"
        className="stroke-[#A51C30] dark:stroke-[#E25D6F]"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />

      {/* Mặt bục trình bày */}
      <path
        d="M3.2 15.2H24.8L23.2 18.2H4.8L3.2 15.2Z"
        className="fill-[#A51C30] dark:fill-[#D63B50]"
      />

      {/* Trụ bục và chân đế */}
      <rect x="11.4" y="18.2" width="5.2" height="6.8" className="fill-foreground" />
      <rect
        x="6.8"
        y="25"
        width="14.4"
        height="2"
        rx="0.5"
        className="fill-[#701B29] dark:fill-[#A51C30]"
      />
    </svg>
  )
}
