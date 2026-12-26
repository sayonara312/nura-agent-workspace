"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";
import {
  parseInlineTokens,
  parseRichBlocks,
  type InlineToken,
} from "@/lib/rich-markdown";

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Ignore clipboard permission errors in restricted contexts.
    }
  }

  return (
    <div className="my-2 min-w-0 overflow-hidden rounded-lg border border-line bg-surface-subtle">
      <div className="flex items-center justify-between border-b border-line-subtle px-3 py-1.5">
        <span className="font-mono text-[10px] uppercase text-ink-faint">
          {lang || "code"}
        </span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] text-ink-muted hover:bg-surface-active hover:text-ink"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-accent" />
              <span>Đã chép</span>
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" />
              <span>Chép</span>
            </>
          )}
        </button>
      </div>
      <pre className="overflow-x-auto p-3 font-mono text-xs leading-relaxed text-ink">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function renderTokens(
  tokens: InlineToken[],
  citationPrefix?: string,
) {
  return tokens.map((tok, i) => {
    switch (tok.type) {
      case "strong":
        return (
          <strong key={i} className="font-semibold text-ink">
            {renderTokens(parseInlineTokens(tok.value), citationPrefix)}
          </strong>
        );
      case "em":
        return (
          <em key={i} className="italic">
            {tok.value}
          </em>
        );
      case "code":
        return (
          <code
            key={i}
            className="rounded border border-line-subtle bg-surface-subtle px-1 py-0.5 font-mono text-[11.5px] text-ink"
          >
            {tok.value}
          </code>
        );
      case "link":
        return (
          <a
            key={i}
            href={tok.href}
            target="_blank"
            rel="noreferrer"
            className="text-accent underline decoration-accent/40 underline-offset-2 hover:decoration-accent"
          >
            {tok.label}
          </a>
        );
      case "citation": {
        const anchor = citationPrefix
          ? `#citation-${citationPrefix}-${tok.id}`
          : `#citation-${tok.id}`;
        return (
          <a
            key={i}
            href={anchor}
            className="mx-0.5 inline-flex rounded bg-accent-soft px-1 py-0.5 font-mono text-[10px] font-medium tabular-nums text-accent hover:underline"
          >
            {tok.id}
          </a>
        );
      }
      case "badge":
        return (
          <span
            key={i}
            className="mx-0.5 inline-flex items-center rounded-full border border-line bg-warn-soft px-2 py-0.5 text-[10px] font-medium text-warn-text"
          >
            {tok.label}
          </span>
        );
      default:
        return <span key={i}>{tok.value}</span>;
    }
  });
}

function renderInline(text: string, citationPrefix?: string) {
  return renderTokens(parseInlineTokens(text), citationPrefix);
}

export function RichMessageContent({
  text,
  citationPrefix,
  className = "",
}: {
  text: string;
  citationPrefix?: string;
  className?: string;
}) {
  const blocks = parseRichBlocks(text);

  return (
    <div className={`min-w-0 space-y-2.5 text-sm leading-relaxed text-ink-body ${className}`}>
      {blocks.map((block, idx) => {
        switch (block.type) {
          case "heading": {
            const cls =
              block.level === 1
                ? "text-base font-semibold text-ink"
                : block.level === 2
                  ? "text-sm font-semibold text-ink"
                  : "text-[13.5px] font-semibold text-ink";
            return (
              <div key={idx} className={`pt-1 ${cls}`}>
                {renderInline(block.text, citationPrefix)}
              </div>
            );
          }
          case "table":
            return (
              <div
                key={idx}
                className="my-2 min-w-0 overflow-x-auto rounded-md border border-line bg-surface"
              >
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-line bg-surface-subtle text-[11px] font-medium text-ink-faint">
                      {block.headers.map((h, hi) => (
                        <th key={hi} className="whitespace-nowrap px-3 py-2">
                          {renderInline(h, citationPrefix)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line-subtle">
                    {block.rows.map((row, ri) => (
                      <tr key={ri}>
                        {row.map((cell, ci) => (
                          <td
                            key={ci}
                            className="px-3 py-2 align-top text-ink tabular-nums"
                          >
                            {renderInline(cell, citationPrefix)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case "code":
            return <CodeBlock key={idx} lang={block.lang} code={block.code} />;
          case "blockquote":
            return (
              <blockquote
                key={idx}
                className="border-l-2 border-accent-border bg-surface-subtle/60 py-1.5 pl-3 pr-2 text-ink-secondary"
              >
                {block.lines.map((line, li) => (
                  <p key={li}>{renderInline(line, citationPrefix)}</p>
                ))}
              </blockquote>
            );
          case "list":
            return block.ordered ? (
              <ol key={idx} className="list-decimal space-y-1.5 pl-5 text-ink-body">
                {block.items.map((item, li) => (
                  <li key={li} className="pl-0.5">
                    {renderInline(item, citationPrefix)}
                  </li>
                ))}
              </ol>
            ) : (
              <ul key={idx} className="list-disc space-y-1.5 pl-5 text-ink-body">
                {block.items.map((item, li) => (
                  <li key={li} className="pl-0.5">
                    {renderInline(item, citationPrefix)}
                  </li>
                ))}
              </ul>
            );
          case "hr":
            return <hr key={idx} className="border-line-subtle" />;
          default:
            return (
              <p key={idx} className="whitespace-pre-line">
                {renderInline(block.text, citationPrefix)}
              </p>
            );
        }
      })}
    </div>
  );
}
