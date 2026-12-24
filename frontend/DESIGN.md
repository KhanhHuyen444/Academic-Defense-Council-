# DESIGN SYSTEM — VIRTUAL ACADEMIC DEFENSE COUNCIL (PROTOTYPE V2)

## 1. Phong cách & Màu sắc
- Phong cách: Học thuật, tối giản, sạch sẽ, dễ đọc khi trình diễn cho GVHD.
- Nền trang: `bg-slate-50`, thẻ nội dung: `bg-white border border-slate-200 rounded-lg shadow-none`.
- Màu chính (Primary): `slate-900` (nút hành động chính, tiêu đề).
- Màu nhấn (Badge trạng thái):
  - Research Agent: `bg-blue-50 text-blue-700 border-blue-200`
  - Method Agent: `bg-emerald-50 text-emerald-700 border-emerald-200`
  - Critical Reviewer: `bg-amber-50 text-amber-700 border-amber-200`
  - Chiến lược (`CLARIFY` / `PROBE` / `MOVE_ON`): Badge `variant="outline"`.
- Không gradient, không dark mode, không animation phức tạp, không avatar 3D.

## 2. Quy tắc kỹ thuật bắt buộc cho Antigravity
- Chỉ dùng component trong `@/components/ui/*` (`shadcn/ui`) và icon từ `lucide-react`.
- Tối ưu màn hình laptop (`min-w-[1280px]`, khung tối đa `max-w-7xl mx-auto`).
- Toàn bộ giao diện bằng tiếng Việt học thuật.
- Mọi lời gọi API đi qua `@/services/api.ts`, không hardcode `fetch` trong component.
- Auth đơn giản ở Ngày 5–6: hỗ trợ 2 nút vào nhanh Demo (`Sinh viên mẫu` | `Giảng viên mẫu`).
