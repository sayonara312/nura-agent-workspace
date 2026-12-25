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

## Cập nhật 2026-12-25: gate bản tin và mạng xã hội
- `news-brief-contract.ts`: bản tin thiếu mục bắt buộc hoặc có tên nguồn trong bảng không khớp trích dẫn thì verdict tối đa `warn`. Chỉ áp dụng cho bản tin.
- Người dùng chọn lấy mọi bài đăng mạng xã hội: prompt v5 đã publish, query schedule đã sửa (DB local ở checkout chính, bản trước đó: `data/nura.db.bak-before-v5`). Mạng xã hội không tính là nguồn kiểm chứng.
- Chưa làm: kiểm ý bịa trong tin. Đề xuất: LLM judge (`llm-judge.ts`) theo từng tin với đoạn trích của nguồn được dẫn, tối đa `warn`; dò từ khoá không đủ (C2 có "first quarter").

## Run live `ce842479` (2026-12-25, prompt v5, 55s, trên bản sao DB trong worktree)
- 94 / `warn`. Đủ mục bắt buộc (có "Hành động đề xuất"). 3 trong 10 citation là bài Facebook.
- Tin #2 (TikTok) chỉ có một trang báo cộng một bài Facebook nhưng thiếu nhãn: gate bắt đúng, model không làm theo prompt.
- Nguồn "24h" trong bảng bị báo lạ: URL được dẫn là `tin.skydoor.net`, snippet ghi "Đọc tin gốc tại 24h.com.vn".
- LLM judge có chạy (100, không có claim nào bị nêu).
- Đã sửa báo nhầm "Yahoo Tech" với `tech.yahoo.com`.
- Chạy live ở worktree cần chép từ checkout chính (đều ngoài git): `.env.local`, `data/nura.db`, `models.config.json`, `mcp.servers.json`.

## Việc kế tiếp
1. Kiểm ý bịa theo từng tin bằng LLM judge (chưa làm).
2. `POST /api/agents` không qua publish gate (lỗi bảo mật còn mở).
3. Lọc 24h đưa thành trường cấu hình của schedule.
4. Merge nhánh `claude/competent-bose-58c2bb` vào `main` (DB local đã ở v5).
