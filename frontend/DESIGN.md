# DESIGN SYSTEM — HỘI ĐỒNG PHẢN BIỆN HỌC THUẬT ẢO

Tài liệu đặc tả hệ thống thiết kế frontend dựa trên cấu trúc thực tế đang triển khai (`frontend/src/`).

## 1. Nhận diện thương hiệu (Brand Identity)
- **Tên hệ thống**:
  - Navbar: `Hội đồng phản biện ảo` — dòng phụ: `Không gian luyện tập học thuật` (viết hoa chuẩn câu tiếng Việt, không `uppercase`, `tracking-normal`).
  - Footer: `Hội đồng phản biện học thuật ảo` — dòng phụ: `Không gian luyện tập học thuật`.
  - Tiêu đề trang (`index.html`): `Hội đồng phản biện học thuật ảo`.
- **Logo nguyên bản** (`src/components/brand/DefenseLogo.tsx`, đồng bộ với `public/favicon.svg`):
  - Biểu trưng geometric tối giản (`viewBox="0 0 28 28"`, không khung viền ngoài) cách điệu sinh viên đứng phản biện tại bục trình bày.
  - Kích thước chuẩn: `40 × 40px` (`h-10 w-10`) trên mobile, `56 × 56px` (`sm:h-14 sm:w-14`) trên desktop, căn giữa theo trục dọc với khối chữ, khoảng cách `12px` (`gap-3`).
  - Tự thích ứng màu sắc giữa Nền sáng và Nền tối qua class `fill-foreground`, `stroke-card` và sắc đỏ crimson/burgundy.
- **Phong cách**: Modern Academic · Editorial Web Design · Asymmetric Layout · Refined Glassmorphism có kiểm soát · Autonomous Motion. Không sử dụng phong cách admin dashboard, sidebar, KPI cards, neon, floating particles hay ảnh minh họa robot/AI.

## 2. Design Tokens & Light / Dark Mode
Quản lý qua `src/context/ThemeContext.tsx` (lưu `adc.demo.theme` trong `localStorage`, mặc định `'light'`, gắn class `.dark` và `data-theme` trên `<html>`) và CSS variables trong `src/styles/global.css` (`@theme inline`):

| Token CSS | Nền sáng (`:root`) | Nền tối (`.dark`) | Vai trò |
| :--- | :--- | :--- | :--- |
| `--adc-bg` / `bg-background` | `#F5F1EB` | `#151112` | Nền trang chính |
| `--adc-fg` / `text-foreground` | `#252525` | `#F5EFE7` | Chữ chính |
| `--adc-primary` / `text-primary` | `#A51C30` | `#E25D6F` | Điểm nhấn chữ, link, underline, focus ring |
| `--adc-primary-hover` | `#701B29` | `#EE7A8A` | Hover chữ/link điểm nhấn |
| `--adc-btn-primary` / `bg-btn-primary` | `#A51C30` | `#A51C30` | Nền nút hành động chính |
| `--adc-btn-primary-hover` | `#701B29` | `#BD263C` | Hover nút hành động chính |
| `--adc-primary-fg` | `#FCFBF8` | `#FCFBF8` | Chữ trên nút hành động chính |
| `--adc-burgundy` / `text-burgundy` | `#701B29` | `#E3B6BD` | Nhãn phụ, eyebrow, dòng phụ thương hiệu |
| `--adc-card` / `bg-card` | `#FCFBF8` | `#1E181A` | Bề mặt thẻ nội dung |
| `--adc-muted` / `bg-muted` | `#EAE3D7` | `#282022` | Nền phụ, track progress, dropzone/control |
| `--adc-muted-fg` / `text-muted-foreground` | `#4E473F` | `#C2B7AC` | Chữ phụ, mô tả |
| `--adc-border` / `border-border` | `#DDD4C6` | `#362C2E` | Đường kẻ phân cách mảnh |
| `--adc-border-strong` | `#C8BCB0` | `#4B3E41` | Viền input, nút phụ, dropzone |

### 2.1. Semantic Status Tokens (WCAG AA >= 4.5:1)
Tách biệt màu trạng thái nghiệp vụ khỏi màu đỏ thương hiệu crimson (`#A51C30`), bảo đảm độ tương phản chữ thường tối thiểu `4.5:1` trên cả nền thẻ (`--adc-card`) và nền badge nhạt (`-soft`) ở cả Light và Dark mode:

| Token CSS / Tailwind | Nền sáng (`:root`) | Nền tối (`.dark`) | Ngữ cảnh sử dụng |
| :--- | :--- | :--- | :--- |
| `--adc-status-success` / `text-status-success` | `#1F6B45` | `#6FD19D` | Đã duyệt (`APPROVED`), hoàn tất |
| `--adc-status-success-soft` / `bg-status-success-soft` | `#E6F3EC` | `rgba(111, 209, 157, 0.14)` | Nền badge thành công / đã duyệt |
| `--adc-status-warning` / `text-status-warning` | `#8F5400` | `#F0B45A` | Chờ duyệt (`PENDING`), cần xem lại (`NEEDS_REVIEW`) |
| `--adc-status-warning-soft` / `bg-status-warning-soft` | `#FAF0DC` | `rgba(240, 180, 90, 0.14)` | Nền badge cảnh báo / chờ xử lý |
| `--adc-status-danger` / `text-status-danger` | `#B42318` | `#F97066` | Lỗi hệ thống / validation / cảnh báo nghiêm trọng |
| `--adc-status-danger-soft` / `bg-status-danger-soft` | `#FCEAE8` | `rgba(249, 112, 102, 0.15)` | Nền badge lỗi |
| `--adc-status-info` / `text-status-info` | `#1E4E79` | `#7AB3E6` | Đang diễn ra (`ACTIVE`), thông tin hệ thống |
| `--adc-status-info-soft` / `bg-status-info-soft` | `#E7F0F8` | `rgba(122, 179, 230, 0.14)` | Nền badge thông tin |

### 2.2. Expert Identity Tokens & Speaking Badge
Crimson vẫn là màu thương hiệu chủ đạo toàn hệ thống. Màu riêng của 3 chuyên gia **chỉ** dùng cho icon, viền mảnh và tên/nhãn vai trò; **luôn** đi kèm icon + nhãn vai trò bằng chữ, không bao giờ chỉ dựa vào màu sắc:

| Chuyên gia (`AgentRole`) | Token CSS / Tailwind | Nền sáng (`:root`) | Nền tối (`.dark`) | Nền nhẹ (`-soft`) |
| :--- | :--- | :--- | :--- | :--- |
| `RESEARCH_AGENT` (Nội dung) | `--adc-expert-research` | `#A51C30` | `#E25D6F` | Light `#F9E9EC` / Dark `rgba(226, 93, 111, 0.16)` |
| `METHOD_AGENT` (Phương pháp) | `--adc-expert-method` | `#1E3A5F` | `#82ACE0` | Light `#E8EEF5` / Dark `rgba(130, 172, 224, 0.15)` |
| `CRITICAL_REVIEWER` (Lập luận) | `--adc-expert-critical` | `#2B5B3F` | `#7AC29A` | Light `#E8F2EC` / Dark `rgba(122, 194, 154, 0.15)` |

- **Huy hiệu "Đang nói" trên khối nền burgundy** (dùng nhất quán ở cả Light & Dark mode):
  - `--adc-speaking-bg`: `#FCFBF8` (`bg-speaking-bg`)
  - `--adc-speaking-fg`: `#701B29` (`text-speaking-fg`)
  - `--adc-speaking-border`: `rgba(252, 251, 248, 0.72)` (`border-speaking-border`)

### 2.3. Real-time Voice UI States (D4.4–D4.8)
Chuẩn hóa 6 trạng thái tương tác giọng nói thời gian thực, mỗi trạng thái đi kèm token màu, nhãn tiếng Việt rõ ràng và indicator nhẹ (tự động tắt chuyển động khi `prefers-reduced-motion: reduce`):

| Trạng thái | Token màu (`--adc-voice-*`) | Nền nhẹ (`-soft`) | Indicator CSS / Hành vi |
| :--- | :--- | :--- | :--- |
| `idle` | `--adc-voice-idle` (`--adc-muted-fg`) | `--adc-voice-idle-soft` (`--adc-muted`) | Tĩnh, sẵn sàng bật micro hoặc nhập văn bản |
| `listening` | `--adc-voice-listening` (`--adc-primary`) | Light `rgba(165, 28, 48, 0.12)` / Dark `rgba(226, 93, 111, 0.18)` | `.voice-indicator-listening` (nhịp pulse nhẹ `1.8s`, tắt khi reduced-motion) |
| `thinking` | `--adc-voice-thinking` (`--adc-status-info`) | `--adc-voice-thinking-soft` | `.voice-indicator-thinking` (nhịp mờ nhẹ `1.6s`, đang xử lý câu hỏi/phản hồi) |
| `speaking` | `--adc-voice-speaking` (`--adc-speaking-fg`) | `--adc-voice-speaking-soft` (`--adc-speaking-bg`) | `.voice-indicator-speaking` (nhịp nhẹ `1.4s`, kết hợp huy hiệu "Đang nói") |
| `muted` | `--adc-voice-muted` (`--adc-muted-fg`) | `--adc-voice-muted-soft` (`--adc-muted`) | Tĩnh, hiển thị rõ micro đang tắt tiếng |
| `error` | `--adc-voice-error` (`--adc-status-danger`) | `--adc-voice-error-soft` | Tĩnh, thông báo lỗi micro/kết nối kèm hướng dẫn chuyển sang gõ chữ |

### 2.4. Paper Elevation (Surface & Depth)
Hệ thống đổ bóng giấy học thuật nhiều lớp, ấm và tiết chế (không neon glow hay bóng đen gắt), áp dụng mặc định cho `<Card>` (`shadow-surface`) và các khối trong Phòng phản biện:

| Token CSS / Tailwind | Vai trò | Đặc tả Light / Dark |
| :--- | :--- | :--- |
| `--adc-shadow-surface` / `shadow-surface` | Bóng giấy nổi nhẹ mặc định (`<Card>`, ghế theo dõi, lượt cũ) | Light: 2 lớp ấm pha burgundy mảnh · Dark: bóng sâu + `inset 0 1px 0 rgba(255,255,255,0.05)` |
| `--adc-shadow-elevated` / `shadow-elevated` | Tầng nổi rõ hơn cho khối đang active (ghế đang hỏi, câu hỏi hiện tại, khung soạn thảo) | Light: 2 lớp nổi rõ hơn một nhịp · Dark: bóng sâu hơn + `inset 0 1px 0 rgba(255,255,255,0.07)` |
| `--adc-shadow-hover` / `shadow-hover` | Nâng nhẹ khi hover các thẻ tương tác | Light/Dark: tăng nhẹ độ sâu và viền sáng đỉnh |

## 3. Typography
- **Font chính**: `Be Vietnam Pro` đóng gói cục bộ qua `@fontsource/be-vietnam-pro` (các weight `300`, `400`, `400-italic`, `500`, `600`, `700`, `800`), fallback `system-ui, -apple-system, sans-serif`.
- **Phân cấp trang chủ sinh viên**:
  - Hero `<h1>`: `text-[1.75rem] sm:text-[2.25rem] lg:text-[2.15rem] xl:text-[2.6rem] font-extrabold tracking-[-0.025em] leading-[1.16]`, chia 2 dòng cân đối trên desktop (`1024px` trở lên), nhấn cụm `hội đồng phản biện` bằng `text-primary`.
  - Section `<h2>`: `text-2xl sm:text-3xl font-bold tracking-tight`.
  - Body lead: `text-base sm:text-[1.0625rem] leading-[1.72] text-muted-foreground`, giới hạn độ rộng dòng `max-w-[52ch]`.
  - **Số liệu học thuật (`tabular-nums`)**: sử dụng `tabular-nums` (Tailwind) hoặc utility `.editorial-numeric` cho toàn bộ điểm Rubric (`3.5 / 4`), thời lượng phiên, đếm lượt phản biện và bộ đếm giờ giọng nói để các cột số thẳng hàng, không rung khi cập nhật.
  - **Đọc transcript & nhận xét dài**: giới hạn độ rộng dòng tối ưu `max-w-[65ch]` (hoặc utility `.editorial-prose` với `max-width: 65ch; line-height: 1.72`) cho câu hỏi/câu trả lời trong transcript và đoạn nhận xét chi tiết.
  - Đường link editorial (`.editorial-link`): underline CSS trượt từ trái sang phải khi hover/focus.

## 4. Glassmorphism & Ambient Background
Chỉ áp dụng kính bán trong suốt có chọn lọc (không biến mọi card thành glass):
- **Navbar** (`src/components/layout/Navbar.tsx`): `sticky top-0 z-40`, nền bán trong suốt `bg-[#FAF7F2]/78 dark:bg-[#191315]/78`, `backdrop-blur-md backdrop-saturate-150`, viền mảnh `border-foreground/10 dark:border-white/10`.
- **Defense Preview Panel** (`src/pages/home/AnimatedDefensePreview.tsx`): tinted burgundy glass `bg-[#701B29]/88 dark:bg-[#4A121C]/88 backdrop-blur-md`, viền `border-white/20 dark:border-white/15`, chữ trắng `#FFFFFF` và `#F5E3E6`; tab đang chọn nền `#8D293B/92` chữ `#FFFFFF` kèm underline trắng `3px`.
- **Hero Ambient Mesh** (`src/pages/home/HeroAmbientMesh.tsx` + `src/styles/global.css`): 4 lớp radial blur (`filter: blur(84px)`) sử dụng các biến `--adc-mesh-rose`, `--adc-mesh-crimson`, `--adc-mesh-burgundy`, `--adc-mesh-ivory` chuyển động transform-only chu kỳ `17–24s`, tự dừng khi tab ẩn (`visibilitychange`) hoặc `prefers-reduced-motion: reduce`.

## 5. Motion Design
Triển khai bằng `motion/react` (`MotionConfig reducedMotion="user"` trong `src/App.tsx`) với đường cong chuẩn `EDITORIAL_EASE = [0.22, 1, 0.36, 1]`:
- **Navbar Entrance**: slide-in từ trên (`y: -14 → 0`, `0.45s`), active underline dùng `layoutId="navbar-active-underline"` (`0.28s`), role pill dùng `layoutId="navbar-role-pill"` (`0.24s`).
- **Hero Sequence**:
  - Eyebrow (`x: -12 → 0`, `0.45s`, 2 vạch crimson `scaleX: 0 → 1`).
  - `MaskedLine`: reveal từng dòng `<h1>` trong `overflow-hidden` (`y: 110% → 0%`, `0.68s`, delay `0.12s` và `0.24s`).
  - `HeroFadeUp`: mô tả (`0.36s`), nút **Bắt đầu luyện tập** (`0.46s`), khối 3 bước (`0.58s` + stagger `0.07s`).
  - `AnimatedDefensePreview`: slide-in từ phải sang trái (`x: 48 → 0`, `0.72s`, delay `0.2s`).
- **Auto-playing Defense Preview**: tự động chuyển giữa 3 chuyên gia mỗi `7,5s` kèm thanh tiến trình mảnh (`scaleX: 0 → 1`), quay vòng về đầu sau chuyên gia thứ 3; câu hỏi dùng `AnimatePresence mode="wait"` (cũ thoát `y: -14`, mới vào `y: 16 → 0`, `0.28s`); tạm dừng khi hover, focus hoặc tab ẩn và có nút **Tạm dừng / Tiếp tục**.
- **Scroll & Route**: `ScrollReveal` (`whileInView`, `viewport={{ once: true, amount: 0.12 }}`), `EditorialPage` (`y: 20 → 0`, `0.42s`, không trì hoãn unmount khi điều hướng), `Button` (`whileHover: y -1.5`, `whileTap: scale 0.975`).

## 6. Danh mục ba chuyên gia (Single Source of Truth)
Định nghĩa tập trung tại `src/config/councilExperts.ts` (`COUNCIL_EXPERTS` và `COUNCIL_EXPERT_BY_ROLE`), ánh xạ đúng với `AgentRole` trong `src/types/contract.ts`:
- `RESEARCH_AGENT` — **Chuyên gia nội dung nghiên cứu**: Đánh giá vấn đề nghiên cứu, tính mới và đóng góp học thuật của đề tài.
- `METHOD_AGENT` — **Chuyên gia phương pháp nghiên cứu**: Đánh giá tính phù hợp của phương pháp, dữ liệu, thiết kế thực nghiệm và kết quả nghiên cứu.
- `CRITICAL_REVIEWER` — **Chuyên gia đánh giá lập luận**: Kiểm tra tính logic, các giả định, hạn chế nghiên cứu và khả năng bảo vệ luận điểm.

## 7. Shared Components & Routes
- **Shared UI**: `Button` (`src/components/ui/button.tsx`), `Card` (`src/components/ui/card.tsx`), `DefenseLogo` (`src/components/brand/DefenseLogo.tsx`), `Navbar` (`src/components/layout/Navbar.tsx`), `EditorialMotion` (`src/components/motion/EditorialMotion.tsx`), `VoiceBar` (`src/components/voice/VoiceBar.tsx`).
- **Trang & Luồng nghiệp vụ**: `/` (`UploadPage`), `/defense/:sessionId` (`DefensePage`), `/result` (`ResultPage`), `/lecturer` (`LecturerPage`), `/voice-test` (`VoiceTestPage`). Mọi lời gọi dữ liệu đi qua `@/services/api.ts`, giữ nguyên API contracts và `RoleContext`.

## 8. Responsive & Accessibility
- **Responsive**: Kiểm chứng không tràn ngang (`scrollWidth <= innerWidth` trên `html` và `main`) tại `320px`, `390px`, `768px`, `1024px`, `1280px`, `1440px`, `1920px`.
- **Accessibility**: Skip link `Đến nội dung chính`, hệ thống tab WAI-ARIA (`role="tablist"`, `role="tab"`, `role="tabpanel"`, điều hướng `ArrowLeft`/`ArrowRight`/`Home`/`End`), `:focus-visible` ring rõ nét, độ tương phản đạt WCAG AA ở cả Light/Dark Mode, và tôn trọng `prefers-reduced-motion` cho mọi hiệu ứng Motion & CSS.

## 9. Quy tắc đồng nhất Student ↔ Lecturer & các màn hình tiếp theo (`/defense`, `/result`, `/lecturer`, `/voice-test`)
- **Đồng nhất Tailwind (`global.css`) và CSS Modules (`src/features/review/review.module.css`)**:
  - Cả hai tầng phải đọc trực tiếp từ cùng bộ biến `--adc-*` (bao gồm `--adc-status-*`, `--adc-expert-*`, `--adc-speaking-*`, `--adc-voice-*`).
  - **Không hardcode mã màu** (hex/rgb) ngoài hệ thống token `--adc-*` trong các màn hình Student và Lecturer.
  - **Thống nhất hình khối & bố cục**: thẻ kết quả/khối trọng tâm dùng `border-t-2 border-t-primary`, bán kính bo góc nhất quán (`rounded-sm` cho input/badge/control và `rounded-md`/chuẩn `<Card>` cho khối nội dung), khung căn giữa tối đa `max-w-6xl` cho các trang nội dung chính.
- Không hardcode tên chuyên gia; luôn đọc từ `@/config/councilExperts.ts`, kèm icon và nhãn vai trò rõ ràng.
- Giữ surfaces phẳng/giấy học thuật cho nội dung làm việc chính; chỉ dùng glassmorphism tại Navbar và thành phần minh họa/nổi bật có kiểm soát.
- Sử dụng `<Button>` và `<Card>` dùng chung, không thêm icon trang trí dư thừa hay thay đổi API contracts trong `src/types/*` và `src/services/*`.
