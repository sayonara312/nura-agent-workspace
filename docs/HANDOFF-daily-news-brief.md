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

## Kiểm ý bịa theo từng tin (2026-12-25, chưa push)
- `judgeNewsItems` (`llm-judge.ts`): mỗi tin một lần gọi judge, chỉ kèm đoạn trích của nguồn [C#] tin đó dẫn. Code chỉ giữ câu có thật trong tin. Có câu bị nêu thì verdict `pass` hạ xuống `warn` khi đọc (`capVerdictForNewsItems`), điểm không đổi.
- Giới hạn: judge có thể sót hoặc báo nhầm; đoạn trích web search cắt ở 600 ký tự nên ý đúng nằm ngoài đoạn trích vẫn có thể bị nêu; judge chép sai câu thì cờ bị bỏ; câu dưới 3 từ bị bỏ; tối đa 8 tin, 5 câu mỗi tin; tin không có [C#] hoặc gọi judge lỗi thì không chấm (xem số "đã chấm x/y").
- Chỉ chấm tin trong mục tin nổi bật, không chấm tóm tắt điều hành, bảng, điểm chính.
- Lần gọi judge không tính vào usage ledger/budget (judge cũ cũng vậy). Verdict có thể hiện `pass` cho tới khi judge chạy xong.

## Run live `7bbdd907` (2026-12-25, prompt v5, 61s, bản sao DB trong worktree)
- Chấm 5/5 tin, nêu 5 câu. Đối chiếu tay: không câu nào là bịa sự kiện.
  - 4 câu là nhận định ở phần "Lý do đáng chú ý" (tin #1, #2, #3, #4), dù prompt đã bảo bỏ qua.
  - 1 câu ("và chuỗi cung ứng toàn cầu", tin #3) do đoạn trích C5 bị cắt ngay sau chữ "trong chuỗi".
- Không thấy ý bịa nào bị sót khi đối chiếu 5 tin với đoạn trích. Run này không có ca bịa, nên chưa đo được tỉ lệ bắt đúng.
- Verdict đã là `warn` từ tier-1 (91: thiếu "Hành động đề xuất", 3 tin thiếu nhãn), nên chưa thấy judge tự hạ `pass`.
- `unknownSources` báo nhầm "Đài Phát thanh và Truyền hình Thành phố Hồ Chí Minh" (URL htv.vn, thiếu alias).

## Việc kế tiếp
1. Đã làm: code cắt phần "Lý do đáng chú ý/quan trọng", "Vì sao quan trọng" (từ nhãn đến hết dòng) trước khi chấm; ý bịa nằm trong phần đó không bị bắt. Chưa chạy live lại sau khi sửa.
2. `POST /api/agents` không qua publish gate (lỗi bảo mật còn mở).
3. Lọc 24h đưa thành trường cấu hình của schedule.
4. Merge nhánh `claude/competent-bose-58c2bb` vào `main` (DB local đã ở v5).
