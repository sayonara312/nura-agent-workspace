export type RichBlock =
  | { type: "heading"; level: 1 | 2 | 3 | 4; text: string }
  | { type: "table"; headers: string[]; rows: string[][] }
  | { type: "code"; lang: string; code: string }
  | { type: "blockquote"; lines: string[] }
  | { type: "list"; ordered: boolean; items: string[] }
  | { type: "hr" }
  | { type: "paragraph"; text: string };

export type InlineToken =
  | { type: "text"; value: string }
  | { type: "strong"; value: string }
  | { type: "em"; value: string }
  | { type: "code"; value: string }
  | { type: "link"; label: string; href: string }
  | { type: "citation"; id: string }
  | { type: "badge"; label: string; tone: "warn" | "info" };

export function isSafeHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  return /^\|[\s:|-]+\|$/.test(trimmed) && trimmed.includes("-");
}

function parseTableCells(row: string): string[] {
  const trimmed = row.trim();
  const inner = trimmed.replace(/^\|/, "").replace(/\|$/, "");
  return inner.split("|").map((cell) => cell.trim());
}

/**
 * Normalizes collapsed single-line pipe tables (e.g. `| A | B | |---|---| | 1 | 2 |`)
 * and inline numbered list items separated by ` 2. ` into clean line breaks before parsing.
 */
function normalizeMarkdownInput(input: string): string {
  let text = input.replace(/\r\n?/g, "\n");
  // Restore collapsed pipe table rows (`| |` between header/separator/rows).
  if (text.includes("|") && /\|[\s:|-]+\|/.test(text)) {
    text = text.replace(/\|\s+\|/g, "|\n|");
  }
  return text;
}

export function parseRichBlocks(markdown: string): RichBlock[] {
  const lines = normalizeMarkdownInput(markdown).split("\n");
  const blocks: RichBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const raw = lines[i];
    const trimmed = raw.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block
    const fenceMatch = trimmed.match(/^```([\w-]*)\s*$/);
    if (fenceMatch) {
      const lang = fenceMatch[1] || "";
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ type: "code", lang, code: codeLines.join("\n") });
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ type: "hr" });
      i += 1;
      continue;
    }

    // Heading
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      blocks.push({
        type: "heading",
        level: headingMatch[1].length as 1 | 2 | 3 | 4,
        text: headingMatch[2].trim(),
      });
      i += 1;
      continue;
    }

    // GFM table
    const nextLine = lines[i + 1]?.trim() ?? "";
    if (
      trimmed.startsWith("|") &&
      trimmed.endsWith("|") &&
      isTableSeparatorLine(nextLine)
    ) {
      const headers = parseTableCells(trimmed);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length) {
        const rowLine = lines[i].trim();
        if (!rowLine.startsWith("|") || !rowLine.endsWith("|")) break;
        if (isTableSeparatorLine(rowLine)) {
          i += 1;
          continue;
        }
        rows.push(parseTableCells(rowLine));
        i += 1;
      }
      blocks.push({ type: "table", headers, rows });
      continue;
    }

    // Blockquote
    if (/^>\s?/.test(trimmed)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i += 1;
      }
      blocks.push({ type: "blockquote", lines: quoteLines });
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length) {
        const cur = lines[i].trim();
        const match = cur.match(/^\d+\.\s+(.+)$/);
        if (!match) break;
        items.push(match[1]);
        i += 1;
      }
      blocks.push({ type: "list", ordered: true, items });
      continue;
    }

    // Unordered list
    if (/^[-*•]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length) {
        const cur = lines[i].trim();
        const match = cur.match(/^[-*•]\s+(.+)$/);
        if (!match) break;
        items.push(match[1]);
        i += 1;
      }
      blocks.push({ type: "list", ordered: false, items });
      continue;
    }

    // Paragraph (stop at next structural block)
    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i].trim();
      if (!cur) break;
      const nxt = lines[i + 1]?.trim() ?? "";
      if (
        /^```/.test(cur) ||
        /^#{1,4}\s+/.test(cur) ||
        /^>\s?/.test(cur) ||
        /^\d+\.\s+/.test(cur) ||
        /^[-*•]\s+/.test(cur) ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(cur) ||
        (cur.startsWith("|") && cur.endsWith("|") && isTableSeparatorLine(nxt))
      ) {
        break;
      }
      paraLines.push(cur);
      i += 1;
    }
    const paraText = paraLines.join("\n").trim();
    if (paraText) {
      // Handle single-line flattened numbered lists like `1. **A**: ... 2. **B**: ...`
      if (/^1\.\s+/.test(paraText) && /\s+2\.\s+/.test(paraText)) {
        const splitItems = paraText
          .split(/\s+(?=\d+\.\s+)/)
          .map((s) => s.replace(/^\d+\.\s+/, "").trim())
          .filter(Boolean);
        blocks.push({ type: "list", ordered: true, items: splitItems });
      } else {
        blocks.push({ type: "paragraph", text: paraText });
      }
    }
  }

  return blocks;
}

const INLINE_PATTERN =
  /(`[^`]+`|\[[^\]]+\]\([^)]+\)|\*\*[^*]+\*\*|\*[^*\n]+\*|\[(?:C\d+(?:\s*,\s*C\d+)*)\]|\[(?:Chưa kiểm chứng[^\]]*|Cần kiểm chứng[^\]]*|Single-source[^\]]*)\])/gi;

export function parseInlineTokens(text: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  let lastIndex = 0;

  for (const match of text.matchAll(INLINE_PATTERN)) {
    const start = match.index ?? 0;
    if (start > lastIndex) {
      tokens.push({ type: "text", value: text.slice(lastIndex, start) });
    }
    const raw = match[0];

    if (raw.startsWith("`") && raw.endsWith("`")) {
      tokens.push({ type: "code", value: raw.slice(1, -1) });
    } else if (raw.startsWith("**") && raw.endsWith("**")) {
      tokens.push({ type: "strong", value: raw.slice(2, -2) });
    } else if (raw.startsWith("*") && raw.endsWith("*")) {
      tokens.push({ type: "em", value: raw.slice(1, -1) });
    } else if (raw.startsWith("[") && raw.includes("](") && raw.endsWith(")")) {
      const linkMatch = raw.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      if (linkMatch && isSafeHttpUrl(linkMatch[2])) {
        tokens.push({
          type: "link",
          label: linkMatch[1],
          href: linkMatch[2].trim(),
        });
      } else {
        tokens.push({ type: "text", value: raw });
      }
    } else if (/^\[(?:C\d+(?:\s*,\s*C\d+)*)\]$/i.test(raw)) {
      const ids = raw
        .slice(1, -1)
        .split(",")
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);
      for (const id of ids) {
        tokens.push({ type: "citation", id });
      }
    } else if (
      /^\[(?:Chưa kiểm chứng|Cần kiểm chứng|Single-source)/i.test(raw)
    ) {
      tokens.push({
        type: "badge",
        label: raw.slice(1, -1).trim(),
        tone: "warn",
      });
    } else {
      tokens.push({ type: "text", value: raw });
    }

    lastIndex = start + raw.length;
  }

  if (lastIndex < text.length) {
    tokens.push({ type: "text", value: text.slice(lastIndex) });
  }

  return tokens;
}
