import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { sanitizeUntrustedContent } from "../security/prompt-guard";

const searchResultItemSchema = z.object({
  title: z.string(),
  url: z.string(),
  snippet: z.string(),
  publishedDate: z.string().optional(),
});

export const webSearchTool = createTool({
  id: "web-search",
  description:
    "Search the public web for up-to-date facts, benchmarks, documentation, and primary sources. Returns concise snippets and URLs.",
  inputSchema: z.object({
    query: z.string().min(2).describe("Focused search query"),
    maxResults: z.number().int().min(1).max(8).default(5),
  }),
  outputSchema: z.object({
    query: z.string(),
    provider: z.enum(["tavily", "unconfigured"]),
    results: z.array(searchResultItemSchema),
    note: z.string().optional(),
  }),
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
      throw new Error(`Tavily search failed (${res.status}): ${await res.text()}`);
    }

    const data = (await res.json()) as {
      results?: Array<{
        title?: string;
        url?: string;
        content?: string;
        published_date?: string;
      }>;
    };

    return {
      query,
      provider: "tavily" as const,
      results: (data.results ?? []).map((item) => ({
        title: item.title ?? item.url ?? "Untitled source",
        url: item.url ?? "",
        snippet: sanitizeUntrustedContent((item.content ?? "").slice(0, 600)).sanitized,
        publishedDate: item.published_date,
      })),
    };
  },
});

export const webScrapeTool = createTool({
  id: "web-scrape",
  description:
    "Extract readable Markdown content from a specific URL. Automatically truncates content to protect context window budget.",
  inputSchema: z.object({
    url: z.string().url().describe("Target HTTP/HTTPS URL to inspect"),
    maxChars: z.number().int().min(500).max(12000).default(5000),
  }),
  outputSchema: z.object({
    url: z.string(),
    provider: z.enum(["firecrawl", "jina", "error"]),
    markdown: z.string(),
    truncated: z.boolean(),
  }),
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
        return {
          url,
          provider: "firecrawl" as const,
          markdown: raw.slice(0, maxChars),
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
      return {
        url,
        provider: "jina" as const,
        markdown: raw.slice(0, maxChars),
        truncated: raw.length > maxChars,
      };
    } catch (error) {
      return {
        url,
        provider: "error" as const,
        markdown: error instanceof Error ? error.message : "Failed to scrape URL",
        truncated: false,
      };
    }
  },
});
