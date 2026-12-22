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

export const webSearchInputSchema = z.object({
  query: z.string().min(2).max(MAX_QUERY_CHARS).describe("Focused search query"),
  maxResults: z.number().int().min(1).max(8).default(5),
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
    "Search the public web for up-to-date facts, benchmarks, documentation, and primary sources. Returns concise snippets and URLs.",
  inputSchema: webSearchInputSchema,
  outputSchema: webSearchOutputSchema,
  execute: async ({ query, maxResults }, { abortSignal }) => {
    const apiKey = process.env.TAVILY_API_KEY;
    if (!apiKey) {
      return {
        query,
        provider: "unconfigured" as const,
        results: [],
        note: "TAVILY_API_KEY is not configured. Set TAVILY_API_KEY in .env.local to enable live web search.",
      };
    }

    const res = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: apiKey,
        query,
        max_results: maxResults,
        search_depth: "advanced",
        include_answer: false,
      }),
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
    for (const item of (data.results ?? []).slice(0, maxResults)) {
      const urlCheck = httpUrlSchema.safeParse(item.url ?? "");
      if (!urlCheck.success) continue;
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
