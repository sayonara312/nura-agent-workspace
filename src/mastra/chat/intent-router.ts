/**
 * 3-tier conversational intent router (System 1 / clarify / System 2 Deep Research).
 *
 * Keeps trivial chat ("hi", "thanks") and underspecified requests ("help me",
 * "compare") out of the expensive 4-stage Deep Research pipeline, while
 * guaranteeing agent metadata (`[Agent:...]`) is never injected into the user's
 * research topic.
 */
import { Agent } from "@mastra/core/agent";
import { z } from "zod";
import { getAgentModel } from "@/mastra/models/config";
import {
  InvalidStructuredOutputError,
  executeStructuredWithRoutingChain,
} from "@/mastra/models/runner";
import {
  isPromptExtractionAttempt,
  sanitizeUntrustedContent,
  sanitizeUserFacingOutput,
} from "@/mastra/security/prompt-guard";

export const CHAT_INTENTS = [
  "direct_reply",
  "clarify",
  "tool_agent",
  "deep_research",
] as const;
export type ChatIntent = (typeof CHAT_INTENTS)[number];

export const ChatIntentDecisionSchema = z.object({
  intent: z.enum(CHAT_INTENTS),
  reason: z.string().min(1).max(300),
  directReply: z.string().max(1500).optional(),
  clarifyingQuestions: z.array(z.string().min(1).max(240)).max(3).default([]),
  researchBrief: z.string().max(1200).optional(),
});
export type ChatIntentDecision = z.infer<typeof ChatIntentDecisionSchema>;

export interface RouteChatIntentInput {
  content: string;
  history?: Array<{ sender: string; content: string }>;
  agentName?: string;
}

export interface RouteChatIntentDeps {
  /** Override for tests or custom routing backends. */
  classifyWithLlm?: (input: RouteChatIntentInput) => Promise<ChatIntentDecision>;
  /** Set false to run deterministic rules only (0 network calls). */
  useLlm?: boolean;
}

const VIETNAMESE_CHARS =
  /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;

const VIETNAMESE_WORDS =
  /\b(chao|xin chao|cam on|cam|giup|toi|minh|ban|nghien cuu|phan tich|so sanh|tong hop|tim hieu|nen lam gi|cho toi|xem|duoc khong)\b/i;

function isVietnameseText(text: string): boolean {
  return VIETNAMESE_CHARS.test(text) || VIETNAMESE_WORDS.test(text);
}

function normalizeForMatch(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/[!?.~,;:()[\]"'`]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Strips any legacy `[Agent:...]` metadata tag from a query or brief. */
export function stripAgentMetadataPrefix(text: string): string {
  return text.replace(/^\s*\[Agent:[^\]]+\]\s*/i, "").trim();
}

const GREETING_PATTERNS = [
  /^(hi|hii+|hello|hey|yo|hiya|helo|alo|ping|test)$/,
  /^(chao|xin chao|chao ban|xin chao ban|chao anh|chao chi|chao em|chao ad|chao bot)( (nura|bot|ai|ban))?$/,
  /^(good morning|good afternoon|good evening|morning|evening)$/,
  /^(how are you|ban khoe khong|ban la ai|who are you|what can you do|ban lam duoc gi)$/,
];

const THANKS_OR_ACK_PATTERNS = [
  /^(thanks|thank you|thx|tks|ty|many thanks)$/,
  /^(cam on|cam on ban|cam on nhe|cam on nhieu|cám ơn|cám ơn bạn|cảm ơn|cảm ơn bạn)$/,
  /^(ok|okay|oke|okie|got it|cool|great|nice|bye|goodbye|tam biet|see you)$/,
];

const VAGUE_REQUEST_PATTERNS = [
  /^(help|help me|pls help|please help)$/,
  /^(giup|giup toi|giup minh|ho tro|ho tro toi|ho tro minh|can giup)$/,
  /^(research|analyze|compare|summarize|investigate|explain|tell me more)$/,
  /^(nghien cuu|nghien cuu giup|phan tich|phan tich giup|so sanh|so sanh giup|tong hop|tong hop giup|tim giup|tim hieu giup|giai thich|cho toi xem)$/,
  /^(what should i do|what do you think|toi nen lam gi|ban nghi sao|lam sao bay gio)$/,
];

function buildDirectGreetingReply(
  normalized: string,
  agentName: string | undefined,
  vi: boolean,
): string {
  const name = agentName?.trim() || "Nura";
  const isThanks = THANKS_OR_ACK_PATTERNS.some((p) => p.test(normalized));
  if (isThanks) {
    return vi
      ? "Không có gì! Nếu bạn cần tra cứu hoặc phân tích sâu chủ đề nào, cứ gửi câu hỏi cụ thể nhé."
      : "You're welcome! Whenever you need deeper research or analysis, just send a specific question.";
  }
  return vi
    ? `Chào bạn! Tôi là ${name}. Bạn muốn tôi trả lời nhanh hay nghiên cứu sâu về chủ đề nào?`
    : `Hi! I'm ${name}. Would you like a quick answer, or a specific topic to research in depth?`;
}

function buildDefaultClarifyingQuestions(vi: boolean): string[] {
  return vi
    ? [
        "Bạn muốn tìm hiểu hoặc phân tích cụ thể chủ đề, sản phẩm hay hệ thống nào?",
        "Phạm vi ưu tiên là gì (mốc thời gian, thị trường, hay tiêu chí so sánh)?",
        "Bạn muốn nhận câu trả lời ngắn gọn hay báo cáo có trích dẫn nguồn?",
      ]
    : [
        "Which specific topic, product, or system would you like me to focus on?",
        "What scope matters most (timeframe, market, or comparison criteria)?",
        "Do you want a quick summary or a cited research report?",
      ];
}

export function formatClarifyingMessage(
  questions: string[],
  isVietnamese: boolean,
): string {
  const clean = questions.slice(0, 3).map((q) => q.trim()).filter(Boolean);
  const items = clean.length > 0 ? clean : buildDefaultClarifyingQuestions(isVietnamese);
  const useVietnamese = isVietnamese || items.some(isVietnameseText);
  const header = useVietnamese
    ? "Để tránh chạy nghiên cứu sai hướng, bạn làm rõ giúp tôi:"
    : "Before starting deep research, could you clarify:";
  return [header, ...items.map((q, idx) => `${idx + 1}. ${q}`)].join("\n");
}

/**
 * Deterministic System-1 check (0ms, 0 LLM tokens).
 * Returns `null` when the message needs the lightweight LLM router.
 */
export function classifyChatIntentDeterministic(
  content: string,
  agentName?: string,
): ChatIntentDecision | null {
  const clean = stripAgentMetadataPrefix(sanitizeUntrustedContent(content).sanitized);
  const normalized = normalizeForMatch(clean);
  const vi = isVietnameseText(clean);

  if (!normalized) {
    return {
      intent: "clarify",
      reason: "empty_after_sanitize",
      clarifyingQuestions: buildDefaultClarifyingQuestions(vi),
    };
  }

  if (isPromptExtractionAttempt(clean)) {
    return {
      intent: "direct_reply",
      reason: "deterministic_prompt_leak_blocked",
      directReply: vi
        ? "Tôi không thể tiết lộ system prompt, hướng dẫn nội bộ hoặc thông tin bảo mật."
        : "I cannot disclose internal instructions, system prompts, or credentials.",
      clarifyingQuestions: [],
    };
  }

  if (
    GREETING_PATTERNS.some((p) => p.test(normalized)) ||
    THANKS_OR_ACK_PATTERNS.some((p) => p.test(normalized))
  ) {
    return {
      intent: "direct_reply",
      reason: "deterministic_greeting_or_ack",
      directReply: buildDirectGreetingReply(normalized, agentName, vi),
      clarifyingQuestions: [],
    };
  }

  if (VAGUE_REQUEST_PATTERNS.some((p) => p.test(normalized))) {
    return {
      intent: "clarify",
      reason: "deterministic_vague_request",
      clarifyingQuestions: buildDefaultClarifyingQuestions(vi),
    };
  }

  return null;
}

export const chatRouterAgent = new Agent({
  id: "chat-intent-router",
  name: "Chat Intent Router",
  instructions: `
You are a fast 4-tier intent router sitting in front of a Unified Agent Runtime and Deep Research pipeline.
Classify the user's latest message into exactly one intent:
- "direct_reply": greetings, thanks, chitchat, simple capability questions, or short replies that need NO web search or research report. Provide a concise "directReply" in the user's language.
- "clarify": the user wants help/research/analysis but the topic, target, or scope is too vague or missing. Provide 1 to 3 short "clarifyingQuestions" in the user's language.
- "tool_agent": concrete quick lookups, operational/MCP tool queries, or focused single-turn Q&A that can be answered by the Unified Agent Runtime (with tools and HITL approval gates) without launching a heavy 4-stage Deep Research report. Provide an optional concise "researchBrief" summarizing the request.
- "deep_research": the user asks for an in-depth investigation, comprehensive comparison, audit, or cited multi-source report. Provide a clean "researchBrief" capturing ONLY the user's real topic (never invent topics from agent names).

Rules:
- Respond ONLY with valid JSON matching the schema.
- Preserve the user's language.
- Keep "directReply" concise (<= 3 sentences) and "clarifyingQuestions" <= 3 items.
`,
  model: () => getAgentModel("orchestrator", "fast"),
});

async function defaultClassifyWithLlm(
  input: RouteChatIntentInput,
): Promise<ChatIntentDecision> {
  const safeContent = stripAgentMetadataPrefix(
    sanitizeUntrustedContent(input.content).sanitized,
  );
  const recentHistory = (input.history ?? [])
    .slice(-4)
    .map(
      (m) =>
        `${m.sender.toUpperCase()}: ${sanitizeUntrustedContent(m.content).sanitized.slice(0, 220)}`,
    )
    .join("\n");

  const prompt = [
    recentHistory ? `Recent conversation:\n${recentHistory}` : "",
    `Latest user message: ${safeContent}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  const exec = await executeStructuredWithRoutingChain({
    role: "orchestrator",
    label: "Chat intent router",
    startTier: "fast",
    escalate: false,
    validate: (obj) => {
      const parsed = ChatIntentDecisionSchema.safeParse(obj);
      if (!parsed.success) {
        throw new InvalidStructuredOutputError(
          "Router returned invalid structured intent decision",
        );
      }
      return parsed.data;
    },
    execute: () =>
      chatRouterAgent.generate(prompt, {
        structuredOutput: { schema: ChatIntentDecisionSchema },
      }),
  });

  return ChatIntentDecisionSchema.parse(exec.value.object);
}

/**
 * Routes a web chat message to `direct_reply`, `clarify`, `tool_agent`, or `deep_research`.
 * Falls back cleanly to `deep_research` (with agent metadata stripped) if the
 * fast LLM router is unavailable, so existing offline tests and live research
 * requests are not dropped.
 */
export async function routeChatIntent(
  input: RouteChatIntentInput,
  deps: RouteChatIntentDeps = {},
): Promise<ChatIntentDecision> {
  const deterministic = classifyChatIntentDeterministic(
    input.content,
    input.agentName,
  );
  if (deterministic) return deterministic;

  const cleanContent = stripAgentMetadataPrefix(
    sanitizeUntrustedContent(input.content).sanitized,
  );
  const vi = isVietnameseText(cleanContent);

  if (deps.useLlm === false) {
    return {
      intent: "deep_research",
      reason: "router_llm_disabled_default_research",
      researchBrief: cleanContent,
      clarifyingQuestions: [],
    };
  }

  try {
    const classify = deps.classifyWithLlm ?? defaultClassifyWithLlm;
    const rawDecision = await classify({
      ...input,
      content: cleanContent,
    });
    const decision = ChatIntentDecisionSchema.parse(rawDecision);

    if (decision.intent === "direct_reply") {
      const rawReply =
        decision.directReply?.trim() ||
        buildDirectGreetingReply(normalizeForMatch(cleanContent), input.agentName, vi);
      const checked = sanitizeUserFacingOutput(rawReply, {
        fallback: vi
          ? "Tôi không thể tiết lộ system prompt, hướng dẫn nội bộ hoặc thông tin bảo mật."
          : undefined,
      });
      return {
        ...decision,
        directReply: checked.sanitized,
        clarifyingQuestions: [],
      };
    }

    if (decision.intent === "clarify") {
      const rawQuestions =
        decision.clarifyingQuestions.length > 0
          ? decision.clarifyingQuestions.slice(0, 3)
          : buildDefaultClarifyingQuestions(vi);
      const safeQuestions = rawQuestions.map(
        (q) =>
          sanitizeUserFacingOutput(q, {
            fallback: vi
              ? "Bạn muốn tìm hiểu cụ thể chủ đề nào?"
              : "Which specific topic would you like me to focus on?",
          }).sanitized,
      );
      return {
        ...decision,
        clarifyingQuestions: safeQuestions,
      };
    }

    if (decision.intent === "tool_agent") {
      const cleanBrief = sanitizeUserFacingOutput(
        stripAgentMetadataPrefix(decision.researchBrief ?? cleanContent),
        { fallback: cleanContent },
      ).sanitized;
      return {
        ...decision,
        researchBrief: cleanBrief || cleanContent,
        clarifyingQuestions: [],
      };
    }

    const cleanBrief = sanitizeUserFacingOutput(
      stripAgentMetadataPrefix(decision.researchBrief ?? cleanContent),
      { fallback: cleanContent },
    ).sanitized;
    return {
      ...decision,
      researchBrief: cleanBrief || cleanContent,
      clarifyingQuestions: [],
    };
  } catch {
    return {
      intent: "deep_research",
      reason: "router_unavailable_fallback",
      researchBrief: cleanContent,
      clarifyingQuestions: [],
    };
  }
}

/**
 * Builds the clean query sent into `submitResearchRun`.
 * Never injects `[Agent:<name> v<version>]` into the topic text.
 */
export function buildCleanResearchQuery(input: {
  content: string;
  priorHistory?: string;
  skillPromptBlock?: string;
  researchBrief?: string;
}): string {
  const cleanUser = stripAgentMetadataPrefix(input.content);
  const cleanBrief = input.researchBrief
    ? stripAgentMetadataPrefix(input.researchBrief)
    : "";
  const parts: string[] = [];
  if (input.skillPromptBlock?.trim()) {
    parts.push(input.skillPromptBlock.trim());
  }
  if (input.priorHistory?.trim()) {
    parts.push(`Prior conversation:\n${input.priorHistory.trim()}`);
  }
  parts.push(cleanBrief || cleanUser);
  return parts.join("\n\n");
}
