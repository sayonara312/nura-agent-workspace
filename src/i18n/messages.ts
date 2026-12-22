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
    schedules: "Lịch chạy",
    models: "Mô hình",
    permissions: "Phân quyền",
    governance: "Kiểm duyệt",
    readiness: "Giám sát",
    lessons: "Bài học",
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
    missingEnv: (count: number) => `Thiếu ${count} biến env`,
    probeSummary: (active: number, tools: number) =>
      `Kiểm tra: ${active} đang hoạt động · ${tools} tool đã phát hiện`,
  },
  schedules: {
    title: "Lịch chạy",
    runTick: "Chạy kiểm tra",
    newSchedule: "Tạo lịch mới",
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
    empty: "Không tìm thấy bài học nào.",
    manualNote: "Ghi chú thủ công",
    statusDraft: "bản nháp",
    statusApproved: "đã duyệt",
    statusRejected: "từ chối",
  },
};

export type Messages = {
  nav: {
    ariaLabel: string;
    chat: string;
    agents: string;
    connections: string;
    schedules: string;
    models: string;
    permissions: string;
    governance: string;
    readiness: string;
    lessons: string;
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
    missingEnv: (count: number) => string;
    probeSummary: (active: number, tools: number) => string;
  };
  schedules: {
    title: string;
    runTick: string;
    newSchedule: string;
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
    empty: string;
    manualNote: string;
    statusDraft: string;
    statusApproved: string;
    statusRejected: string;
  };
};

const en: Messages = {
  nav: {
    ariaLabel: "Workspace navigation",
    chat: "Chat",
    agents: "Agents",
    connections: "Connections",
    schedules: "Schedules",
    models: "Models",
    permissions: "Permissions",
    governance: "Governance",
    readiness: "Readiness",
    lessons: "Lessons",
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
    missingEnv: (count: number) => `Missing ${count} env`,
    probeSummary: (active: number, tools: number) =>
      `Probe: ${active} active · ${tools} tools discovered`,
  },
  schedules: {
    title: "Schedules",
    runTick: "Run Tick",
    newSchedule: "New Schedule",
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
    empty: "No lessons found.",
    manualNote: "Manual note",
    statusDraft: "draft",
    statusApproved: "approved",
    statusRejected: "rejected",
  },
};

export const MESSAGES: Record<Locale, Messages> = {
  vi: vi satisfies Messages,
  en,
};

export function getMessages(locale: Locale): Messages {
  return MESSAGES[locale] ?? MESSAGES[DEFAULT_LOCALE];
}
