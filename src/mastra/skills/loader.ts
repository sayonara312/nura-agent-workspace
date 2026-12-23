import type { SkillRecord } from "@/db/platform-repository";

export interface MatchedSkillResult {
  catalog: Array<{ id: string; name: string; description: string }>;
  loaded: SkillRecord[];
  promptBlock: string;
}

/**
 * Progressive-Disclosure Skill Loader:
 * - Exposes only compact metadata (`name` + `description`) in the catalog.
 * - Loads full `instructions` ONLY for skills assigned to the agent AND
 *   matching keywords/tags in the user's query (saves tokens & avoids dilution).
 */
export function selectSkillsForQuery(
  query: string,
  allSkills: SkillRecord[],
  assignedSkillIds: string[],
): MatchedSkillResult {
  const enabled = allSkills.filter((s) => s.enabled);
  const assignedSet = new Set(assignedSkillIds);
  const normalizedQuery = query.toLowerCase();

  // No assigned skills means no skills, never "all of them".
  const eligible = enabled.filter((s) => assignedSet.has(s.id));

  const catalog = eligible.map((s) => ({
    id: s.id,
    name: s.name,
    description: s.description,
  }));

  const loaded = eligible.filter((s) => {
    const tokens = [
      s.id.toLowerCase(),
      s.name.toLowerCase(),
      ...s.tags.map((t) => t.toLowerCase()),
    ];
    return tokens.some((tok) => tok.length >= 2 && normalizedQuery.includes(tok));
  });

  const finalLoaded = loaded.length > 0 ? loaded.slice(0, 2) : [];

  const promptBlock =
    finalLoaded.length > 0
      ? finalLoaded
          .map(
            (s) =>
              `### Skill: ${s.name} (v${s.version})\n${s.instructions.trim()}`,
          )
          .join("\n\n")
      : "";

  return { catalog, loaded: finalLoaded, promptBlock };
}
