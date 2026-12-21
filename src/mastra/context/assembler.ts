import type { Finding } from "@/mastra/schemas/research";

export type AgentRoleBudgetKey =
  | "orchestrator"
  | "researcher"
  | "critic"
  | "synthesizer";

/**
 * Explicit token budgets per agent role to prevent context rot and runaway spend.
 */
export const CONTEXT_BUDGETS: Record<AgentRoleBudgetKey, number> = {
  orchestrator: 2000,
  researcher: 6000,
  critic: 5000,
  synthesizer: 8000,
};

export interface ContextBlock {
  id: string;
  label: string;
  content: string;
  priority: number;
  required?: boolean;
}

export interface AssembledContext {
  text: string;
  estimatedTokens: number;
  maxTokens: number;
  utilizationPct: number;
  includedBlockIds: string[];
  droppedBlockIds: string[];
  truncatedBlockIds: string[];
}

export interface CompactedFindingsResult {
  findings: Finding[];
  estimatedTokens: number;
  compactedCount: number;
  droppedCount: number;
}

/**
 * Conservative token estimator (~4 chars/token).
 * Fast, dependency-free, and safe across English & Vietnamese mixed JSON.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

const CONFIDENCE_RANK: Record<Finding["confidence"], number> = {
  high: 3,
  medium: 2,
  low: 1,
};

/**
 * Prioritizes high-confidence, well-corroborated findings to fit within `maxTokens`.
 * When space runs tight, compresses verbose evidence before dropping low-priority items.
 */
export function compactFindingsForBudget(
  findings: Finding[],
  maxTokens: number,
): CompactedFindingsResult {
  const sorted = [...findings].sort((a, b) => {
    const rankDiff = CONFIDENCE_RANK[b.confidence] - CONFIDENCE_RANK[a.confidence];
    if (rankDiff !== 0) return rankDiff;
    return b.citationIds.length - a.citationIds.length;
  });

  const kept: Finding[] = [];
  let usedTokens = 0;
  let compactedCount = 0;
  let droppedCount = 0;

  for (const item of sorted) {
    const fullTokens = estimateTokens(JSON.stringify(item));
    if (usedTokens + fullTokens <= maxTokens) {
      kept.push(item);
      usedTokens += fullTokens;
      continue;
    }

    // Compaction fallback: shorten evidence while keeping claim + citations intact
    const compactItem: Finding = {
      ...item,
      evidence: item.evidence.slice(0, 120),
    };
    const compactTokens = estimateTokens(JSON.stringify(compactItem));
    if (usedTokens + compactTokens <= maxTokens) {
      kept.push(compactItem);
      usedTokens += compactTokens;
      compactedCount += 1;
    } else {
      droppedCount += 1;
    }
  }

  return {
    findings: kept,
    estimatedTokens: usedTokens,
    compactedCount,
    droppedCount,
  };
}

/**
 * Assembles labeled context blocks under a hard token budget.
 * - Required blocks are always placed first.
 * - Optional blocks are ordered by descending `priority`.
 * - Tracks exact inclusion, truncation, and drop telemetry.
 */
export function assembleContextBlocks(
  blocks: ContextBlock[],
  maxTokens: number,
): AssembledContext {
  const required = blocks.filter((b) => b.required);
  const optional = blocks
    .filter((b) => !b.required)
    .sort((a, b) => b.priority - a.priority);

  const included: string[] = [];
  const includedBlockIds: string[] = [];
  const droppedBlockIds: string[] = [];
  const truncatedBlockIds: string[] = [];
  let usedTokens = 0;

  const formatBlock = (block: ContextBlock, body: string) =>
    `### ${block.label}\n${body.trim()}`;

  for (const block of required) {
    const formatted = formatBlock(block, block.content);
    usedTokens += estimateTokens(formatted);
    included.push(formatted);
    includedBlockIds.push(block.id);
  }

  for (const block of optional) {
    if (!block.content.trim()) continue;
    const formatted = formatBlock(block, block.content);
    const blockTokens = estimateTokens(formatted);

    if (usedTokens + blockTokens <= maxTokens) {
      usedTokens += blockTokens;
      included.push(formatted);
      includedBlockIds.push(block.id);
      continue;
    }

    const remainingTokens = maxTokens - usedTokens;
    const remainingChars = remainingTokens * 4;
    if (remainingChars >= 120) {
      const sliced = `${block.content.slice(0, remainingChars - 40)}…[truncated]`;
      const truncated = formatBlock(block, sliced);
      usedTokens += estimateTokens(truncated);
      included.push(truncated);
      includedBlockIds.push(block.id);
      truncatedBlockIds.push(block.id);
    } else {
      droppedBlockIds.push(block.id);
    }
  }

  const utilizationPct =
    maxTokens > 0 ? Math.min(100, Math.round((usedTokens / maxTokens) * 100)) : 0;

  return {
    text: included.join("\n\n"),
    estimatedTokens: usedTokens,
    maxTokens,
    utilizationPct,
    includedBlockIds,
    droppedBlockIds,
    truncatedBlockIds,
  };
}
