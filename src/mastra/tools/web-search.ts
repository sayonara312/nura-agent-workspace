import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { sanitizeUntrustedContent } from "../security/prompt-guard";

const MAX_TITLE_CHARS = 300;
const MAX_SNIPPET_CHARS = 600;
const MAX_QUERY_CHARS = 500;
const MAX_PUBLISHED_DATE_CHARS = 100;
const MAX_NOTE_CHARS = 400;
const MAX_SCRAPE_CHARS = 12_000;
const MAX_ERROR_CHARS = 300;

export const httpUrlSchema = z
  .string()
  .url()
  .max(2048)
  .refine(
    (val) => {
      try {
        const protocol = new URL(val).protocol;
        return protocol === "https:" || protocol === "http:";
      } catch {
        return false;
      }
    },
    { message: "URL must use http: or https: scheme" },
  );

function sanitizeAndBound(raw: string, maxChars: number): string {
  // Generous pre-slice avoids OOM on huge pages while keeping secrets spanning maxChars intact for redaction.
  const preBounded = raw.slice(0, Math.max(maxChars + 512, 2000));
  return sanitizeUntrustedContent(preBounded).sanitized.slice(0, maxChars);
}

const searchResultItemSchema = z.object({
  title: z.string().max(MAX_TITLE_CHARS),
  url: httpUrlSchema,
  snippet: z.string().max(MAX_SNIPPET_CHARS),
  publishedDate: z.string().max(MAX_PUBLISHED_DATE_CHARS).optional(),
});

const NEWS_SECTION_SEGMENTS = new Set([
  "ai",
  "tech",
  "technology",
  "business",
  "world",
  "news",
  "latest",
  "breaking",
  "category",
  "categories",
  "section",
  "sections",
  "tag",
  "tags",
  "topic",
  "topics",
  "tin-tuc",
  "thoi-su",
  "the-gioi",
  "kinh-doanh",
  "kinh-te",
  "tai-chinh",
  "quoc-te",
  "khoa-hoc",
  "cong-nghe",
  "khoa-hoc-cong-nghe",
  "xa-hoi",
  "chinh-tri",
  "phap-luat",
  "suc-khoe",
  "the-thao",
  "giai-tri",
  "doi-song",
]);

/**
 * Flags homepage and shallow news category/section listing URLs that cannot
 * permanently back a specific dated claim (e.g. `https://bnews.vn/`,
 * `https://vnexpress.net/kinh-doanh/quoc-te`, `https://www.24h.com.vn/ai-c55e7573.html`).
 * Conservative by design so real article/docs/paper URLs pass untouched.
 */
export function isShallowOrHomepageUrl(raw: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return false;
  }
  const path = parsed.pathname.replace(/\/+$/, "");
  // Root homepage (e.g. https://bnews.vn or https://vietnamnet.vn/)
  if (!path) return true;
  // Category listing pattern used by Vietnamese portals (e.g. /ai-c55e7573.html, /kinh-doanh-c161.html)
  if (/\/[a-z0-9-]+-c\d+[a-z0-9]*\.html?$/i.test(path)) return true;
  // Bare section/category paths without query parameters or article IDs/dates
  const segments = path.split("/").filter(Boolean).map((s) => s.toLowerCase());
  if (
    segments.length >= 1 &&
    segments.length <= 2 &&
    !parsed.search &&
    segments.every((seg) => NEWS_SECTION_SEGMENTS.has(seg))
  ) {
    return true;
  }
  return false;
}

export const webSearchInputSchema = z.object({
  query: z.string().min(2).max(MAX_QUERY_CHARS).describe("Focused search query"),
  maxResults: z.number().int().min(1).max(8).default(5),
  topic: z
    .enum(["general", "news"])
    .optional()
    .describe("Use 'news' for breaking/daily news queries to return dated article URLs."),
  days: z
    .number()
    .int()
    .min(1)
    .max(365)
    .optional()
    .describe("Limit Tavily news results to the last N days (e.g. 1 for last 24h)."),
});

export const webSearchOutputSchema = z.object({
  query: z.string().max(MAX_QUERY_CHARS),
  provider: z.enum(["tavily", "unconfigured"]),
  results: z.array(searchResultItemSchema).max(8),
  note: z.string().max(MAX_NOTE_CHARS).optional(),
});

export const webScrapeInputSchema = z.object({
  url: httpUrlSchema.describe("Target HTTP/HTTPS URL to inspect"),
  maxChars: z.number().int().min(500).max(MAX_SCRAPE_CHARS).default(5000),
});

export const webScrapeOutputSchema = z.object({
  url: httpUrlSchema,
  provider: z.enum(["firecrawl", "jina", "error"]),
  markdown: z.string().max(MAX_SCRAPE_CHARS),
  truncated: z.boolean(),
});

export const webSearchTool = createTool({
  id: "web-search",
  description:
    "Search the public web for up-to-date facts, benchmarks, documentation, and primary sources. For daily/recent news, set topic='news' and days=1 to get dated article URLs (homepage/category URLs are filtered out in news mode).",
  inputSchema: webSearchInputSchema,
  outputSchema: webSearchOutputSchema,
  execute: async ({ query, maxResults, topic, days }, { abortSignal }) => {
    const apiKey = process.env.TAVILY_API_KEY;
    if (!apiKey) {
      return {
        query,
        provider: "unconfigured" as const,
        results: [],
        note: "TAVILY_API_KEY is not configured. Set TAVILY_API_KEY in .env.local to enable live web search.",
      };
    }

    const effectiveTopic = topic ?? "general";
    const tavilyPayload: Record<string, unknown> = {
      api_key: apiKey,
      query,
      max_results: maxResults,
      search_depth: "advanced",
      include_answer: false,
      topic: effectiveTopic,
    };
    if (effectiveTopic === "news") {
      tavilyPayload.days = days ?? 1;
    } else if (typeof days === "number") {
      tavilyPayload.days = days;
    }

    const res = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(tavilyPayload),
      signal: abortSignal,
    });

    if (!res.ok) {
      throw new Error(`Tavily search failed (${res.status})`);
    }

    const data = (await res.json()) as {
      results?: Array<{
        title?: string;
        url?: string;
        content?: string;
        published_date?: string;
      }>;
    };

    const safeResults: Array<z.infer<typeof searchResultItemSchema>> = [];
    let droppedShallow = 0;
    for (const item of (data.results ?? []).slice(0, maxResults)) {
      const urlCheck = httpUrlSchema.safeParse(item.url ?? "");
      if (!urlCheck.success) continue;
      if (effectiveTopic === "news" && isShallowOrHomepageUrl(urlCheck.data)) {
        droppedShallow += 1;
        continue;
      }
      safeResults.push({
        title: sanitizeAndBound(item.title ?? urlCheck.data, MAX_TITLE_CHARS),
        url: urlCheck.data,
        snippet: sanitizeAndBound(item.content ?? "", MAX_SNIPPET_CHARS),
        publishedDate: item.published_date
          ? sanitizeAndBound(item.published_date, MAX_PUBLISHED_DATE_CHARS)
          : undefined,
      });
    }

    return {
      query: sanitizeAndBound(query, MAX_QUERY_CHARS),
      provider: "tavily" as const,
      results: safeResults,
      ...(droppedShallow > 0
        ? {
            note: `Filtered out ${droppedShallow} homepage/category URL(s) in news mode.`,
          }
        : {}),
    };
  },
});

export const webScrapeTool = createTool({
  id: "web-scrape",
  description:
    "Extract readable Markdown content from a specific URL. Automatically truncates content to protect context window budget.",
  inputSchema: webScrapeInputSchema,
  outputSchema: webScrapeOutputSchema,
  execute: async ({ url, maxChars }, { abortSignal }) => {
    const firecrawlKey = process.env.FIRECRAWL_API_KEY;

    try {
      if (firecrawlKey) {
        const res = await fetch("https://api.firecrawl.dev/v1/scrape", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${firecrawlKey}`,
          },
          body: JSON.stringify({ url, formats: ["markdown"] }),
          signal: abortSignal,
        });
        if (!res.ok) {
          throw new Error(`Firecrawl failed (${res.status})`);
        }
        const payload = (await res.json()) as { data?: { markdown?: string } };
        const raw = payload.data?.markdown ?? "";
        const sanitized = sanitizeAndBound(raw, maxChars);
        return {
          url,
          provider: "firecrawl" as const,
          markdown: sanitized,
          truncated: raw.length > maxChars,
        };
      }

      // Lightweight fallback via Jina Reader (no key required for basic rate limits)
      const res = await fetch(`https://r.jina.ai/${url}`, {
        headers: { Accept: "text/plain" },
        signal: abortSignal,
      });
      if (!res.ok) {
        throw new Error(`Jina Reader failed (${res.status})`);
      }
      const raw = await res.text();
      const sanitized = sanitizeAndBound(raw, maxChars);
      return {
        url,
        provider: "jina" as const,
        markdown: sanitized,
        truncated: raw.length > maxChars,
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Failed to scrape URL";
      return {
        url,
        provider: "error" as const,
        markdown: sanitizeAndBound(msg, MAX_ERROR_CHARS),
        truncated: false,
      };
    }
  },
});
