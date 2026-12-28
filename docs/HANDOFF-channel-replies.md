# Bàn giao 2026-12-28: bot kênh chat phản hồi theo cách của Claude

## Vấn đề
`@rab m làm dc gì rab` tạo một lượt Deep Research về phần mềm tên "RAB". Các kênh gọi router với
`useLlm: false`, nên mọi câu không khớp mẫu cố định đều thành research. Research xong, kết quả cũng không về thread.

## Cơ chế mới
1. Đọc 8 tin gần nhất của thread, rồi model chọn: trả lời luôn, tra nhanh, hỏi lại một câu, hoặc nghiên cứu sâu (`src/mastra/chat/intent-router.ts`).
2. Nhận việc bằng một câu nêu phạm vi, kèm checklist được sửa tại chỗ khi run chạy (`src/mastra/channels/run-follow-up.ts`).
3. Kết quả gửi về đúng thread: tóm tắt, ý chính, các nguồn được trích. Không ping ai.
4. Mọi lượt được lưu vào thread, nên câu hỏi tiếp dùng lại được báo cáo cũ.

`replyMode: "direct_agent"` không đi qua router LLM. Web chat dùng chung router nên cũng đổi giọng theo.

## Giới hạn
- Việc theo dõi run nằm trong tiến trình listener: restart giữa chừng thì kết quả chỉ còn trên workspace. Chờ tối đa 30 phút.
- Webhook không gửi kết quả về thread, chỉ báo mở workspace.
- Router LLM lỗi thì câu lạ vẫn rơi về research như trước.
- Chưa đặt `NEXT_PUBLIC_APP_URL` thì tin nhắn chỉ có mã lượt chạy, không có link.
