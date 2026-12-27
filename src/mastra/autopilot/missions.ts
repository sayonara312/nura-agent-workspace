/**
 * "tìm voucher Shopee", "quán phở nào ngon ở quận 3", "làm hộ chiếu cần giấy tờ gì":
 * requests to find something out in the world. Each kind knows what it cannot do without,
 * what to check, which traps to avoid and how to show the result, so the user only says
 * what they want. Pure and free; the search itself starts only after approval.
 */
import { money } from "./format";
import { foldVietnamese, mayNotBeNew } from "./parser";
import { factsFor, type Fact, type Taught } from "./memory";
import { localParts } from "./time";
import type { ActionPayload, MissionId } from "./types";

interface Skill {
  id: MissionId;
  name: string;
  /** Tested on text without accents. */
  match: RegExp;
  /** The one detail without which any answer would be a guess. */
  needs: "object" | "place";
  ask: string;
  check: string;
  avoid: string;
  show: string;
  /** Parallel research tracks: a price needs one, a comparison three. */
  tracks: 1 | 2 | 3;
}

/** Order matters: the first match wins, so the narrow kinds come before the broad ones. */
const SKILLS: readonly Skill[] = [
  {
    id: "deal", name: "Săn ưu đãi", needs: "object", tracks: 2,
    match: /\b(?:voucher|ma giam(?: gia)?|ma freeship|khuyen mai|uu dai|giam gia|flash ?sale|sale|deal|coupon)\b/,
    ask: "Bạn muốn mua món gì, hoặc săn trên sàn nào (Shopee, Tiki, Lazada…)?",
    check: "mã còn hạn hôm nay, đơn tối thiểu, ngành hàng áp dụng, giá cuối cùng sau mã và phí giao",
    avoid: "mã hết hạn, giá gốc bị nâng lên trước khi giảm, trang bắt đăng nhập hoặc nạp tiền mới cho mã",
    show: "ưu đãi, điều kiện, hạn dùng, giá sau giảm, link",
  },
  {
    id: "travel", name: "Tìm vé và chỗ ở", needs: "object", tracks: 3,
    match: /\b(?:ve (?:may bay|tau|xe)|chuyen bay|khach san|homestay|resort|nha nghi|tour|cho o)\b/,
    ask: "Bạn đi đâu, từ đâu và ngày nào?",
    check: "tổng giá đã gồm thuế, hành lý và phí dọn, giờ đi, vị trí, điều kiện đổi và huỷ",
    avoid: "giá chưa gồm phí, chỗ ở ít đánh giá, trang bán vé không rõ công ty",
    show: "lựa chọn, tổng giá, giờ hoặc vị trí, điểm đánh giá, điều kiện huỷ, link",
  },
  {
    id: "health", name: "Hỏi về sức khoẻ", needs: "object", tracks: 2,
    match: /\b(?:trieu chung|bi (?:dau|sot|ho|cam|di ung|mat ngu)\b|tac dung phu|thuoc (?!la\b|lao\b)|benh (?!vien)|vac ?xin)/,
    ask: "Bạn muốn tìm hiểu về thuốc hay triệu chứng nào?",
    check: "nguồn y tế chính thống, liều và chống chỉ định theo nhà sản xuất, dấu hiệu cần đi khám ngay",
    avoid: "chẩn đoán thay bác sĩ, quảng cáo thực phẩm chức năng, lời kể không có nguồn",
    show: "điều đã biết chắc, điều chưa chắc, khi nào phải đi khám, nguồn",
  },
  {
    id: "job", name: "Tìm việc làm", needs: "object", tracks: 3,
    match: /\b(?:viec lam|tuyen dung|thuc tap|cong viec)\b|^tim (?:kiem )?viec\b/,
    ask: "Bạn tìm việc gì, ở đâu?",
    check: "tin còn nhận hồ sơ, mức lương, yêu cầu, công ty có thật",
    avoid: "tin đòi đóng phí hoặc đặt cọc, lương cao bất thường mà không rõ công ty",
    show: "vị trí, công ty, lương, nơi làm, hạn nộp, link",
  },
  {
    id: "housing", name: "Tìm chỗ thuê", needs: "place", tracks: 3,
    match: /\b(?:phong tro|nha tro|thue (?:nha|phong|can ho|mat bang|van phong)|can ho|chung cu|o ghep)\b/,
    ask: "Bạn muốn ở khu vực nào?",
    check: "giá thuê kèm điện, nước, phí dịch vụ, tiền cọc, diện tích, ngày đăng tin",
    avoid: "tin đòi chuyển cọc trước khi xem, ảnh dùng lại ở nhiều tin, giá thấp bất thường",
    show: "chỗ, giá và phí kèm, diện tích, khu vực, ngày đăng, link",
  },
  {
    id: "service", name: "Tìm người làm", needs: "place", tracks: 2,
    match: /\b(?:tho (?!tu\b)|dich vu|gia su|phong kham|benh vien|bac si|nha khoa|luat su|giup viec|giu tre|tiem (?!chung)|(?:sua|ve sinh) (?:may|xe|dien|ong|tu|nha|o to|laptop|quat))/,
    ask: "Bạn cần người làm ở khu vực nào?",
    check: "giá tham khảo, đánh giá gần đây, giấy phép nếu nghề cần, cách liên hệ, giờ làm",
    avoid: "nơi không có địa chỉ, chỉ toàn đánh giá giống nhau, không báo giá trước",
    show: "nơi, giá tham khảo, đánh giá, địa chỉ và liên hệ, link",
  },
  {
    id: "food", name: "Tìm quán", needs: "place", tracks: 2,
    match: /\b(?:quan (?!ao\b|ly\b|he\b|ly\b|\d)|nha hang|cho (?:an|nhau|uong)|(?:(?<!pha )(?:ca phe|cafe)|buffet|an (?:trua|toi|sang|gi)))\b/,
    ask: "Bạn muốn ăn uống ở khu vực nào?",
    check: "còn mở cửa, giờ mở, khoảng giá một người, đánh giá gần đây",
    avoid: "bài quảng cáo, quán đã đóng cửa, điểm cao nhưng rất ít đánh giá",
    show: "quán, món nên gọi, giá một người, giờ mở, địa chỉ, link",
  },
  {
    id: "paperwork", name: "Hỏi thủ tục", needs: "object", tracks: 2,
    match: /\b(?:thu tuc|ho so|giay to|ho chieu|can cuoc|cccd|visa|giay phep|khai sinh|bao hiem|bang lai)\b/,
    ask: "Bạn cần làm thủ tục gì?",
    check: "quy định còn hiệu lực theo cổng dịch vụ công hoặc cơ quan nhà nước, lệ phí, thời hạn",
    avoid: "bài cũ trước khi luật đổi, dịch vụ làm hộ thu phí cao, trang giả mạo cơ quan nhà nước",
    show: "các bước, giấy tờ cần có, nơi nộp, lệ phí, thời gian, nguồn chính thức",
  },
  {
    id: "learn", name: "Tìm chỗ học", needs: "object", tracks: 3,
    match: /\b(?:khoa hoc|hoc bong|lop hoc|trung tam|truong (?:hoc|tieu hoc|trung hoc|dai hoc|quoc te|mam non|mau giao|cap)|lop (?!\d)[a-z]+|tuyen sinh|tai lieu (?:hoc|on)|hoc .+ o dau)\b/,
    ask: "Bạn muốn học gì?",
    check: "học phí, lịch và thời lượng, trình độ đầu vào, đánh giá của người học, hạn đăng ký",
    avoid: "cam kết đầu ra không kèm điều kiện, khoá đã đóng, đánh giá do nơi bán tự đăng",
    show: "lựa chọn, học phí, thời lượng, hợp với ai, hạn đăng ký, link",
  },
  {
    id: "event", name: "Tìm chỗ chơi", needs: "place", tracks: 2,
    match: /\b(?:choi (?:gi|dau|o dau)|su kien|concert|trien lam|hoi cho|cho (?:choi|vui choi)|di choi|dia diem)\b/,
    ask: "Bạn muốn đi chơi ở khu vực nào?",
    check: "còn diễn ra, ngày giờ, giá vé, nơi bán vé chính thức",
    avoid: "sự kiện đã qua, vé bán lại không rõ nguồn",
    show: "nơi hoặc sự kiện, ngày giờ, giá vé, địa chỉ, link",
  },
  {
    id: "howto", name: "Tìm cách làm", needs: "object", tracks: 1,
    match: /\b(?:cach (?:lam|nau|sua|tat|bat|xoa|chua|hoc|cai|tay|giat|bao quan|trong|chon)|lam sao|lam the nao|huong dan|cong thuc)\b/,
    ask: "Bạn muốn làm gì?",
    check: "nhiều nguồn cùng nói một cách, dụng cụ cần có, thời gian",
    avoid: "bước nguy hiểm mà không cảnh báo, mẹo chưa ai kiểm chứng",
    show: "chuẩn bị gì, từng bước, lỗi hay gặp, nguồn",
  },
  {
    id: "price", name: "Tra giá", needs: "object", tracks: 1,
    match: /\b(?:ty gia|gia (?!dinh\b|su\b|han\b|re\b|tot\b|duoi\b|tam\b|khoang\b|ca\b)\S.*|gia ca .+)/,
    ask: "Bạn muốn tra giá món gì?",
    check: "giá mới nhất kèm ngày giờ, ít nhất hai nguồn, đơn vị tính",
    avoid: "giá cũ không ghi ngày, giá quảng cáo khác giá bán",
    show: "giá, thời điểm, nguồn, chênh lệch giữa các nguồn",
  },
  {
    id: "product", name: "Chọn hàng", needs: "object", tracks: 3,
    match: /\b(?:mua|san pham|hang|do dung|qua(?: tang| sinh nhat)?|re|chinh hang|loai tot|(?:may (?:giat|lanh|tinh|loc|say|rua|hut)|dien thoai|laptop|tai nghe|tu lanh|tivi|xe (?:may|dap))|(?:cai|loai|hang|mau|con) nao)\b/,
    ask: "Bạn cần mua món gì, tầm giá bao nhiêu?",
    check: "giá đang bán ở ít nhất hai nơi, điểm và số lượng đánh giá, bảo hành, lỗi người dùng hay gặp",
    avoid: "giá rẻ bất thường, shop mới không có đánh giá, hàng nhái, bài đánh giá được tài trợ",
    show: "sản phẩm, giá, điểm đánh giá, điểm mạnh, điểm yếu, link",
  },
  {
    id: "general", name: "Tìm thông tin", needs: "object", tracks: 2,
    match: /^/,
    ask: "Bạn muốn tìm gì?",
    check: "ít nhất hai nguồn độc lập, ngày đăng, nguồn gốc của con số",
    avoid: "tin cũ, bài chép lại nhau, quảng cáo",
    show: "câu trả lời ngắn, các lựa chọn nếu có, điều chưa chắc, link",
  },
];
const skillOf = (id: MissionId) => SKILLS.find((s) => s.id === id)!;
export const missionName = (id: MissionId) => skillOf(id).name;

export interface Mission {
  id: MissionId;
  /** The whole request, as shown to the user. */
  sentence: string;
  /** What to look for, without politeness, place or budget. */
  topic: string;
  place: string | null;
  budget: string | null;
  missing: boolean;
  /** Set when the user taught this kind of search; it then replaces the built-in one. */
  taught?: Taught;
}

const fromTaught = (t: Taught): Skill => {
  const base = skillOf("general");
  return {
    ...base, name: `Tìm ${t.name}`, needs: t.place ? "place" : "object", ask: "Bạn muốn ở khu vực nào?", check: t.check, avoid: t.avoid || base.avoid,
  };
};
const skillFor = (m: { id: MissionId; taught?: Taught }) => (m.taught ? fromTaught(m.taught) : skillOf(m.id));
/** The longest taught name wins, so "sân bóng rổ" beats "sân bóng". */
const taughtFor = (folded: string, taught: readonly Taught[]) =>
  taught
    .filter((t) => ` ${folded.replace(/[^a-z0-9]+/g, " ")} `.includes(` ${foldVietnamese(t.name).replace(/[^a-z0-9]+/g, " ").trim()} `))
    .sort((a, b) => b.name.length - a.name.length)[0];

const LEAD = /^(?:(?!cho (?:(?:toi|minh|em) )?hoi\b|muon thue\b)(?:hay|nho|nura|agent|ban|oi|a|giup|gium|ho|cho|toi|minh|em|anh|chi|dang|can|muon|voi)[ ,]+)+/;
const VERB =
  /^(?:cho (?:(?:toi|minh|em) )?hoi|muon(?= thue)|tim kiem|tim hieu|tim|kiem(?! tra| soat| diem)|san(?= (?:tim|voucher|ma|sale|deal|ve|hang|khuyen|uu))|canh(?= (?:gia|sale|ve|voucher|deal|ma|khuyen))|theo doi(?= gia)|goi y|tu van|tra cuu|tra(?= (?:gia|giup|gium|ho)\b)|so sanh(?= gia)|xem(?= gia))(?= |$)(?: (?:tim|giup|gium|ho|cho)(?= |$)(?: (?:toi|minh|em)(?= |$))?)?(?: (?:thong tin|mot so|mot vai|vai|cac|nhung|ve(?! (?:may bay|tau|xe|sinh|xem|concert))|xem)(?= |$))*/;
/** Clear without a verb, wherever the sentence starts. */
const BARE = [
  /^(?:voucher|ma giam gia|ma freeship|khuyen mai|flash ?sale|coupon|ty gia)\b/,
  /^ve may bay\b/,
  /^gia .+ (?:hom nay|bao nhieu|hien nay|hien tai|the nao)\b/,
  /^gia (?:vang|xang|dien|dau|bac|gao|do la|usd|bitcoin|dat|heo hoi)\b/,
  /\bgia (?:bao nhieu|khoang bao nhieu)\b/,
  /^(?:thu tuc|lam sao (?:de|cho)|lam the nao)\b/,
  /^cach (?:lam|nau|sua|tat|bat|xoa|chua|hoc|cai|tay|giat|bao quan|trong|chon)\b/,
  /\bcan (?:nhung )?(?:giay to|ho so|thu tuc) gi\b/,
  /\bnao (?:[a-z]+ ){0,3}(?:tot|ngon|re|uy tin|ben|dep|chat luong|dang mua)\b/,
  /\btim (?:giup|ho|gium)(?: (?:toi|minh|em))?$/,
  /^nen (?:mua|chon|dung|hoc|an|di) .*\b(?:nao|gi|o dau)\b/,
  /^(?:mua|an|sua|hoc|thue|kham|cho|quan) .*\b(?:o dau|cho nao)\b/,
];
/** A question about a kind of thing nobody keeps in their own calendar, such as vouchers or clinics. */
const WORLD: ReadonlySet<MissionId> = new Set(["deal", "travel", "health", "job", "housing", "service", "food", "paperwork", "learn", "event"]);
const ASKS = /(?<!\b(?:khi|luc|chung|hom|ngay|the|may|nhu the) )\b(?:nao|gi)\b|\b(?:o dau|di dau|choi dau)\b|\bco .+ (?:khong|ko)$/;
const DAY_FIRST = /^(?:(?:sang|trua|chieu|toi) (?:nay|mai)|hom nay|cuoi tuan(?: nay)?) (?=\S)/;
/** Personal errands and things that are over, not something to look up. */
const NOT_LOOKUP = /^tim (?:lai|thay|gap|den|duoc|ra)\b|^tim (?:chia khoa|dien thoai bi)|\b(?:xong|roi|duoc chua)$/;
const REPORTED = /^(?:hoi|nhac|goi(?! y)|nhan|ghi|y tuong|note|dung|khong|huy|neu|da|vua|moi|hom|mai|sang|chieu|toi (?:nay|mai|da)|thu [2-7])\b/;
const CLOCK = /\b(?!24h)\d{1,2}(?:h\d{0,2}|:\d{2}| gio)\b/;
const REPEATS = /\b(?:moi|hang) (?:ngay|tuan|thang|sang|trua|chieu|toi|dem|thu)\b/;

const AMOUNT = "\\d[\\d.,]*\\s?(?:k|nghin|ngan|trieu|tr|cu|ty|usd|do|dong|d)\\d*(?![a-z])";
const BUDGET = new RegExp(`(?:\\b(?:gia|tam gia|ngan sach|trong|duoi|tam|khoang|khong qua|toi da|tren|tu|re hon)\\s+)*(?:\\d[\\d.,]*\\s?(?:-|den|toi)\\s?)?\\b${AMOUNT}(?: tro (?:xuong|lai))?`);
const END = "(?=\\s+(?:gia|duoi|tam|khoang|khong qua|toi da|cho|co|ma|re|ngon|tot|uy tin|dep|nao|vao|ngay|trong|hom nay|toi nay|cuoi tuan|voi|nhe|nha|di|gium|giup)\\b|\\s*[,.;:?!]|\\s*$)";
const PLACE_PLAIN = new RegExp(`\\b(?:o|gan|quanh|khu vuc)\\s+(?!dau|cho nao|cung)(\\S.*?)${END}`);
const PLACE_NAME = /\b(?:quan \d{1,2}|q\.? ?\d{1,2}|sai gon|ha noi|da nang|hai phong|can tho|da lat|nha trang|tp ?hcm|hcm|ho chi minh|hue|vung tau|thu duc|binh thanh|go vap|cau giay|dong da)\b/;

/** Words that say what kind of help is wanted, but not what for. */
const EMPTY = new Set(
  ("thong tin voucher ma giam gia sale deal coupon flash flashsale freeship khuyen mai uu dai hoac va hay re tot ngon ben dep uy tin chat luong hang " +
    "mua ban do loai cai mon mot nhung cac cho toi minh em nao gi o dau hom nay moi nhat nhat vua lai viec lam cong tuyen dung thuc tap thu tuc ho so giay to " +
    "cach lam the sao de huong dan can nen dung chon thuoc trieu chung ve xe homestay tour nghien cuu voi di dang tim kiem giup hieu bao nhieu nhe nha a").split(" "),
);
/** Single syllables of these mean other things: "sân", "bóng", "máy". */
const EMPTY_PAIRS = /\b(?:san pham|khoa hoc|hoc bong|khach san|may bay|chuyen bay|ve tau)\b/g;
const says = (folded: string) => (folded.replace(EMPTY_PAIRS, " ").match(/[a-z0-9]+/g) ?? []).some((w) => !EMPTY.has(w));

function cut(text: string, m: { index: number; 0: string } | null): string {
  return m ? `${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}`.replace(/\s+/g, " ").trim() : text;
}

function findPlace(text: string): { index: number; 0: string; place: string } | null {
  const folded = foldVietnamese(text);
  const accented = folded !== text.toLowerCase();
  // The end markers are plain, so the accented words are looked up first and the end on the folded copy.
  const said = accented
    ? /(?<!\p{L})(?:ở|gần|tại|quanh|khu vực)\s+(?!đâu|chỗ|sao)(?=\S)/iu.exec(text)
    : PLACE_PLAIN.exec(folded);
  if (said) {
    const from = said.index + (accented ? said[0].length : said[0].length - said[1].length);
    const rest = folded.slice(from);
    const end = new RegExp(`^\\S.*?${END}`).exec(rest);
    const place = text.slice(from, from + (end ? end[0].length : rest.length)).trim();
    if (place) return { index: said.index, 0: text.slice(said.index, from + place.length), place };
  }
  const name = PLACE_NAME.exec(folded);
  return name && { index: name.index, 0: text.slice(name.index, name.index + name[0].length), place: text.slice(name.index, name.index + name[0].length) };
}

function read(sentence: string, body: string, forced?: MissionId, own?: Taught): Mission {
  const folded = foldVietnamese(body);
  let skill = own ? fromTaught(own) : forced ? skillOf(forced) : SKILLS.find((s) => s.match.test(folded))!;
  const amount = BUDGET.exec(folded);
  const budget = amount ? body.slice(amount.index, amount.index + amount[0].length).trim() : null;
  let topic = cut(body, amount);
  const found = findPlace(topic);
  // In "vé từ Sài Gòn đi Huế" the names are the trip itself.
  const where = found && skill.id === "travel" && !/^(?:ở|o|gần|gan|tại|quanh)(?!\p{L})/iu.test(found[0]) ? null : found;
  topic = cut(topic, where).replace(/[\s,.:;?!–-]+$/u, "").replace(/(?: (?:nhé|nha|ạ|đi|giúp tôi|giùm tôi|cho tôi|với))+$/iu, "").trim();
  const place = where?.place ?? null;
  if (!own && skill.id === "general" && (budget || /\bnao\b/.test(folded))) skill = skillOf("product");
  const missing = skill.needs === "place" ? place === null : !says(foldVietnamese(topic)) && !(place && skill.id !== "deal" && skill.id !== "product");
  return { id: skill.id, sentence: sentence.slice(0, 200), topic: (topic || body).slice(0, 120), place: place?.slice(0, 60) ?? null, budget: budget?.slice(0, 40) ?? null, missing, ...(own && { taught: own }) };
}

export function parseMission(raw: string, taught: readonly Taught[] = []): Mission | null {
  const text = raw.normalize("NFC").trim().replace(/\s+/g, " ");
  if (text.length < 4 || text.length > 300) return null;
  const folded = foldVietnamese(text);
  if (REPEATS.test(folded) || (CLOCK.test(folded) && !/\b(?:chuyen bay|ve (?:may bay|tau|xe))\b/.test(folded))) return null;
  const from = LEAD.exec(folded)?.[0].length ?? 0;
  const asked = folded.slice(from);
  if (NOT_LOOKUP.test(asked)) return null;
  const own = taughtFor(asked, taught);
  const plainly = asked.replace(DAY_FIRST, "");
  if (ASKS.test(asked) && !REPORTED.test(plainly) && !VERB.test(asked) && (own || WORLD.has(SKILLS.find((s) => s.match.test(plainly))!.id))) {
    return read(text, text.slice(from + asked.length - plainly.length), undefined, own);
  }
  if (REPORTED.test(asked)) return null;
  const verb = VERB.exec(asked);
  if (verb) {
    // "sẵn" and "kiểm" are other words; only the unaccented or right spelling counts.
    const word = text.slice(from).split(" ")[0].toLowerCase();
    if (/[^\x00-\x7f]/.test(word) && !["tìm", "kiếm", "săn", "gợi", "tư", "muốn"].includes(word)) return null;
    const body = text.slice(from + verb[0].length).trim();
    return read(text, /^tim (?:kiem )?viec\b/.test(asked) ? `việc làm ${body.replace(/^việc(?: làm)?\s*/iu, "")}`.trim() : body, undefined, own);
  }
  if (from > 0 && !BARE.some((p) => p.test(asked))) return null;
  // Words such as "không" in front change the meaning; a question mark or "nào" does not.
  if (!BARE.some((p) => p.test(asked)) || (mayNotBeNew(text) && /(?<!\p{L})(?:đừng|nếu|huỷ|hủy|nói là|bảo là)(?!\p{L})/iu.test(text))) return null;
  return read(text, text.slice(from).replace(/ tìm (?:giúp|hộ|giùm)(?: (?:tôi|mình|em))?$/iu, ""), undefined, own);
}

/** The next message, read as the missing detail. Null when it is about something else. */
export function completeMission(asked: Mission, raw: string): Mission | null {
  const text = raw.normalize("NFC").trim().replace(/[.!\s]+$/, "").replace(/\s+/g, " ");
  const folded = foldVietnamese(text);
  if (text.split(" ").length > 14 || (REPORTED.test(folded) && asked.id !== "travel") || (CLOCK.test(folded) && asked.id !== "travel") || REPEATS.test(folded)) return null;
  const skill = skillFor(asked);
  if (skill.needs === "place") {
    if (/^(?:dau|cho nao|o dau) cung (?:duoc|dc)$/.test(folded)) return { ...asked, missing: false };
    // A task or an expense is not the name of a place.
    if (/^(?:mua|goi|nop|tra|an|uong|hop|gui|lam|di)\b/.test(folded) || new RegExp(AMOUNT).test(folded)) return null;
    const place = text.replace(/^(?:ở|gần|tại|quanh|khu vực|o|gan)\s+/iu, "").slice(0, 60);
    return { ...asked, sentence: `${asked.sentence} (${text})`.slice(0, 200), place, missing: false };
  }
  const said = read(`${asked.sentence} (${text})`, text.replace(/^(?:tôi |mình )?(?:cần |muốn )?(?:mua |tìm )?/iu, "") || text, asked.id, asked.taught);
  if (said.missing) return null;
  return { ...said, topic: asked.id === "deal" ? `voucher ${said.topic}` : said.topic, place: said.place ?? asked.place, budget: said.budget ?? asked.budget };
}

export const needsPlace = (m: { id: MissionId; taught?: Taught }) => skillFor(m).needs === "place";
export const missingQuestion = (mission: Mission) => skillFor(mission).ask;

/** The full instruction for the researchers; the user sees the short version in `plan`. */
export function toPayload(mission: Mission, now: Date, { remembered = null, memory = null, facts = [] }: { remembered?: string | null; memory?: string | null; facts?: readonly Fact[] } = {}): ActionPayload {
  const { id, sentence, topic, place, budget } = mission;
  const skill = skillFor(mission);
  const about = factsFor(id, `${topic} ${sentence}`, facts).slice(0, 5).join("; ");
  const { date, month, year } = localParts(now);
  const limits = [place && `khu vực ${place}`, budget && `ngân sách ${budget}`].filter(Boolean).join("; ");
  const brief = [
    `Yêu cầu: ${sentence}`,
    `Loại việc: ${skill.name}. Ngày hỏi: ${date}/${month}/${year}. Thị trường: Việt Nam nếu người hỏi không nói khác.`,
    ...(limits ? [`Giới hạn: ${limits}.`] : []),
    ...(about ? [`Người hỏi: ${about}. Loại lựa chọn không hợp.`] : []),
    `Cần kiểm chứng: ${skill.check}.`,
    `Loại bỏ: ${skill.avoid}.`,
    `Trình bày: mở đầu bằng một câu nên chọn gì và vì sao, rồi bảng tối đa 5 dòng gồm ${skill.show}.`,
    "Điều gì không xác minh được thì ghi rõ là chưa xác minh, không đoán giá, mã hay ngày.",
  ].join("\n");
  const plan = [
    limits && `${limits[0].toUpperCase()}${limits.slice(1)}${remembered ? ` (${remembered})` : ""}.`,
    about && `Tính cả điều bạn dặn: ${about}.`,
    `Tôi sẽ kiểm tra ${skill.check}.`,
    `Loại ${skill.avoid}.`,
  ].filter(Boolean).join(" ");
  return {
    kind: "research", title: sentence, dueAt: null, allDay: false, amountVnd: null, cron: null, reasons: [],
    mission: { id, ...(mission.taught && { name: skill.name }), topic, place, budget, plan, brief, memory, tracks: skill.tracks },
  };
}

export interface MissionLink {
  name: string;
  url: string;
}

const goodsOf = (topic: string) =>
  topic.replace(/(?<!\p{L})(?:voucher|coupon|mã giảm giá|mã freeship|khuyến mãi|ưu đãi|giảm giá|flash ?sale|sale|deal|shopee|tiki|lazada|mua|sản phẩm|rẻ|tốt|chất lượng|nên|nào|loại|cho|trên|hoặc|và|là|nhất)(?!\p{L})/giu, " ").replace(/\s+/g, " ").trim();

/** The same places for something already on the calendar, such as "săn voucher Shopee" every morning. */
export function itemLinks(title: string, now: Date): MissionLink[] {
  const mission = parseMission(title);
  return mission && !(mission.missing && !needsPlace(mission)) ? missionLinks(mission, now) : [];
}

const BUYS: ReadonlySet<MissionId> = new Set(["deal", "product", "price", "food", "service", "travel"]);
/** Too broad to say that two purchases were of the same thing. */
const BROAD = new Set("máy đồ quà hàng cái chiếc xe vé món tiền quán thợ sửa dịch".split(" "));
const wordsOf = (text: string): string[] => text.normalize("NFC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * What the user paid for the same thing before, from their own records: no shop can say that.
 * Shown to the user only; it never goes into the brief that leaves this machine.
 */
export function pastPurchase(
  { id, topic }: Pick<Mission, "id" | "topic">,
  expenses: ReadonlyArray<{ title: string; amountVnd: number | null; dueAt: string | null }>,
): string | null {
  if (!BUYS.has(id)) return null;
  const wanted = wordsOf(goodsOf(topic)).filter((w) => !["giá", "quán", "thợ", "ngon", "đẹp", "hôm", "nay", "tìm"].includes(w));
  if (wanted.length === 0) return null;
  const same = expenses
    .filter((e) => {
      if (!e.amountVnd || !e.dueAt) return false;
      const bought = wordsOf(e.title.replace(/^(?:(?:mua|ăn|uống|đặt|trả|trả tiền|chi) )+/iu, ""));
      if (bought.length === 0) return false;
      if (bought.length === 1) return bought[0] === wanted[0] && !BROAD.has(bought[0]);
      return bought.every((w) => wanted.includes(w)) || (wanted.length > 1 && wanted.every((w) => bought.includes(w)));
    })
    .sort((a, b) => b.dueAt!.localeCompare(a.dueAt!));
  if (same.length === 0) return null;
  const [last] = same;
  const { date, month, year } = localParts(last.dueAt!);
  const cheapest = Math.min(...same.map((e) => e.amountVnd!));
  return [
    `Lần gần nhất bạn trả ${money(last.amountVnd!)} cho “${last.title.slice(0, 60)}” (${date}/${month}/${year}).`,
    ...(same.length > 1 && cheapest < last.amountVnd! ? [`Rẻ nhất trong ${same.length} lần: ${money(cheapest)}.`] : []),
  ].join(" ");
}

/** Places to look right now, without waiting, a key or any cost. Opened only when the user clicks. */
export function missionLinks({ id, topic, place, budget }: Pick<Mission, "id" | "topic" | "place" | "budget">, now: Date): MissionLink[] {
  const q = (text: string) => encodeURIComponent(text.replace(/\s+/g, " ").trim());
  const all = [topic, place, budget].filter(Boolean).join(" ");
  const google = (text: string, name = "Google"): MissionLink => ({ name, url: `https://www.google.com/search?q=${q(text)}` });
  const map: MissionLink = { name: "Google Maps", url: `https://www.google.com/maps/search/${q([topic, place].filter(Boolean).join(" "))}` };
  const goods = goodsOf(topic);
  const shops = goods
    ? [
        { name: "Shopee", url: `https://shopee.vn/search?keyword=${q(goods)}` },
        { name: "Tiki", url: `https://tiki.vn/search?q=${q(goods)}` },
        { name: "Lazada", url: `https://www.lazada.vn/catalog/?q=${q(goods)}` },
      ]
    : [];
  const { month, year } = localParts(now);
  switch (id) {
    case "deal":
      return [google(`${all} còn hạn tháng ${month}/${year}`), ...shops];
    case "product":
      return [...shops, google(`${all} đánh giá`)];
    case "food":
    case "service":
    case "event":
      return [map, google(all)];
    case "travel":
      return /khách sạn|homestay|resort|nhà nghỉ|chỗ ở/iu.test(topic)
        ? [{ name: "Booking", url: `https://www.booking.com/searchresults.html?ss=${q(place ?? topic)}` }, map]
        : [{ name: "Google Flights", url: `https://www.google.com/travel/flights?q=${q([topic, place].filter(Boolean).join(" "))}` }, google(all)];
    case "paperwork":
      return [google(`${topic} site:gov.vn`, "Trang nhà nước"), google(all)];
    default:
      return id === "general" && place ? [map, google(all)] : [google(all)];
  }
}
