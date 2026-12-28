/** Ready-made steps for goals that come up in most lives, so a plan is concrete without a model. */
interface Playbook {
  name: string;
  match: RegExp;
  steps: readonly string[];
}

const word = (source: string) => new RegExp(`(?<!\\p{L})(?:${source})(?!\\p{L})`, "iu");

const PLAYBOOKS: readonly Playbook[] = [
  {
    name: "phỏng vấn",
    match: word("phỏng vấn"),
    steps: ["tìm hiểu công ty và vị trí", "soạn ví dụ về việc mình từng làm", "tập trả lời câu hỏi thường gặp", "phỏng vấn thử với một người", "soạn giấy tờ, trang phục và đường đi"],
  },
  {
    name: "thuyết trình",
    match: word("thuyết trình|bài nói"),
    steps: ["chốt thông điệp và dàn ý", "làm slide", "tập nói có bấm giờ", "trình bày thử và sửa theo góp ý", "kiểm tra thiết bị và bản dự phòng"],
  },
  {
    name: "thi",
    match: word("ôn thi|đi thi|kỳ thi|thi (?:cuối|giữa|học|đại|bằng|lái|tiếng)(?: \\p{L}+)?"),
    steps: ["liệt kê phần cần ôn", "ôn phần yếu nhất", "ôn các phần còn lại", "làm đề thử có bấm giờ", "xem lại lỗi sai"],
  },
  {
    name: "chuyến đi",
    match: word("du lịch|chuyến đi|đi phượt"),
    steps: ["chốt ngày đi và ngân sách", "đặt vé đi lại", "đặt chỗ ở", "lên lịch từng ngày", "soạn hành lý và giấy tờ"],
  },
  {
    name: "chuyển nhà",
    match: word("chuyển nhà|dọn sang nhà mới"),
    steps: ["lọc đồ bỏ hoặc cho", "đặt xe chuyển đồ", "đóng gói đồ ít dùng", "báo đổi địa chỉ, điện nước, mạng", "đóng gói đồ còn lại"],
  },
  {
    name: "bữa tiệc",
    match: word("tiệc|(?:tổ chức|làm) sinh nhật"),
    steps: ["chốt khách mời và ngân sách", "đặt chỗ hoặc chốt thực đơn", "gửi lời mời", "mua quà và đồ trang trí", "xác nhận lại lần cuối"],
  },
  {
    name: "bài viết",
    match: word("viết (?:báo cáo|luận văn|tiểu luận|khoá luận|khóa luận|bài)|làm báo cáo"),
    steps: ["gom tài liệu và số liệu", "lập dàn ý", "viết bản nháp", "sửa nội dung", "đọc soát lần cuối"],
  },
  {
    name: "dọn nhà",
    match: word("dọn nhà|tổng vệ sinh"),
    steps: ["lọc đồ không dùng", "dọn bếp", "dọn phòng ngủ", "dọn phòng khách", "dọn nhà tắm và đổ rác"],
  },
];

/** The steps for `sessions` sittings, in order: joined when there are fewer, never dropped. */
export function playbookSteps(topic: string, sessions: number): string[] | null {
  const book = PLAYBOOKS.find((p) => p.match.test(topic.normalize("NFC")));
  if (!book) return null;
  const { name, steps } = book;
  if (sessions >= steps.length) {
    const extra = Array.from({ length: sessions - steps.length }, (_, i) => `làm thêm phần còn vướng (${i + 1})`);
    // The final check stays last.
    return [...steps.slice(0, -1), ...extra, steps[steps.length - 1]].map((s) => `${name}: ${s}`);
  }
  return Array.from({ length: sessions }, (_, i) => {
    const from = Math.floor((i * steps.length) / sessions);
    const to = Math.floor(((i + 1) * steps.length) / sessions);
    return `${name}: ${steps.slice(from, to).join("; ")}`;
  });
}

export const PLAYBOOK_LENGTH = 5;
export const hasPlaybook = (topic: string) => PLAYBOOKS.some((p) => p.match.test(topic.normalize("NFC")));
