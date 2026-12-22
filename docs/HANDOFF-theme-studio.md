# Handoff: Theme Studio & Multi-Axis Design Tokens

## Đã hoàn thành
- Engine đa trục trong `src/theme/tokens.ts`:
  - **16 phong cách** (32 tổ hợp Light/Dark) khác biệt rõ về màu nền, bo góc, viền, bóng đổ, font (`sans` / `mono` / `serif` Playfair Display), họa tiết nền (`none` / `grid` / `dots` / `stripes` / `bevel`), blur và hiệu ứng tương tác (`crisp` / `lift` / `press`).
  - Zod whitelist + regex `#RRGGBB` chống CSS injection, `contrastRatio` / `wcagLevel`.
- Tích hợp `styleId`, `themeTokens`, `data-surface-pattern`, `data-motion`:
  - `src/layout/config.ts`, `src/layout/context.tsx`, `src/app/layout.tsx`, `src/app/globals.css`, `src/app/api/layout/route.ts`.
  - Hỗ trợ `light` / `dark` / `system` và cache `localStorage` để tránh FOUC.
- Giao diện `/layout-settings` thiết kế lại thành **Theme Studio 3 tab**:
  - `Phong cách`: Asymmetric Bento Live Preview Stage + `src/components/theme-style-gallery.tsx` (16 thẻ mini-preview, filter theo danh mục, toggle Light/Dark ngay trên gallery, badge `MONO`/`SERIF`/`UI`).
  - `Theme Token`: `src/components/theme-tokens-editor.tsx` (Live WCAG monitor + 20 biến CSS Light/Dark).
  - `Bố cục & Menu`: Toàn bộ điều khiển sidebar, kéo thả menu, phân quyền vai trò cũ giữ nguyên.
- Kiểm chứng (xanh toàn bộ):
  - `npm run test:layout` → 7/7 PASS (`32 combos verified | min ink=7.65:1 | min muted=6.66:1 | min accent=4.75:1`).
  - `npm run lint` → PASS.
  - `npx tsc --noEmit` → PASS.
  - `npm run build` → PASS (33/33 pages).

## File đã tạo/sửa
- `src/theme/tokens.ts`
- `src/components/theme-style-gallery.tsx`
- `src/components/theme-tokens-editor.tsx`
- `src/app/layout-settings/page.tsx`
- `src/app/globals.css`
- `src/app/layout.tsx`
- `src/app/api/layout/route.ts`
- `src/layout/config.ts`
- `src/layout/context.tsx`
- `src/layout/layout-contract.test.ts`
- `src/i18n/messages.ts`

## Việc còn lại / gợi ý session mới
- Kiểm tra trực quan các style mới trên trình duyệt (đặc biệt `Playfair Display` trên `Matcha Zen` / `Rosé Pine`, và hiệu ứng hover `press`/`lift`).
- Chưa commit git (nên review diff & commit khi ưng ý).
