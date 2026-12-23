# Bàn giao: độ tin cậy Daily News Brief (2026-12-23)

## Đã làm
- Prompt `daily-news-brief` v4 đã publish qua gate; schedule `21853dec-…` đặt `maxSubAgents: 2` (ghi trong `data/nura.db`).
- `src/mastra/evals/single-source-label.ts` + test: cảnh báo tin đơn nguồn thiếu nhãn (`unlabeledSingleSourceItems`, không đổi điểm).
- `src/mastra/workflows/source-reconcile.ts` + test, nối vào `deep-research.ts`: URL/title/snippet/ngày lấy từ kết quả tool; lọc 24h khi query nêu rõ cửa sổ 24 giờ.
- Thêm `test:source-label`, `test:source-reconcile` vào `package.json` và `ci.yml`.

## Run live cuối `045e1b13` (60s)
Nhãn 5/5 tin đơn nguồn · URL khớp kết quả tìm kiếm 9/9 · trong 24h 9/9 · 1 URL được khôi phục.

## Còn hở
- `test:hardening` đã sửa ở `be05920`. `test:contracts` từng crash một lần (exit 139) sau `test:layout`, hai lần chạy lại đều qua.
- `POST /api/agents` không chạy publish gate: secret trong `rolePrompt` được lưu nguyên và trả về qua `/api/agents`, `/api/prompts`.
- Report `045e1b13` thiếu mục "Hành động đề xuất"; tin #2 thêm ý "minh chứng thực tế đầu tiên" không có trong nguồn; bảng thống kê ghi nguồn "VTV" không có trong citations. Gate vẫn chấm 100.
- Lọc 24h dựa vào câu chữ trong query (`detectRecencyHours`), chưa phải trường cấu hình của schedule.
- Kiểm tra nhãn không phát hiện tin ghép hai sự kiện khác nhau.
- Mới có 1 run sau khi sửa; chưa biết độ ổn định.
