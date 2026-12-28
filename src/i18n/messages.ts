export const LOCALES = ["vi", "en"] as const;
export type Locale = (typeof LOCALES)[number];

export const DEFAULT_LOCALE: Locale = "vi";
export const LOCALE_COOKIE = "nura_locale";

export function isLocale(value: string | undefined | null): value is Locale {
  return value === "vi" || value === "en";
}

export function getIntlLocale(locale: Locale): string {
  return locale === "vi" ? "vi-VN" : "en-US";
}

export const LOCALE_LABELS: Record<Locale, string> = {
  vi: "VI",
  en: "EN",
};

const vi = {
  nav: {
    ariaLabel: "Điều hướng workspace",
    chat: "Trò chuyện",
    agents: "Agent",
    connections: "Kết nối",
    autopilot: "Autopilot",
    schedules: "Lịch chạy",
    models: "Mô hình",
    permissions: "Phân quyền",
    governance: "Kiểm duyệt",
    readiness: "Giám sát",
    lessons: "Bài học",
    languages: "Ngôn ngữ",
    layout: "Giao diện",
    database: "Cơ sở dữ liệu",
    localWorkspace: "Workspace cục bộ",
    languageLabel: "Ngôn ngữ",
    themeLabel: "Giao diện",
    themeLight: "Sáng",
    themeDark: "Tối",
    themeSystem: "Hệ thống",
  },
  common: {
    loading: "Đang tải…",
    save: "Lưu",
    saved: "Đã lưu",
    delete: "Xóa",
    edit: "Chỉnh sửa",
    cancel: "Hủy",
    close: "Đóng",
    refresh: "Làm mới",
    confirm: "Xác nhận",
    search: "Tìm kiếm",
    approve: "Duyệt",
    reject: "Từ chối",
    yes: "Có",
    no: "Không",
    all: "Tất cả",
    enabled: "Bật",
    status: "Trạng thái",
    actions: "Thao tác",
    role: "Vai trò",
    name: "Tên",
    optional: "tùy chọn",
  },
  chat: {
    threads: "Hội thoại",
    newThread: "Hội thoại mới",
    noThreads: "Chưa có hội thoại nào.",
    deleteThread: "Xóa hội thoại",
    searchPlaceholder: "Tìm hội thoại…",
    noSearchMatches: "Không tìm thấy hội thoại phù hợp.",
    clearSearch: "Xóa bộ lọc",
    renameThread: "Đổi tên hội thoại",
    confirmDelete: "Xóa?",
    toggleHistory: "Ẩn/hiện lịch sử chat",
    groupToday: "Hôm nay",
    groupYesterday: "Hôm qua",
    groupLast7Days: "7 ngày qua",
    groupOlder: "Cũ hơn",
    errDeleteThread: "Không thể xóa hội thoại.",
    errRenameThread: "Không thể đổi tên hội thoại.",
    justNow: "Vừa xong",
    emptyHistoryHint: "Bắt đầu câu hỏi đầu tiên để tạo lịch sử.",
    selectAgent: "Chọn agent",
    emptyTitle: "Nhắn tin cho các agent của bạn",
    emptySubtitle:
      "Hội thoại nhiều lượt giữ ngữ cảnh xuyên suốt và tự động nạp skill phù hợp.",
    presets: [
      "So sánh MCP và A2A 2026",
      "Audit security cho GitLab MR mới nhất",
      "Tóm tắt incident latency trên Mattermost",
    ],
    sourcesHeading: "Nguồn tham khảo",
    copyMd: "Sao chép MD",
    copied: "Đã sao chép",
    viewTrace: "Xem Trace",
    replyPlaceholder: "Trả lời trong hội thoại…",
    messagePlaceholder: "Nhắn cho Nura…",
    sendMessage: "Gửi tin nhắn",
    errCreateThread: "Không thể tạo hội thoại.",
    errSendMessage: "Không thể gửi tin nhắn.",
  },
  agents: {
    titleAgents: "Agent",
    titleSkills: "Skill",
    tabAgents: "Agent",
    tabSkills: "Skill",
    newAgent: "Thêm Agent",
    newSkill: "Thêm Skill",
    createAgent: "Tạo Agent",
    createSkill: "Tạo Skill",
    deleteAgent: "Xóa agent",
    deleteSkill: "Xóa skill",
    agentNamePlaceholder: "Tên agent",
    tokenBudgetPlaceholder: "Ngân sách token",
    agentDescPlaceholder: "Mô tả ngắn",
    mcpServersPlaceholder: "MCP server (phân cách bằng dấu phẩy)",
    rolePromptPlaceholder: "Prompt vai trò / hướng dẫn…",
    skillNamePlaceholder: "Tên skill",
    skillTagsPlaceholder: "Thẻ kích hoạt (phân cách bằng dấu phẩy)",
    skillDescPlaceholder: "Mô tả 1 dòng (hiển thị trong bộ định tuyến)",
    skillBodyPlaceholder: "Nội dung SKILL.md đầy đủ (nạp khi cần)…",
    colAgent: "Agent",
    colRole: "Vai trò",
    colBudget: "Ngân sách",
    colPrompt: "Prompt",
    colSkill: "Skill",
    colTags: "Thẻ",
    colVersion: "Phiên bản",
  },
  connections: {
    title: "Kết nối",
    probe: "Kiểm tra",
    tabAll: "Tất cả",
    colName: "Tên",
    colType: "Loại",
    colTransport: "Giao thức",
    empty: "Chưa tìm thấy kết nối nào.",
    online: "Trực tuyến",
    offline: "Ngoại tuyến",
    untested: "Chưa kiểm tra",
    lastChecked: "Kiểm tra lúc",
    missingEnv: (count: number) => `Thiếu ${count} biến env`,
    probeSummary: (active: number, tools: number) =>
      `Kiểm tra: ${active} đang hoạt động · ${tools} tool đã phát hiện`,
  },
  autopilot: {
    title: "Autopilot",
    subtitle: "Viết một dòng. Autopilot lo phần còn lại, và chỉ tự làm những gì bạn đã cho phép.",
    placeholder: "mai 9h họp với Lan; mua sách 120k; nhắc tôi uống thuốc mỗi ngày 21h",
    send: "Giao việc",
    hint: "Mỗi việc một dòng, hoặc ngăn cách bằng dấu chấm phẩy.",
    kindEvent: "Lịch hẹn",
    kindTask: "Việc cần làm",
    kindExpense: "Chi tiêu",
    kindNote: "Ghi chú",
    kindResearch: "Nghiên cứu",
    kindRoutine: "Việc định kỳ",
    kindChange: "Thay đổi",
    opCancel: "Huỷ",
    opMove: "Dời",
    opDone: "Đánh dấu xong",
    wholeSeries: "cả chuỗi",
    changePreview: "Tôi sẽ tìm việc khớp rồi hỏi lại bạn",
    pendingTitle: "Chờ bạn quyết định",
    pendingEmpty: "Không có gì cần duyệt.",
    habitBadge: "Nhận ra từ thói quen của bạn",
    reasonAmbiguousHour: "Giờ sáng hay chiều?",
    reasonTimePassed: "Giờ này hôm nay đã qua, tôi chuyển sang ngày mai",
    reasonInPast: "Thời điểm này đã qua",
    reasonAmountOnly: "Có phải khoản chi không?",
    reasonMissingDay: "Chưa rõ thứ mấy",
    reasonRephrased: "Tôi suy ra từ câu của bạn, kiểm tra giúp tôi",
    statusClosed: "đã khép lại",
    reasonMentionsExisting: "Câu này nhắc tới việc bạn đang có; duyệt sẽ tạo thêm việc mới",
    reasonNotNew: "Có vẻ là huỷ, đổi, hỏi hoặc kể lại. Tôi không thấy việc nào khớp; duyệt sẽ tạo việc mới",
    stuckTitle: "Đang kẹt",
    stuckPostponed: "Số lần đã dời",
    stuckWaiting: "Số ngày đã chờ",
    slotLearned: "Bạn hay xong việc quanh giờ này",
    scheduleAt: "Xếp vào",
    drop: "Bỏ hẳn",
    dropped: "Đã bỏ",
    restore: "Lấy lại",
    agendaTitle: "Sắp tới",
    agendaEmpty: "Lịch đang trống.",
    noDue: "Không hạn",
    overdue: "Quá hạn",
    markDone: "Đánh dấu xong",
    focusConflict: "Hai việc sát giờ nhau",
    focusOverdue: "Quá hạn, nên xử lý trước",
    focusNext: "Tiếp theo",
    focusClear: "Không có gì gấp.",
    spent: "Đã chi tháng này",
    spentBefore: "Cùng kỳ tháng trước",
    missionLater: "Đến giờ tôi sẽ nhắc kèm sẵn link để xem",
    missionNow: "Xem ngay, không cần chờ:",
    planBadge: "Kế hoạch",
    planApprove: "Nhận cả kế hoạch",
    planReject: "Bỏ kế hoạch",
    kindMemory: "Ghi nhớ",
    memoryTitle: "Tôi biết về bạn",
    memoryHint: "Nói “nhớ là tôi dị ứng hải sản”, hoặc dạy tôi: “dạy: tìm sân bóng thì kiểm tra giá giờ, đèn, hỏi khu vực”.",
    memoryForget: "Quên điều này",
    baseTitle: "Nền tảng",
    baseBackup: "Bản sao lưu gần nhất",
    baseNoBackup: "Chưa có",
    baseBackupNow: "Sao lưu ngay",
    baseRules: "Hiểu câu, lịch, chi tiêu, trí nhớ",
    baseSearch: "Tự tìm trên mạng",
    baseAi: "AI đọc câu khó",
    baseTelegram: "Nhắn qua Telegram",
    baseOn: "Sẵn sàng",
    baseOff: "Chưa bật",
    phrasesTitle: "Cách nói riêng của bạn",
    phrasesHint: "Khi tôi không hiểu, bạn nói lại rõ hơn rồi duyệt; tôi sẽ nhớ.",
    phraseMeans: "nghĩa là",
    phraseForget: "Quên câu này",
    phraseLearns: "Duyệt thì tôi nhớ luôn cách nói này",
    slotItem: "[việc]",
    slotTime: "[lúc]",
    teamTitle: "Đội chuyên trách",
    teamHint: "Mỗi người để ý một phần. Cả đội nói tối đa 2 điều mỗi ngày.",
    teamReplan: "Người bám kế hoạch",
    teamReplanDoes: "Sửa kế hoạch khi bạn lỡ một buổi",
    teamPrep: "Người chuẩn bị",
    teamPrepDoes: "Dành thời gian trước việc quan trọng",
    teamEnergy: "Người giữ sức",
    teamEnergyDoes: "Dời bớt khi một ngày quá kín",
    teamMoney: "Thủ quỹ",
    teamMoneyDoes: "Nhớ các khoản chi hằng tháng",
    teamFamily: "Người giữ ngày",
    teamFamilyDoes: "Nhớ sinh nhật và kỷ niệm mỗi năm",
    teamHealth: "Người gác đêm",
    teamHealthDoes: "Để ý khi bạn thức khuya nhiều đêm",
    teamLearning: "Gia sư",
    teamLearningDoes: "Nhắc ôn lại trước khi kịp quên",
    teamPeople: "Người kết nối",
    teamPeopleDoes: "Nhắc người bạn lâu chưa liên lạc",
    teamIdeas: "Người nhặt ý tưởng",
    teamIdeasDoes: "Cứu ý hay nằm quên trong ghi chú",
    teamQuiet: "Đang im lặng",
    teamAccepted: "được nhận",
    trustTitle: "Quyền tự chủ",
    trustHint: "Duyệt 5 lần liên tiếp để mở khoá. Hoàn tác một lần là mất quyền.",
    levelAsk: "Hỏi trước",
    levelAuto: "Tự làm",
    levelAlwaysAsk: "Luôn hỏi",
    grant: "Cho phép tự làm",
    revoke: "Thu hồi",
    routinesTitle: "Đang chạy định kỳ",
    routinesEmpty: "Chưa có việc định kỳ nào.",
    notesTitle: "Ghi chú gần đây",
    activityTitle: "Nhật ký",
    activityEmpty: "Chưa có hoạt động.",
    undo: "Hoàn tác",
    byAuto: "tự làm",
    byHuman: "bạn duyệt",
    statusRejected: "đã từ chối",
    statusUndone: "đã hoàn tác",
    openRun: "Mở báo cáo",
    forbidden: "Autopilot chứa dữ liệu cá nhân nên cần vai trò infra hoặc admin. Khi chạy trên máy của bạn, đặt NURA_DEFAULT_ROLE=admin trong .env.local rồi khởi động lại.",
    failed: "Không thực hiện được. Hãy thử lại.",
  },
  schedules: {
    title: "Lịch chạy",
    runTick: "Chạy kiểm tra",
    newSchedule: "Tạo lịch mới",
    editSchedule: "Chỉnh sửa lịch chạy",
    createScheduleTitle: "Tạo lịch chạy mới",
    drawerSubtitle: "Cấu hình biểu thức cron, múi giờ, quyền chạy và agent gắn kèm.",
    fieldName: "Tên lịch chạy",
    fieldPrompt: "Prompt / tác vụ",
    fieldCron: "Biểu thức Cron",
    fieldTimezone: "Múi giờ",
    fieldRole: "Vai trò thực thi",
    fieldAgent: "Agent gắn kèm",
    fieldAgentDefault: "Mặc định (hệ thống)",
    fieldMaxSubAgents: "Số sub-agent tối đa",
    fieldEnabled: "Kích hoạt lịch chạy",
    cronPresetsLabel: "Gợi ý nhanh",
    lastRun: "Lần chạy gần nhất",
    savedNotice: "Đã lưu lịch chạy.",
    saveError: "Không thể lưu lịch chạy.",
    runError: "Không thể kích hoạt lịch chạy.",
    namePlaceholder: "Tên lịch chạy",
    promptPlaceholder: "Prompt / tác vụ cần chạy…",
    colCron: "Cron",
    colNextRun: "Lần chạy kế tiếp",
    empty: "Chưa có lịch chạy nào.",
    runNow: "Chạy ngay",
    triggeredNotice: (name: string, runId: string) =>
      `Đã kích hoạt "${name}" → run ${runId}`,
    tickNotice: (dueCount: number) => `Đã kiểm tra · ${dueCount} lịch đến hạn`,
  },
  models: {
    title: "Mô hình",
    runsLogged: "Lượt đã ghi",
    tokens: "Token",
    estCost: "Chi phí ước tính",
    colAgent: "Agent",
    colDefaultTier: "Bậc mặc định",
    colPrimary: "Mô hình chính",
    colFallback: "Dự phòng",
    colRetries: "Thử lại",
    tierFast: "Nhanh",
    tierStandard: "Chuẩn",
    tierDeep: "Sâu",
    missingKey: "Thiếu key",
    configuredOk: "Sẵn sàng",
    priceUnknown: "Chưa có giá",
    priceLocal: "Nội bộ $0",
    dryRunTitle: "Mô phỏng định tuyến (Dry-Run)",
    dryRunNoCandidates: "Không có mô hình nào sẵn sàng (thiếu API key).",
    dryRunSkipped: "Đã bỏ qua",
    saveForbidden: "Chỉ admin mới có quyền lưu cấu hình mô hình.",
    saveError: "Không thể lưu cấu hình mô hình.",
    probeAll: "Kiểm tra kết nối",
    probing: "Đang kiểm tra…",
    probeForbidden: "Chỉ admin mới có quyền chạy kiểm tra kết nối trực tiếp.",
    probeError: "Không thể kiểm tra provider.",
    unsavedBadge: "Bản nháp chưa lưu",
    telemetryTitle: "Nhật ký thực thi Runtime gần đây",
    telemetryEmpty: "Chưa có lượt gọi model thật nào trong phiên process hiện tại.",
    setupApi: "Cấu hình API",
    fetchModels: "Lấy model",
    saveAndFetch: "Lưu & lấy model",
    clearKey: "Xoá key",
    customModelOption: "+ Nhập model khác…",
    addFallbackPlaceholder: "+ Thêm model dự phòng…",
    liveGroupSuffix: "live",
    suggestedGroupSuffix: "gợi ý",
    configSaved: "Đã lưu vào .env.local và kiểm tra kết nối.",
    configForbidden: "Chỉ admin mới có quyền cấu hình API key.",
    configError: "Không thể lưu cấu hình provider.",
    tabProviders: "Nhà cung cấp & Key",
    tabRouting: "Định tuyến (3 bậc)",
    tabThresholds: "Ngưỡng & Chất lượng",
    tabPricing: "Bảng giá",
    tabTelemetry: "Giám sát runtime",
    presetGoogleOnly: "Gợi ý: Chỉ Google",
    presetFlashLiteAll: "Gợi ý: Flash Lite toàn bộ",
    preFlightTitle: "Kiểm tra cấu hình",
    preFlightSlots: "ô",
    preFlightErrors: "lỗi",
    preFlightWarnings: "cảnh báo",
    noKeyTag: "chưa có key",
  },
  permissions: {
    title: "Phân quyền",
    colRole: "Vai trò",
    colAllowedMcp: "MCP Server được phép",
    colManageMcp: "Quản lý MCP",
    colApproveLessons: "Duyệt bài học",
    colManageModels: "Quản lý mô hình",
    webOnly: "Chỉ web",
  },
  governance: {
    title: "Kiểm duyệt",
    tabApprovals: "Yêu cầu duyệt",
    tabAudit: "Nhật ký Audit",
    colAction: "Hành động",
    colTarget: "Đích",
    colDecision: "Quyết định",
    colTime: "Thời gian",
    colActor: "Người thực hiện",
    emptyApprovals: "Không có yêu cầu duyệt nào đang chờ.",
    emptyAudit: "Chưa có sự kiện audit nào.",
    statusPending: "chờ duyệt",
    statusApproved: "đã duyệt",
    statusRejected: "từ chối",
  },
  lessons: {
    title: "Bài học",
    subtitle: "Quản trị vòng lặp tự học có kiểm soát — chỉ bài đã duyệt trong top 5 và còn hạn 90 ngày mới được bơm vào prompt.",
    addLesson: "Thêm bài học",
    saveDraft: "Lưu bản nháp",
    tabAll: "Tất cả",
    tabDraft: "Bản nháp",
    tabApproved: "Đã duyệt",
    tabRejected: "Từ chối",
    domainPlaceholder: "lĩnh vực",
    titlePlaceholder: "Tiêu đề ngắn",
    failurePatternPlaceholder: "Mẫu lỗi (tùy chọn)",
    lessonRulePlaceholder: "Quy tắc áp dụng cho các lần chạy sau",
    colLesson: "Bài học",
    colDomain: "Lĩnh vực",
    colDomainKind: "Lĩnh vực & Loại",
    colDates: "Ngày tạo / Cập nhật",
    colPromptEffect: "Hiệu lực Prompt",
    empty: "Không tìm thấy bài học nào.",
    manualNote: "Ghi chú thủ công",
    statusDraft: "bản nháp",
    statusApproved: "đã duyệt",
    statusRejected: "từ chối",
    statActiveTitle: "Đang bơm vào prompt",
    statActiveHint: "còn hạn {days} ngày",
    statDraftTitle: "Chờ duyệt (Bản nháp)",
    statDraftDesc: "Cần quyền infra/admin duyệt để kích hoạt.",
    statInactiveTitle: "Ngoài top {max} / Hết hạn",
    statInactiveHint: "không bơm vào prompt",
    statInactiveDesc: "Cập nhật lại hoặc dọn bớt nếu đã lỗi thời.",
    dupPairsLabel: "{count} cặp trùng",
    noDupLabel: "không trùng",
    dupBannerTitle: "Phát hiện {count} bản nháp trùng nội dung:",
    dupMergeBtn: "Gộp bản trùng",
    dupMergingBtn: "Đang gộp...",
    dupMergedToast: "Đã gộp {count} bản trùng lặp.",
    dupLiveWarn: "Phát hiện bài học trùng nội dung đã tồn tại — hệ thống sẽ chặn tạo bản sao khi lưu.",
    dupSkippedToast: "Bài học trùng nội dung đã tồn tại — giữ nguyên bản cũ.",
    searchPlaceholder: "Tìm tiêu đề, quy tắc, lỗi gốc...",
    allDomains: "Mọi lĩnh vực",
    allKinds: "Mọi loại",
    createdLabel: "Tạo",
    updatedLabel: "Cập nhật lần cuối",
    expiresLabel: "Hết hạn ({days} ngày)",
    ttlRemaining: "Còn {left}/{total} ngày",
    sourceRunLabel: "Run nguồn",
    effectDuplicate: "Trùng lặp",
    effectExpired: "Hết hạn ({days}d)",
    effectActive: "Áp dụng #{rank}/{max}",
    effectOutsideTop: "Ngoài top {max}",
    detailTitle: "Chi tiết bài học",
    failurePatternLabel: "Mẫu lỗi gốc",
    lessonRuleLabel: "Quy tắc bài học",
    domainLabel: "Lĩnh vực",
    kindLabel: "Loại",
    titleLabel: "Tiêu đề",
    editBtn: "Sửa",
    saveChanges: "Lưu thay đổi",
    closeBtn: "Đóng",
    cancelBtn: "Hủy",
    confirmDeleteTitle: "Xác nhận xóa bài học?",
    confirmDeleteBody: "Bạn sắp xóa “{title}”. Thao tác này không thể hoàn tác.",
    confirmDeleteBtn: "Xóa vĩnh viễn",
    loadingText: "Đang tải danh sách bài học...",
    createdToast: "Đã lưu bản nháp mới.",
    updatedToast: "Đã cập nhật nội dung bài học.",
    approvedToast: "Đã duyệt bài học.",
    rejectedToast: "Đã chuyển sang Từ chối.",
    deletedToast: "Đã xóa bài học.",
    createModalTitle: "Thêm bài học mới (vào Bản nháp)",
  },
  languages: {
    title: "Quản lý đa ngôn ngữ",
    subtitle: "Chỉnh sửa, kiểm tra độ phủ và nhập/xuất chuỗi giao diện toàn hệ thống.",
    totalKeys: "Tổng số key",
    customized: "Đã tùy chỉnh",
    missing: "Thiếu nội dung",
    versionLabel: "Phiên bản",
    searchPlaceholder: "Tìm theo key, tiếng Việt hoặc tiếng Anh…",
    allNamespaces: "Tất cả nhóm",
    filterAll: "Tất cả",
    filterCustomized: "Đã sửa",
    filterMissing: "Thiếu / lỗi",
    filterDefault: "Mặc định",
    colKey: "Key / Nhóm",
    colVi: "Tiếng Việt (VI)",
    colEn: "English (EN)",
    kindString: "chuỗi",
    kindArray: "danh sách",
    kindTemplate: "mẫu",
    badgeModified: "Đã sửa",
    badgeMissing: "Thiếu",
    saveRow: "Lưu",
    resetRow: "Mặc định",
    exportJson: "Xuất JSON",
    importJson: "Nhập JSON",
    resetAll: "Khôi phục mặc định",
    resetLocale: "Đặt lại ngôn ngữ",
    importTitle: "Nhập bản dịch JSON",
    importHint: "Dán đối tượng JSON dạng { \"nav.chat\": \"...\" }. Chỉ các key hợp lệ trong hệ thống được áp dụng.",
    importReplaceLabel: "Thay thế toàn bộ bản ghi đè hiện tại của ngôn ngữ này",
    applyImport: "Áp dụng",
    cancel: "Hủy",
    arrayHint: "Mỗi dòng là một mục trong danh sách.",
    placeholderHint: "Giữ nguyên biến động:",
    missingPlaceholderWarn: "Thiếu biến bắt buộc",
    emptyResults: "Không tìm thấy key nào phù hợp bộ lọc.",
    noticeSaved: "Đã lưu bản dịch và áp dụng ngay cho giao diện.",
    noticeReset: "Đã khôi phục về mặc định.",
    noticeImported: "Đã nhập thành công bản dịch.",
    noticeConflict: "Dữ liệu đã được cập nhật ở phiên khác. Vui lòng tải lại trang.",
    noticeForbidden: "Chỉ vai trò infra hoặc admin mới có quyền chỉnh sửa bản dịch.",
    noticeError: "Không thể cập nhật bản dịch. Vui lòng thử lại.",
    confirmResetAll: "Xóa toàn bộ bản dịch tùy chỉnh và quay về mặc định của hệ thống?",
    activePreviewLabel: "Ngôn ngữ hiển thị:",
    reload: "Tải lại",
    pageSizeLabel: "Mỗi trang:",
    showingRange: "Hiển thị",
    prevPage: "Trước",
    nextPage: "Sau",
    firstPage: "Trang đầu",
    lastPage: "Trang cuối",
    pageOf: "Trang",
    addLanguage: "Thêm ngôn ngữ",
    addLanguageTitle: "Thiết lập ngôn ngữ mới",
    codeLabel: "Mã ngôn ngữ (code)",
    codePlaceholder: "vd: ja, ko, zh-cn, fr",
    shortLabel: "Nhãn ngắn",
    shortLabelPlaceholder: "vd: JA",
    nativeNameLabel: "Tên bản ngữ",
    nativeNamePlaceholder: "vd: 日本語",
    intlLocaleLabel: "Mã Intl",
    intlLocalePlaceholder: "vd: ja-JP",
    fallbackLabel: "Ngôn ngữ dự phòng",
    createLanguage: "Tạo ngôn ngữ",
    editTargetLabel: "Ngôn ngữ đích:",
    builtInBadge: "Mặc định",
    customBadge: "Tùy chỉnh",
    disabledBadge: "Đã tắt",
    enableLanguage: "Bật ngôn ngữ",
    disableLanguage: "Tắt ngôn ngữ",
    deleteLanguage: "Xóa ngôn ngữ",
    confirmDeleteLanguage: "Xóa ngôn ngữ này và toàn bộ bản dịch liên quan?",
    noticeLanguageAdded: "Đã thêm ngôn ngữ mới. Bạn có thể dịch hoặc nhập JSON ngay bên dưới.",
    noticeLanguageUpdated: "Đã cập nhật trạng thái ngôn ngữ.",
    noticeLanguageDeleted: "Đã xóa ngôn ngữ tùy chỉnh.",
    fallbackHint: "Chưa dịch — dùng dự phòng",
    aiTranslateMissing: "Dịch AI key thiếu",
    aiTranslateRow: "Đề xuất dịch bằng AI",
    aiTranslating: "Đang dịch AI…",
    aiPreviewTitle: "Xem trước đề xuất dịch AI",
    aiPreviewSummary: "Đã đề xuất",
    aiPreviewFailed: "Lỗi / cần sửa tay",
    aiPreviewSkipped: "Bỏ qua (đã sửa tay)",
    aiApplySelected: "Áp dụng bản dịch",
    aiApplying: "Đang áp dụng…",
    aiDiscard: "Bỏ xem trước",
    aiNoMissing: "Không có key nào đang thiếu cho ngôn ngữ đích này.",
    aiNoProvider: "Chưa cấu hình AI provider. Vui lòng thiết lập API key ở trang Mô hình.",
    aiError: "Không thể tạo đề xuất dịch AI. Vui lòng thử lại.",
    aiAppliedNotice: "Đã áp dụng các bản dịch AI đã chọn.",
    aiCurrentLabel: "Hiện tại",
    aiSuggestedLabel: "Đề xuất AI",
  },
  layout: {
    title: "Quản lý giao diện & Layout",
    subtitle: "Sắp xếp, ẩn/hiện menu sidebar và điều chỉnh bố cục toàn hệ thống.",
    save: "Lưu cấu hình",
    saving: "Đang lưu…",
    resetDefault: "Khôi phục mặc định",
    versionLabel: "Phiên bản",
    unsavedBadge: "Chưa lưu",
    sidebarSettingsTitle: "Bố cục thanh điều hướng (Sidebar)",
    positionLabel: "Vị trí sidebar",
    positionLeft: "Bên trái",
    positionRight: "Bên phải",
    widthLabel: "Độ rộng sidebar",
    widthCompact: "Thu gọn (icon)",
    widthNormal: "Tiêu chuẩn",
    widthWide: "Rộng",
    densityLabel: "Mật độ menu",
    densityCompact: "Gọn",
    densityComfortable: "Thoải mái",
    footerTitle: "Thành phần hiển thị",
    showBrandTitle: "Hiện tên thương hiệu (Nura)",
    showThemeToggle: "Hiện bộ chuyển theme (Sáng / Tối / Hệ thống)",
    showLanguageToggle: "Hiện bộ chuyển ngôn ngữ (VI / EN)",
    showWorkspaceStatus: "Hiện trạng thái workspace cục bộ",
    menuOrderTitle: "Thứ tự & hiển thị menu",
    menuOrderHint: "Dùng mũi tên để đổi thứ tự và nút mắt để ẩn/hiện từng mục. Mục Giao diện luôn hiển thị để tránh tự khóa.",
    lockedLabel: "Cố định",
    moveUp: "Lên",
    moveDown: "Xuống",
    showItem: "Hiện mục",
    hideItem: "Ẩn mục",
    previewTitle: "Xem trước trực tiếp",
    noticeSaved: "Đã lưu cấu hình layout và áp dụng ngay.",
    noticeReset: "Đã khôi phục layout về mặc định.",
    noticeConflict: "Cấu hình đã được cập nhật ở phiên khác. Vui lòng tải lại.",
    noticeForbidden: "Chỉ vai trò infra hoặc admin mới có quyền chỉnh sửa layout.",
    noticeError: "Không thể lưu cấu hình layout. Vui lòng thử lại.",
    manageLanguagesLink: "Đổi tên nhãn menu tại trang Ngôn ngữ",
    reload: "Tải lại",
    shellModeLabel: "Chế độ khung điều hướng",
    modeSidebarLeft: "Sidebar trái",
    modeSidebarRight: "Sidebar phải",
    modeCompactRail: "Rail icon gọn",
    enableCommandPalette: "Bật tìm nhanh Command Palette (Ctrl+K)",
    commandPalettePlaceholder: "Tìm nhanh trang hoặc lệnh…",
    commandPaletteTrigger: "Tìm nhanh",
    commandPaletteEmpty: "Không tìm thấy trang phù hợp.",
    groupCore: "Cốt lõi",
    groupOperations: "Vận hành",
    groupGovernance: "Quản trị",
    groupSystem: "Hệ thống",
    groupCollapseHint: "Nhấn để thu gọn / mở rộng nhóm",
    dragHint: "Kéo thả mục để đổi thứ tự hoặc chuyển nhóm, hoặc dùng nút mũi tên.",
    rolePresetsTitle: "Hiển thị mặc định theo vai trò",
    rolePresetsHint: "Chọn vai trò để bật/tắt mục menu hiển thị mặc định cho từng nhóm người dùng.",
    openMenuLabel: "Mở menu điều hướng",
    closeMenuLabel: "Đóng menu điều hướng",
    themeTokensTitle: "Cấu hình Theme Token",
    themeTokensHint: "Chọn preset màu hoặc tùy chỉnh từng biến CSS cho cả chế độ Sáng và Tối. Thay đổi xem trước ngay và áp dụng sau khi lưu.",
    themePresetLabel: "Bảng màu nhanh (Preset)",
    themeModeLight: "Sáng (Light)",
    themeModeDark: "Tối (Dark)",
    themeModeNote: "Biến CSS được kiểm tra định dạng #RRGGBB an toàn",
    themeOverridesBadge: "tùy chỉnh",
    themeResetTokens: "Đặt lại token",
    themeResetToken: "Khôi phục mặc định",
    themeGroupAccent: "Màu nhấn (Accent)",
    themeGroupSurface: "Nền (Surface)",
    themeGroupInk: "Chữ (Ink)",
    themeGroupLine: "Đường viền (Line)",
    themeGroupStatus: "Trạng thái (Status)",
    studioTabStyles: "Phong cách",
    studioTabTokens: "Theme Token",
    studioTabLayout: "Bố cục & Menu",
    styleGalleryTitle: "Bộ sưu tập phong cách",
    styleGalleryHint: "Mỗi phong cách thay đổi đồng bộ màu sắc, bo góc, độ dày viền, bóng đổ, font chữ và chất liệu nền.",
    liveStageTitle: "Xem trước trực tiếp",
    liveStageBadge: "Trạng thái hoạt động",
    liveStagePrimaryBtn: "Hành động chính",
    liveStageSecondaryBtn: "Phụ",
    wcagMonitorLabel: "Kiểm tra tương phản WCAG",
    wcagInkSurface: "Chữ chính / Nền",
    wcagMutedSurface: "Chữ phụ / Nền",
    wcagAccentSurface: "Màu nhấn / Nền",
  },
  database: {
    title: "Quản lý cơ sở dữ liệu",
    subtitle: "Theo dõi tình trạng LibSQL/SQLite, kiểm tra schema parity, duyệt bảng đã che secret và bảo trì dữ liệu định kỳ.",
    refresh: "Làm mới",
    forbidden: "Tài khoản hiện tại không có quyền xem hoặc quản trị cơ sở dữ liệu (cần vai trò infra hoặc admin).",
    tabOverview: "Bảng & Duyệt dữ liệu",
    tabMaintenance: "Bảo trì & Dọn dẹp",
    cardConnection: "Kết nối",
    cardSize: "Dung lượng ước tính",
    cardTotals: "Tổng dữ liệu",
    cardParity: "Schema Parity",
    parityInSync: "Khớp 100%",
    parityDrift: "Phát hiện lệch schema",
    fkEnabled: "FK Bật",
    fkDisabled: "FK Tắt",
    colTable: "Bảng",
    colGroup: "Nhóm",
    colRows: "Số dòng",
    colColumns: "Cột",
    colRange: "Mốc thời gian",
    colRetention: "Chính sách",
    inspectBtn: "Xem dữ liệu",
    immutableTag: "Bất biến",
    prunableTag: "Có thể dọn",
    protectedTag: "Bảo vệ",
    inspectorTitle: "Trình duyệt bảng",
    searchPlaceholder: "Tìm theo ID, nội dung hoặc trạng thái…",
    emptyRows: "Bảng chưa có dữ liệu hoặc không khớp bộ lọc.",
    prevPage: "Trước",
    nextPage: "Sau",
    maintenanceTitle: "Bảo trì SQLite",
    maintenanceHint: "Chạy kiểm tra toàn vẹn hoặc tối ưu chỉ mục. Lệnh VACUUM yêu cầu quyền admin.",
    runIntegrity: "Kiểm tra toàn vẹn (Integrity)",
    runOptimize: "Tối ưu chỉ mục (Optimize)",
    runVacuum: "Thu gọn tệp (VACUUM)",
    pruneTitle: "Dọn dữ liệu theo thời gian lưu giữ",
    pruneHint: "Luôn chạy Xem trước (Dry Run) trước khi xóa thật. Bảng audit_logs bị khóa cứng không thể xóa.",
    pruneTarget: "Bảng mục tiêu",
    pruneDays: "Cũ hơn (ngày)",
    prunePreview: "Xem trước (Dry Run)",
    pruneExecute: "Thực thi xóa",
    legacyDemoBanner: "Phát hiện bản ghi research_runs cũ (chế độ mô phỏng) từ trước khi bỏ chế độ mô phỏng.",
    legacyDemoAction: "Dọn bản ghi demo cũ",
    exportTitle: "Sao lưu Snapshot JSON",
    exportHint: "Xuất toàn bộ 15 bảng dưới dạng JSON đã che secret (chỉ admin).",
    exportButton: "Tải Snapshot JSON",
  },
  notifications: {
    title: "Thông báo",
    buttonLabel: "Mở thông báo",
    markAllRead: "Đánh dấu đã đọc",
    tabAll: "Tất cả",
    tabApprovals: "Cần duyệt",
    tabRuns: "Lượt chạy",
    tabLessons: "Bài học",
    empty: "Không có thông báo nào.",
    pendingApproval: "Chờ kiểm duyệt",
    draftLesson: "Bài học nháp cần duyệt",
    runFailed: "Lượt chạy thất bại",
    runActive: "Đang chạy",
    runCompleted: "Hoàn thành",
    runCancelled: "Đã hủy",
    unreadLabel: "chưa đọc",
  },
};

export type Messages = {
  nav: {
    ariaLabel: string;
    chat: string;
    agents: string;
    connections: string;
    autopilot: string;
    schedules: string;
    models: string;
    permissions: string;
    governance: string;
    readiness: string;
    lessons: string;
    languages: string;
    layout: string;
    database: string;
    localWorkspace: string;
    languageLabel: string;
    themeLabel: string;
    themeLight: string;
    themeDark: string;
    themeSystem: string;
  };
  common: {
    loading: string;
    save: string;
    saved: string;
    delete: string;
    edit: string;
    cancel: string;
    close: string;
    refresh: string;
    confirm: string;
    search: string;
    approve: string;
    reject: string;
    yes: string;
    no: string;
    all: string;
    enabled: string;
    status: string;
    actions: string;
    role: string;
    name: string;
    optional: string;
  };
  chat: {
    threads: string;
    newThread: string;
    noThreads: string;
    deleteThread: string;
    searchPlaceholder: string;
    noSearchMatches: string;
    clearSearch: string;
    renameThread: string;
    confirmDelete: string;
    toggleHistory: string;
    groupToday: string;
    groupYesterday: string;
    groupLast7Days: string;
    groupOlder: string;
    errDeleteThread: string;
    errRenameThread: string;
    justNow: string;
    emptyHistoryHint: string;
    selectAgent: string;
    emptyTitle: string;
    emptySubtitle: string;
    presets: string[];
    sourcesHeading: string;
    copyMd: string;
    copied: string;
    viewTrace: string;
    replyPlaceholder: string;
    messagePlaceholder: string;
    sendMessage: string;
    errCreateThread: string;
    errSendMessage: string;
  };
  agents: {
    titleAgents: string;
    titleSkills: string;
    tabAgents: string;
    tabSkills: string;
    newAgent: string;
    newSkill: string;
    createAgent: string;
    createSkill: string;
    deleteAgent: string;
    deleteSkill: string;
    agentNamePlaceholder: string;
    tokenBudgetPlaceholder: string;
    agentDescPlaceholder: string;
    mcpServersPlaceholder: string;
    rolePromptPlaceholder: string;
    skillNamePlaceholder: string;
    skillTagsPlaceholder: string;
    skillDescPlaceholder: string;
    skillBodyPlaceholder: string;
    colAgent: string;
    colRole: string;
    colBudget: string;
    colPrompt: string;
    colSkill: string;
    colTags: string;
    colVersion: string;
  };
  connections: {
    title: string;
    probe: string;
    tabAll: string;
    colName: string;
    colType: string;
    colTransport: string;
    empty: string;
    online: string;
    offline: string;
    untested: string;
    lastChecked: string;
    missingEnv: (count: number) => string;
    probeSummary: (active: number, tools: number) => string;
  };
  autopilot: {
    title: string;
    subtitle: string;
    placeholder: string;
    send: string;
    hint: string;
    kindEvent: string;
    kindTask: string;
    kindExpense: string;
    kindNote: string;
    kindResearch: string;
    kindRoutine: string;
    kindChange: string;
    opCancel: string;
    opMove: string;
    opDone: string;
    wholeSeries: string;
    changePreview: string;
    pendingTitle: string;
    pendingEmpty: string;
    habitBadge: string;
    reasonAmbiguousHour: string;
    reasonTimePassed: string;
    reasonInPast: string;
    reasonAmountOnly: string;
    reasonMissingDay: string;
    reasonRephrased: string;
    statusClosed: string;
    reasonMentionsExisting: string;
    reasonNotNew: string;
    stuckTitle: string;
    stuckPostponed: string;
    stuckWaiting: string;
    slotLearned: string;
    scheduleAt: string;
    drop: string;
    dropped: string;
    restore: string;
    agendaTitle: string;
    agendaEmpty: string;
    noDue: string;
    overdue: string;
    markDone: string;
    focusConflict: string;
    focusOverdue: string;
    focusNext: string;
    focusClear: string;
    spent: string;
    spentBefore: string;
    missionLater: string;
    missionNow: string;
    planBadge: string;
    planApprove: string;
    planReject: string;
    kindMemory: string;
    memoryTitle: string;
    memoryHint: string;
    memoryForget: string;
    baseTitle: string;
    baseBackup: string;
    baseNoBackup: string;
    baseBackupNow: string;
    baseRules: string;
    baseSearch: string;
    baseAi: string;
    baseTelegram: string;
    baseOn: string;
    baseOff: string;
    phrasesTitle: string;
    phrasesHint: string;
    phraseMeans: string;
    phraseForget: string;
    phraseLearns: string;
    slotItem: string;
    slotTime: string;
    teamTitle: string;
    teamHint: string;
    teamReplan: string;
    teamReplanDoes: string;
    teamPrep: string;
    teamPrepDoes: string;
    teamEnergy: string;
    teamEnergyDoes: string;
    teamMoney: string;
    teamMoneyDoes: string;
    teamFamily: string;
    teamFamilyDoes: string;
    teamHealth: string;
    teamHealthDoes: string;
    teamLearning: string;
    teamLearningDoes: string;
    teamPeople: string;
    teamPeopleDoes: string;
    teamIdeas: string;
    teamIdeasDoes: string;
    teamQuiet: string;
    teamAccepted: string;
    trustTitle: string;
    trustHint: string;
    levelAsk: string;
    levelAuto: string;
    levelAlwaysAsk: string;
    grant: string;
    revoke: string;
    routinesTitle: string;
    routinesEmpty: string;
    notesTitle: string;
    activityTitle: string;
    activityEmpty: string;
    undo: string;
    byAuto: string;
    byHuman: string;
    statusRejected: string;
    statusUndone: string;
    openRun: string;
    forbidden: string;
    failed: string;
  };
  schedules: {
    title: string;
    runTick: string;
    newSchedule: string;
    editSchedule: string;
    createScheduleTitle: string;
    drawerSubtitle: string;
    fieldName: string;
    fieldPrompt: string;
    fieldCron: string;
    fieldTimezone: string;
    fieldRole: string;
    fieldAgent: string;
    fieldAgentDefault: string;
    fieldMaxSubAgents: string;
    fieldEnabled: string;
    cronPresetsLabel: string;
    lastRun: string;
    savedNotice: string;
    saveError: string;
    runError: string;
    namePlaceholder: string;
    promptPlaceholder: string;
    colCron: string;
    colNextRun: string;
    empty: string;
    runNow: string;
    triggeredNotice: (name: string, runId: string) => string;
    tickNotice: (dueCount: number) => string;
  };
  models: {
    title: string;
    runsLogged: string;
    tokens: string;
    estCost: string;
    colAgent: string;
    colDefaultTier: string;
    colPrimary: string;
    colFallback: string;
    colRetries: string;
    tierFast: string;
    tierStandard: string;
    tierDeep: string;
    missingKey: string;
    configuredOk: string;
    priceUnknown: string;
    priceLocal: string;
    dryRunTitle: string;
    dryRunNoCandidates: string;
    dryRunSkipped: string;
    saveForbidden: string;
    saveError: string;
    probeAll: string;
    probing: string;
    probeForbidden: string;
    probeError: string;
    unsavedBadge: string;
    telemetryTitle: string;
    telemetryEmpty: string;
    setupApi: string;
    fetchModels: string;
    saveAndFetch: string;
    clearKey: string;
    customModelOption: string;
    addFallbackPlaceholder: string;
    liveGroupSuffix: string;
    suggestedGroupSuffix: string;
    configSaved: string;
    configForbidden: string;
    configError: string;
    tabProviders: string;
    tabRouting: string;
    tabThresholds: string;
    tabPricing: string;
    tabTelemetry: string;
    presetGoogleOnly: string;
    presetFlashLiteAll: string;
    preFlightTitle: string;
    preFlightSlots: string;
    preFlightErrors: string;
    preFlightWarnings: string;
    noKeyTag: string;
  };
  permissions: {
    title: string;
    colRole: string;
    colAllowedMcp: string;
    colManageMcp: string;
    colApproveLessons: string;
    colManageModels: string;
    webOnly: string;
  };
  governance: {
    title: string;
    tabApprovals: string;
    tabAudit: string;
    colAction: string;
    colTarget: string;
    colDecision: string;
    colTime: string;
    colActor: string;
    emptyApprovals: string;
    emptyAudit: string;
    statusPending: string;
    statusApproved: string;
    statusRejected: string;
  };
  lessons: {
    title: string;
    subtitle: string;
    addLesson: string;
    saveDraft: string;
    tabAll: string;
    tabDraft: string;
    tabApproved: string;
    tabRejected: string;
    domainPlaceholder: string;
    titlePlaceholder: string;
    failurePatternPlaceholder: string;
    lessonRulePlaceholder: string;
    colLesson: string;
    colDomain: string;
    colDomainKind: string;
    colDates: string;
    colPromptEffect: string;
    empty: string;
    manualNote: string;
    statusDraft: string;
    statusApproved: string;
    statusRejected: string;
    statActiveTitle: string;
    statActiveHint: string;
    statDraftTitle: string;
    statDraftDesc: string;
    statInactiveTitle: string;
    statInactiveHint: string;
    statInactiveDesc: string;
    dupPairsLabel: string;
    noDupLabel: string;
    dupBannerTitle: string;
    dupMergeBtn: string;
    dupMergingBtn: string;
    dupMergedToast: string;
    dupLiveWarn: string;
    dupSkippedToast: string;
    searchPlaceholder: string;
    allDomains: string;
    allKinds: string;
    createdLabel: string;
    updatedLabel: string;
    expiresLabel: string;
    ttlRemaining: string;
    sourceRunLabel: string;
    effectDuplicate: string;
    effectExpired: string;
    effectActive: string;
    effectOutsideTop: string;
    detailTitle: string;
    failurePatternLabel: string;
    lessonRuleLabel: string;
    domainLabel: string;
    kindLabel: string;
    titleLabel: string;
    editBtn: string;
    saveChanges: string;
    closeBtn: string;
    cancelBtn: string;
    confirmDeleteTitle: string;
    confirmDeleteBody: string;
    confirmDeleteBtn: string;
    loadingText: string;
    createdToast: string;
    updatedToast: string;
    approvedToast: string;
    rejectedToast: string;
    deletedToast: string;
    createModalTitle: string;
  };
  languages: {
    title: string;
    subtitle: string;
    totalKeys: string;
    customized: string;
    missing: string;
    versionLabel: string;
    searchPlaceholder: string;
    allNamespaces: string;
    filterAll: string;
    filterCustomized: string;
    filterMissing: string;
    filterDefault: string;
    colKey: string;
    colVi: string;
    colEn: string;
    kindString: string;
    kindArray: string;
    kindTemplate: string;
    badgeModified: string;
    badgeMissing: string;
    saveRow: string;
    resetRow: string;
    exportJson: string;
    importJson: string;
    resetAll: string;
    resetLocale: string;
    importTitle: string;
    importHint: string;
    importReplaceLabel: string;
    applyImport: string;
    cancel: string;
    arrayHint: string;
    placeholderHint: string;
    missingPlaceholderWarn: string;
    emptyResults: string;
    noticeSaved: string;
    noticeReset: string;
    noticeImported: string;
    noticeConflict: string;
    noticeForbidden: string;
    noticeError: string;
    confirmResetAll: string;
    activePreviewLabel: string;
    reload: string;
    pageSizeLabel: string;
    showingRange: string;
    prevPage: string;
    nextPage: string;
    firstPage: string;
    lastPage: string;
    pageOf: string;
    addLanguage: string;
    addLanguageTitle: string;
    codeLabel: string;
    codePlaceholder: string;
    shortLabel: string;
    shortLabelPlaceholder: string;
    nativeNameLabel: string;
    nativeNamePlaceholder: string;
    intlLocaleLabel: string;
    intlLocalePlaceholder: string;
    fallbackLabel: string;
    createLanguage: string;
    editTargetLabel: string;
    builtInBadge: string;
    customBadge: string;
    disabledBadge: string;
    enableLanguage: string;
    disableLanguage: string;
    deleteLanguage: string;
    confirmDeleteLanguage: string;
    noticeLanguageAdded: string;
    noticeLanguageUpdated: string;
    noticeLanguageDeleted: string;
    fallbackHint: string;
    aiTranslateMissing: string;
    aiTranslateRow: string;
    aiTranslating: string;
    aiPreviewTitle: string;
    aiPreviewSummary: string;
    aiPreviewFailed: string;
    aiPreviewSkipped: string;
    aiApplySelected: string;
    aiApplying: string;
    aiDiscard: string;
    aiNoMissing: string;
    aiNoProvider: string;
    aiError: string;
    aiAppliedNotice: string;
    aiCurrentLabel: string;
    aiSuggestedLabel: string;
  };
  layout: {
    title: string;
    subtitle: string;
    save: string;
    saving: string;
    resetDefault: string;
    versionLabel: string;
    unsavedBadge: string;
    sidebarSettingsTitle: string;
    positionLabel: string;
    positionLeft: string;
    positionRight: string;
    widthLabel: string;
    widthCompact: string;
    widthNormal: string;
    widthWide: string;
    densityLabel: string;
    densityCompact: string;
    densityComfortable: string;
    footerTitle: string;
    showBrandTitle: string;
    showThemeToggle: string;
    showLanguageToggle: string;
    showWorkspaceStatus: string;
    menuOrderTitle: string;
    menuOrderHint: string;
    lockedLabel: string;
    moveUp: string;
    moveDown: string;
    showItem: string;
    hideItem: string;
    previewTitle: string;
    noticeSaved: string;
    noticeReset: string;
    noticeConflict: string;
    noticeForbidden: string;
    noticeError: string;
    manageLanguagesLink: string;
    reload: string;
    shellModeLabel: string;
    modeSidebarLeft: string;
    modeSidebarRight: string;
    modeCompactRail: string;
    enableCommandPalette: string;
    commandPalettePlaceholder: string;
    commandPaletteTrigger: string;
    commandPaletteEmpty: string;
    groupCore: string;
    groupOperations: string;
    groupGovernance: string;
    groupSystem: string;
    groupCollapseHint: string;
    dragHint: string;
    rolePresetsTitle: string;
    rolePresetsHint: string;
    openMenuLabel: string;
    closeMenuLabel: string;
    themeTokensTitle: string;
    themeTokensHint: string;
    themePresetLabel: string;
    themeModeLight: string;
    themeModeDark: string;
    themeModeNote: string;
    themeOverridesBadge: string;
    themeResetTokens: string;
    themeResetToken: string;
    themeGroupAccent: string;
    themeGroupSurface: string;
    themeGroupInk: string;
    themeGroupLine: string;
    themeGroupStatus: string;
    studioTabStyles: string;
    studioTabTokens: string;
    studioTabLayout: string;
    styleGalleryTitle: string;
    styleGalleryHint: string;
    liveStageTitle: string;
    liveStageBadge: string;
    liveStagePrimaryBtn: string;
    liveStageSecondaryBtn: string;
    wcagMonitorLabel: string;
    wcagInkSurface: string;
    wcagMutedSurface: string;
    wcagAccentSurface: string;
  };
  database: {
    title: string;
    subtitle: string;
    refresh: string;
    forbidden: string;
    tabOverview: string;
    tabMaintenance: string;
    cardConnection: string;
    cardSize: string;
    cardTotals: string;
    cardParity: string;
    parityInSync: string;
    parityDrift: string;
    fkEnabled: string;
    fkDisabled: string;
    colTable: string;
    colGroup: string;
    colRows: string;
    colColumns: string;
    colRange: string;
    colRetention: string;
    inspectBtn: string;
    immutableTag: string;
    prunableTag: string;
    protectedTag: string;
    inspectorTitle: string;
    searchPlaceholder: string;
    emptyRows: string;
    prevPage: string;
    nextPage: string;
    maintenanceTitle: string;
    maintenanceHint: string;
    runIntegrity: string;
    runOptimize: string;
    runVacuum: string;
    pruneTitle: string;
    pruneHint: string;
    pruneTarget: string;
    pruneDays: string;
    prunePreview: string;
    pruneExecute: string;
    legacyDemoBanner: string;
    legacyDemoAction: string;
    exportTitle: string;
    exportHint: string;
    exportButton: string;
  };
  notifications: {
    title: string;
    buttonLabel: string;
    markAllRead: string;
    tabAll: string;
    tabApprovals: string;
    tabRuns: string;
    tabLessons: string;
    empty: string;
    pendingApproval: string;
    draftLesson: string;
    runFailed: string;
    runActive: string;
    runCompleted: string;
    runCancelled: string;
    unreadLabel: string;
  };
};

const en: Messages = {
  nav: {
    ariaLabel: "Workspace navigation",
    chat: "Chat",
    agents: "Agents",
    connections: "Connections",
    autopilot: "Autopilot",
    schedules: "Schedules",
    models: "Models",
    permissions: "Permissions",
    governance: "Governance",
    readiness: "Readiness",
    lessons: "Lessons",
    languages: "Languages",
    layout: "Layout",
    database: "Database",
    localWorkspace: "Local Workspace",
    languageLabel: "Language",
    themeLabel: "Theme",
    themeLight: "Light",
    themeDark: "Dark",
    themeSystem: "System",
  },
  common: {
    loading: "Loading…",
    save: "Save",
    saved: "Saved",
    delete: "Delete",
    edit: "Edit",
    cancel: "Cancel",
    close: "Close",
    refresh: "Refresh",
    confirm: "Confirm",
    search: "Search",
    approve: "Approve",
    reject: "Reject",
    yes: "Yes",
    no: "No",
    all: "All",
    enabled: "Enabled",
    status: "Status",
    actions: "Actions",
    role: "Role",
    name: "Name",
    optional: "optional",
  },
  chat: {
    threads: "Threads",
    newThread: "New thread",
    noThreads: "No threads yet.",
    deleteThread: "Delete thread",
    searchPlaceholder: "Search threads…",
    noSearchMatches: "No matching threads.",
    clearSearch: "Clear filter",
    renameThread: "Rename thread",
    confirmDelete: "Delete?",
    toggleHistory: "Toggle chat history",
    groupToday: "Today",
    groupYesterday: "Yesterday",
    groupLast7Days: "Previous 7 days",
    groupOlder: "Older",
    errDeleteThread: "Failed to delete thread.",
    errRenameThread: "Failed to rename thread.",
    justNow: "Just now",
    emptyHistoryHint: "Send your first message to start a thread.",
    selectAgent: "Select agent",
    emptyTitle: "Message your agents",
    emptySubtitle:
      "Multi-turn threads keep context across follow-ups and auto-load matching skills.",
    presets: [
      "Compare MCP and A2A in 2026",
      "Security audit for the latest GitLab MR",
      "Summarize latency incidents on Mattermost",
    ],
    sourcesHeading: "Sources",
    copyMd: "Copy MD",
    copied: "Copied",
    viewTrace: "View Trace",
    replyPlaceholder: "Reply in thread…",
    messagePlaceholder: "Message Nura…",
    sendMessage: "Send message",
    errCreateThread: "Failed to create thread.",
    errSendMessage: "Failed to send message.",
  },
  agents: {
    titleAgents: "Agents",
    titleSkills: "Skills",
    tabAgents: "Agents",
    tabSkills: "Skills",
    newAgent: "New Agent",
    newSkill: "New Skill",
    createAgent: "Create Agent",
    createSkill: "Create Skill",
    deleteAgent: "Delete agent",
    deleteSkill: "Delete skill",
    agentNamePlaceholder: "Agent name",
    tokenBudgetPlaceholder: "Token budget",
    agentDescPlaceholder: "Short description",
    mcpServersPlaceholder: "MCP servers (comma separated)",
    rolePromptPlaceholder: "Role prompt / instructions…",
    skillNamePlaceholder: "Skill name",
    skillTagsPlaceholder: "Trigger tags (comma separated)",
    skillDescPlaceholder: "1-line description (shown in router catalog)",
    skillBodyPlaceholder: "Full SKILL.md instructions (loaded on demand)…",
    colAgent: "Agent",
    colRole: "Role",
    colBudget: "Budget",
    colPrompt: "Prompt",
    colSkill: "Skill",
    colTags: "Tags",
    colVersion: "Version",
  },
  connections: {
    title: "Connections",
    probe: "Probe",
    tabAll: "All",
    colName: "Name",
    colType: "Type",
    colTransport: "Transport",
    empty: "No connections found.",
    online: "Online",
    offline: "Offline",
    untested: "Untested",
    lastChecked: "Last checked",
    missingEnv: (count: number) => `Missing ${count} env`,
    probeSummary: (active: number, tools: number) =>
      `Probe: ${active} active · ${tools} tools discovered`,
  },
  autopilot: {
    title: "Autopilot",
    subtitle: "Write one line. Autopilot handles the rest, and acts alone only where you allowed it.",
    placeholder: "mai 9h họp với Lan; mua sách 120k; nhắc tôi uống thuốc mỗi ngày 21h",
    send: "Hand over",
    hint: "One item per line, or separate with semicolons. Understands Vietnamese.",
    kindEvent: "Event",
    kindTask: "Task",
    kindExpense: "Expense",
    kindNote: "Note",
    kindResearch: "Research",
    kindRoutine: "Routine",
    kindChange: "Change",
    opCancel: "Cancel",
    opMove: "Move",
    opDone: "Mark done",
    wholeSeries: "whole series",
    changePreview: "I will find the matching item and check with you",
    pendingTitle: "Waiting for you",
    pendingEmpty: "Nothing to decide.",
    habitBadge: "Noticed from your habits",
    reasonAmbiguousHour: "Morning or afternoon?",
    reasonTimePassed: "That time has passed today, so I moved it to tomorrow",
    reasonInPast: "This time has already passed",
    reasonAmountOnly: "Is this an expense?",
    reasonMissingDay: "Which weekday?",
    reasonRephrased: "I inferred this from your words, please check",
    statusClosed: "closed",
    reasonMentionsExisting: "This mentions something you already have; approving adds a new item",
    reasonNotNew: "This looks like a cancellation, change, question or quote. I found no matching item; approving creates a new one",
    stuckTitle: "Stuck",
    stuckPostponed: "Times postponed",
    stuckWaiting: "Days waiting",
    slotLearned: "You usually finish things around this hour",
    scheduleAt: "Schedule for",
    drop: "Let it go",
    dropped: "Let go",
    restore: "Bring back",
    agendaTitle: "Coming up",
    agendaEmpty: "Your agenda is empty.",
    noDue: "No due date",
    overdue: "Overdue",
    markDone: "Mark done",
    focusConflict: "Two things too close together",
    focusOverdue: "Overdue, handle this first",
    focusNext: "Next",
    focusClear: "Nothing urgent.",
    spent: "Spent this month",
    spentBefore: "Same point last month",
    missionLater: "I will remind you with the links ready",
    missionNow: "Look now, no waiting:",
    planBadge: "Plan",
    planApprove: "Accept the whole plan",
    planReject: "Discard plan",
    kindMemory: "Memory",
    memoryTitle: "What I know about you",
    memoryHint: "Say “nhớ là tôi dị ứng hải sản”, or teach me: “dạy: tìm sân bóng thì kiểm tra giá giờ, đèn, hỏi khu vực”.",
    memoryForget: "Forget this",
    baseTitle: "Foundation",
    baseBackup: "Latest backup",
    baseNoBackup: "None yet",
    baseBackupNow: "Back up now",
    baseRules: "Sentences, calendar, spending, memory",
    baseSearch: "Searching the web",
    baseAi: "AI for hard sentences",
    baseTelegram: "Chat on Telegram",
    baseOn: "Ready",
    baseOff: "Off",
    phrasesTitle: "Your own phrases",
    phrasesHint: "When I do not understand, say it more plainly and approve; I will remember.",
    phraseMeans: "means",
    phraseForget: "Forget this phrase",
    phraseLearns: "Approve and I will remember this wording",
    slotItem: "[item]",
    slotTime: "[time]",
    teamTitle: "Specialists",
    teamHint: "Each watches one part. Together they speak at most twice a day.",
    teamReplan: "Plan keeper",
    teamReplanDoes: "Repairs a plan when you miss a step",
    teamPrep: "Preparer",
    teamPrepDoes: "Makes time before things that matter",
    teamEnergy: "Pacer",
    teamEnergyDoes: "Lightens a day that is too full",
    teamMoney: "Treasurer",
    teamMoneyDoes: "Remembers monthly payments",
    teamFamily: "Date keeper",
    teamFamilyDoes: "Remembers birthdays and anniversaries every year",
    teamHealth: "Night watch",
    teamHealthDoes: "Notices when you work late several nights",
    teamLearning: "Tutor",
    teamLearningDoes: "Brings back what you studied before you forget it",
    teamPeople: "Connector",
    teamPeopleDoes: "Notices people you have not contacted lately",
    teamIdeas: "Idea keeper",
    teamIdeasDoes: "Rescues good ideas lost in your notes",
    teamQuiet: "Keeping quiet",
    teamAccepted: "accepted",
    trustTitle: "Autonomy",
    trustHint: "Approve 5 in a row to unlock. One undo takes it away.",
    levelAsk: "Asks first",
    levelAuto: "Acts alone",
    levelAlwaysAsk: "Always asks",
    grant: "Let it act alone",
    revoke: "Revoke",
    routinesTitle: "Running routines",
    routinesEmpty: "No routines yet.",
    notesTitle: "Recent notes",
    activityTitle: "Activity",
    activityEmpty: "No activity yet.",
    undo: "Undo",
    byAuto: "acted alone",
    byHuman: "you approved",
    statusRejected: "rejected",
    statusUndone: "undone",
    openRun: "Open report",
    forbidden: "Autopilot holds personal data, so it needs the infra or admin role. When running on your own machine, set NURA_DEFAULT_ROLE=admin in .env.local and restart.",
    failed: "That did not work. Please try again.",
  },
  schedules: {
    title: "Schedules",
    runTick: "Run Tick",
    newSchedule: "New Schedule",
    editSchedule: "Edit Schedule",
    createScheduleTitle: "Create New Schedule",
    drawerSubtitle: "Configure cron expression, timezone, execution role, and bound agent.",
    fieldName: "Schedule name",
    fieldPrompt: "Prompt / task",
    fieldCron: "Cron expression",
    fieldTimezone: "Timezone",
    fieldRole: "Execution role",
    fieldAgent: "Bound agent",
    fieldAgentDefault: "Default (system)",
    fieldMaxSubAgents: "Max sub-agents",
    fieldEnabled: "Enable schedule",
    cronPresetsLabel: "Quick presets",
    lastRun: "Last run",
    savedNotice: "Schedule saved.",
    saveError: "Failed to save schedule.",
    runError: "Failed to trigger schedule.",
    namePlaceholder: "Schedule name",
    promptPlaceholder: "Prompt / task to run…",
    colCron: "Cron",
    colNextRun: "Next Run",
    empty: "No schedules yet.",
    runNow: "Run now",
    triggeredNotice: (name: string, runId: string) =>
      `Triggered "${name}" → run ${runId}`,
    tickNotice: (dueCount: number) => `Tick checked · ${dueCount} due`,
  },
  models: {
    title: "Models",
    runsLogged: "Runs logged",
    tokens: "Tokens",
    estCost: "Est. Cost",
    colAgent: "Agent",
    colDefaultTier: "Default Tier",
    colPrimary: "Primary Model",
    colFallback: "Fallback",
    colRetries: "Retries",
    tierFast: "Fast",
    tierStandard: "Standard",
    tierDeep: "Deep",
    missingKey: "Missing key",
    configuredOk: "Ready",
    priceUnknown: "Unknown cost",
    priceLocal: "Local $0",
    dryRunTitle: "Routing Simulation (Dry-Run)",
    dryRunNoCandidates: "No executable model available (missing API keys).",
    dryRunSkipped: "Skipped",
    saveForbidden: "Only admin can save model routing.",
    saveError: "Failed to save model routing.",
    probeAll: "Probe Providers",
    probing: "Probing…",
    probeForbidden: "Only admin can trigger live provider probes.",
    probeError: "Failed to probe providers.",
    unsavedBadge: "Unsaved draft",
    telemetryTitle: "Recent Runtime Telemetry",
    telemetryEmpty: "No live model executions recorded in this process yet.",
    setupApi: "Setup API",
    fetchModels: "Fetch models",
    saveAndFetch: "Save & fetch models",
    clearKey: "Clear key",
    customModelOption: "+ Custom model ID…",
    addFallbackPlaceholder: "+ Add fallback model…",
    liveGroupSuffix: "live",
    suggestedGroupSuffix: "suggested",
    configSaved: "Saved to .env.local and probed provider.",
    configForbidden: "Only admin can configure provider API keys.",
    configError: "Failed to save provider configuration.",
    tabProviders: "Providers & Keys",
    tabRouting: "Routing (3-tier)",
    tabThresholds: "Thresholds & Quality",
    tabPricing: "Pricing",
    tabTelemetry: "Telemetry",
    presetGoogleOnly: "Preset: Google Only",
    presetFlashLiteAll: "Preset: Flash Lite All",
    preFlightTitle: "Pre-Flight Check",
    preFlightSlots: "slots",
    preFlightErrors: "error(s)",
    preFlightWarnings: "warning(s)",
    noKeyTag: "no key",
  },
  permissions: {
    title: "Permissions",
    colRole: "Role",
    colAllowedMcp: "Allowed MCP Servers",
    colManageMcp: "Manage MCP",
    colApproveLessons: "Approve Lessons",
    colManageModels: "Manage Models",
    webOnly: "Web only",
  },
  governance: {
    title: "Governance",
    tabApprovals: "Approvals",
    tabAudit: "Audit Log",
    colAction: "Action",
    colTarget: "Target",
    colDecision: "Decision",
    colTime: "Time",
    colActor: "Actor",
    emptyApprovals: "No pending approval requests.",
    emptyAudit: "No audit events yet.",
    statusPending: "pending",
    statusApproved: "approved",
    statusRejected: "rejected",
  },
  lessons: {
    title: "Lessons",
    subtitle: "Controlled self-learning governance — only approved lessons in the top 5 within 90 days are injected into prompts.",
    addLesson: "Add Lesson",
    saveDraft: "Save Draft",
    tabAll: "All",
    tabDraft: "Draft",
    tabApproved: "Approved",
    tabRejected: "Rejected",
    domainPlaceholder: "domain",
    titlePlaceholder: "Short title",
    failurePatternPlaceholder: "Failure pattern (optional)",
    lessonRulePlaceholder: "Rule to follow on future runs",
    colLesson: "Lesson",
    colDomain: "Domain",
    colDomainKind: "Domain & Kind",
    colDates: "Created / Updated",
    colPromptEffect: "Prompt Effect",
    empty: "No lessons found.",
    manualNote: "Manual note",
    statusDraft: "draft",
    statusApproved: "approved",
    statusRejected: "rejected",
    statActiveTitle: "Active in prompt",
    statActiveHint: "within {days}-day TTL",
    statDraftTitle: "Pending review (Draft)",
    statDraftDesc: "Requires infra/admin approval to activate.",
    statInactiveTitle: "Outside top {max} / Expired",
    statInactiveHint: "not injected into prompts",
    statInactiveDesc: "Refresh or clean up stale rules.",
    dupPairsLabel: "{count} duplicate(s)",
    noDupLabel: "no duplicates",
    dupBannerTitle: "Detected {count} duplicate draft lesson(s):",
    dupMergeBtn: "Merge duplicates",
    dupMergingBtn: "Merging...",
    dupMergedToast: "Merged {count} duplicate lesson(s).",
    dupLiveWarn: "A matching lesson already exists — creating a duplicate copy will be blocked.",
    dupSkippedToast: "Duplicate lesson already exists — kept the existing entry.",
    searchPlaceholder: "Search title, rule, failure pattern...",
    allDomains: "All domains",
    allKinds: "All kinds",
    createdLabel: "Created",
    updatedLabel: "Last updated",
    expiresLabel: "Expires ({days} days)",
    ttlRemaining: "{left}/{total} days left",
    sourceRunLabel: "Source run",
    effectDuplicate: "Duplicate",
    effectExpired: "Expired ({days}d)",
    effectActive: "Active #{rank}/{max}",
    effectOutsideTop: "Outside top {max}",
    detailTitle: "Lesson details",
    failurePatternLabel: "Failure pattern",
    lessonRuleLabel: "Lesson rule",
    domainLabel: "Domain",
    kindLabel: "Kind",
    titleLabel: "Title",
    editBtn: "Edit",
    saveChanges: "Save changes",
    closeBtn: "Close",
    cancelBtn: "Cancel",
    confirmDeleteTitle: "Delete this lesson?",
    confirmDeleteBody: "You are about to delete “{title}”. This cannot be undone.",
    confirmDeleteBtn: "Delete permanently",
    loadingText: "Loading lessons...",
    createdToast: "Draft lesson saved.",
    updatedToast: "Lesson updated.",
    approvedToast: "Lesson approved.",
    rejectedToast: "Lesson marked rejected.",
    deletedToast: "Lesson deleted.",
    createModalTitle: "Add new lesson (enters as Draft)",
  },
  languages: {
    title: "Language Management",
    subtitle: "Edit, audit coverage, and import/export system UI strings.",
    totalKeys: "Total keys",
    customized: "Customized",
    missing: "Missing",
    versionLabel: "Version",
    searchPlaceholder: "Search by key, Vietnamese, or English…",
    allNamespaces: "All namespaces",
    filterAll: "All",
    filterCustomized: "Modified",
    filterMissing: "Missing / warn",
    filterDefault: "Default",
    colKey: "Key / Namespace",
    colVi: "Vietnamese (VI)",
    colEn: "English (EN)",
    kindString: "string",
    kindArray: "list",
    kindTemplate: "template",
    badgeModified: "Modified",
    badgeMissing: "Missing",
    saveRow: "Save",
    resetRow: "Reset",
    exportJson: "Export JSON",
    importJson: "Import JSON",
    resetAll: "Reset all",
    resetLocale: "Reset locale",
    importTitle: "Import JSON translations",
    importHint: "Paste a JSON object like { \"nav.chat\": \"...\" }. Only valid system keys are applied.",
    importReplaceLabel: "Replace all existing overrides for this locale",
    applyImport: "Apply",
    cancel: "Cancel",
    arrayHint: "One item per line.",
    placeholderHint: "Keep placeholders:",
    missingPlaceholderWarn: "Missing placeholder",
    emptyResults: "No keys match the current filter.",
    noticeSaved: "Translation saved and applied live.",
    noticeReset: "Reverted to built-in default.",
    noticeImported: "Translations imported successfully.",
    noticeConflict: "Overrides were updated elsewhere. Please reload and retry.",
    noticeForbidden: "Only infra or admin roles can edit system translations.",
    noticeError: "Failed to update translations. Please try again.",
    confirmResetAll: "Delete all custom translation overrides and restore built-in defaults?",
    activePreviewLabel: "Active locale:",
    reload: "Reload",
    pageSizeLabel: "Per page:",
    showingRange: "Showing",
    prevPage: "Prev",
    nextPage: "Next",
    firstPage: "First page",
    lastPage: "Last page",
    pageOf: "Page",
    addLanguage: "Add language",
    addLanguageTitle: "Configure a new language",
    codeLabel: "Locale code",
    codePlaceholder: "e.g. ja, ko, zh-cn, fr",
    shortLabel: "Short label",
    shortLabelPlaceholder: "e.g. JA",
    nativeNameLabel: "Native name",
    nativeNamePlaceholder: "e.g. 日本語",
    intlLocaleLabel: "Intl locale",
    intlLocalePlaceholder: "e.g. ja-JP",
    fallbackLabel: "Fallback locale",
    createLanguage: "Create language",
    editTargetLabel: "Target locale:",
    builtInBadge: "Built-in",
    customBadge: "Custom",
    disabledBadge: "Disabled",
    enableLanguage: "Enable language",
    disableLanguage: "Disable language",
    deleteLanguage: "Delete language",
    confirmDeleteLanguage: "Delete this custom language and all of its translations?",
    noticeLanguageAdded: "Language added. You can translate inline or import JSON below.",
    noticeLanguageUpdated: "Language status updated.",
    noticeLanguageDeleted: "Custom language deleted.",
    fallbackHint: "Not translated — fallback",
    aiTranslateMissing: "AI translate missing",
    aiTranslateRow: "Suggest translation with AI",
    aiTranslating: "Translating…",
    aiPreviewTitle: "Review AI translation suggestions",
    aiPreviewSummary: "Suggested",
    aiPreviewFailed: "Failed / manual",
    aiPreviewSkipped: "Skipped (customized)",
    aiApplySelected: "Apply selected",
    aiApplying: "Applying…",
    aiDiscard: "Discard",
    aiNoMissing: "No missing keys found for this target locale.",
    aiNoProvider: "No AI provider configured. Please add an API key in Models.",
    aiError: "Failed to generate AI translations. Please try again.",
    aiAppliedNotice: "Applied selected AI translations.",
    aiCurrentLabel: "Current",
    aiSuggestedLabel: "AI suggestion",
  },
  layout: {
    title: "Layout & Navigation",
    subtitle: "Reorder, show/hide sidebar menu items, and customize the workspace shell.",
    save: "Save layout",
    saving: "Saving…",
    resetDefault: "Reset defaults",
    versionLabel: "Version",
    unsavedBadge: "Unsaved",
    sidebarSettingsTitle: "Sidebar Layout",
    positionLabel: "Sidebar position",
    positionLeft: "Left",
    positionRight: "Right",
    widthLabel: "Sidebar width",
    widthCompact: "Compact (icons)",
    widthNormal: "Normal",
    widthWide: "Wide",
    densityLabel: "Menu density",
    densityCompact: "Compact",
    densityComfortable: "Comfortable",
    footerTitle: "Visible Elements",
    showBrandTitle: "Show brand title (Nura)",
    showThemeToggle: "Show theme toggle (Light / Dark / System)",
    showLanguageToggle: "Show language toggle (VI / EN)",
    showWorkspaceStatus: "Show local workspace status",
    menuOrderTitle: "Menu Order & Visibility",
    menuOrderHint: "Use arrows to reorder and eye buttons to toggle items. Layout stays visible so admins cannot lock themselves out.",
    lockedLabel: "Locked",
    moveUp: "Move up",
    moveDown: "Move down",
    showItem: "Show item",
    hideItem: "Hide item",
    previewTitle: "Live Preview",
    noticeSaved: "Layout saved and applied live.",
    noticeReset: "Layout restored to defaults.",
    noticeConflict: "Layout was updated elsewhere. Please reload and retry.",
    noticeForbidden: "Only infra or admin roles can update system layout.",
    noticeError: "Failed to save layout configuration. Please try again.",
    manageLanguagesLink: "Edit menu labels in Languages",
    reload: "Reload",
    shellModeLabel: "Shell mode",
    modeSidebarLeft: "Left sidebar",
    modeSidebarRight: "Right sidebar",
    modeCompactRail: "Compact rail",
    enableCommandPalette: "Enable Command Palette (Ctrl+K)",
    commandPalettePlaceholder: "Jump to a page…",
    commandPaletteTrigger: "Quick jump",
    commandPaletteEmpty: "No matching pages.",
    groupCore: "Core",
    groupOperations: "Operations",
    groupGovernance: "Governance",
    groupSystem: "System",
    groupCollapseHint: "Click to collapse / expand group",
    dragHint: "Drag items to reorder or move between groups, or use arrow buttons.",
    rolePresetsTitle: "Default Visibility by Role",
    rolePresetsHint: "Choose a role to toggle which menu items appear by default for that role.",
    openMenuLabel: "Open navigation menu",
    closeMenuLabel: "Close navigation menu",
    themeTokensTitle: "Theme Tokens",
    themeTokensHint: "Choose a color preset or customize individual CSS tokens for Light and Dark modes. Changes preview live and persist when saved.",
    themePresetLabel: "Color presets",
    themeModeLight: "Light",
    themeModeDark: "Dark",
    themeModeNote: "Values are strictly validated as #RRGGBB hex colors",
    themeOverridesBadge: "overrides",
    themeResetTokens: "Reset tokens",
    themeResetToken: "Reset to default",
    themeGroupAccent: "Accent",
    themeGroupSurface: "Surface",
    themeGroupInk: "Ink",
    themeGroupLine: "Line",
    themeGroupStatus: "Status",
    studioTabStyles: "Styles",
    studioTabTokens: "Theme Tokens",
    studioTabLayout: "Layout & Menu",
    styleGalleryTitle: "Style Gallery",
    styleGalleryHint: "Each style coordinates palette, radius, border weight, elevation, typography, and surface texture.",
    liveStageTitle: "Live Preview Stage",
    liveStageBadge: "Active style",
    liveStagePrimaryBtn: "Primary action",
    liveStageSecondaryBtn: "Secondary",
    wcagMonitorLabel: "WCAG contrast check",
    wcagInkSurface: "Primary ink / Surface",
    wcagMutedSurface: "Muted ink / Surface",
    wcagAccentSurface: "Accent / Surface",
  },
  database: {
    title: "Database Management",
    subtitle: "Inspect LibSQL/SQLite health, verify schema parity, browse secret-redacted tables, and run retention maintenance.",
    refresh: "Refresh",
    forbidden: "Current role does not have permission to inspect or manage the database (requires infra or admin).",
    tabOverview: "Tables & Inspector",
    tabMaintenance: "Maintenance & Retention",
    cardConnection: "Connection",
    cardSize: "Estimated Size",
    cardTotals: "Total Records",
    cardParity: "Schema Parity",
    parityInSync: "In Sync (100%)",
    parityDrift: "Drift Detected",
    fkEnabled: "FK On",
    fkDisabled: "FK Off",
    colTable: "Table",
    colGroup: "Group",
    colRows: "Rows",
    colColumns: "Cols",
    colRange: "Time Range",
    colRetention: "Policy",
    inspectBtn: "Inspect",
    immutableTag: "Immutable",
    prunableTag: "Prunable",
    protectedTag: "Protected",
    inspectorTitle: "Table Inspector",
    searchPlaceholder: "Search by ID, content, or status…",
    emptyRows: "No rows found or matching the filter.",
    prevPage: "Prev",
    nextPage: "Next",
    maintenanceTitle: "SQLite Maintenance",
    maintenanceHint: "Run integrity verification or query planner optimization. VACUUM requires admin.",
    runIntegrity: "Integrity Check",
    runOptimize: "PRAGMA Optimize",
    runVacuum: "Compact (VACUUM)",
    pruneTitle: "Retention Pruning",
    pruneHint: "Always run Preview (Dry Run) before deleting records. audit_logs is hard-locked as immutable.",
    pruneTarget: "Target table",
    pruneDays: "Older than (days)",
    prunePreview: "Preview (Dry Run)",
    pruneExecute: "Execute Prune",
    legacyDemoBanner: "Legacy simulated-mode research_runs records were detected from before demo fallback removal.",
    legacyDemoAction: "Clean Legacy Demo Rows",
    exportTitle: "Redacted JSON Snapshot",
    exportHint: "Download all 15 tables as a secret-redacted JSON snapshot (admin only).",
    exportButton: "Download Snapshot JSON",
  },
  notifications: {
    title: "Notifications",
    buttonLabel: "Open notifications",
    markAllRead: "Mark all read",
    tabAll: "All",
    tabApprovals: "Approvals",
    tabRuns: "Runs",
    tabLessons: "Lessons",
    empty: "No notifications.",
    pendingApproval: "Pending approval",
    draftLesson: "Draft lesson awaiting review",
    runFailed: "Run failed",
    runActive: "Running",
    runCompleted: "Completed",
    runCancelled: "Cancelled",
    unreadLabel: "unread",
  },
};

export const MESSAGES: Record<Locale, Messages> = {
  vi: vi satisfies Messages,
  en,
};

export function getMessages(locale: Locale): Messages {
  return MESSAGES[locale] ?? MESSAGES[DEFAULT_LOCALE];
}
