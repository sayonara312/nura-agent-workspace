"use client";

import Image from "next/image";
import { Plug } from "lucide-react";
import type { McpPlatform } from "../types";

interface PlatformLogoProps {
  platform: McpPlatform;
  size?: "sm" | "md" | "lg";
}

const CONTAINER_SIZES: Record<NonNullable<PlatformLogoProps["size"]>, string> = {
  sm: "h-7 w-7 rounded-md p-1",
  md: "h-8 w-8 rounded-lg p-1.5",
  lg: "h-10 w-10 rounded-lg p-2",
};

const IMG_PX: Record<NonNullable<PlatformLogoProps["size"]>, number> = {
  sm: 20,
  md: 22,
  lg: 26,
};

const PLATFORM_META: Record<
  Exclude<McpPlatform, "custom">,
  { src: string; alt: string; darkInvert?: boolean; containerBg?: string }
> = {
  mattermost: {
    src: "/logos/mcp/mattermost.svg",
    alt: "Mattermost",
    containerBg: "bg-white dark:bg-white/95",
  },
  gitlab: {
    src: "/logos/mcp/gitlab.svg",
    alt: "GitLab",
    containerBg: "bg-white dark:bg-zinc-900/80",
  },
  github: {
    src: "/logos/mcp/github.svg",
    alt: "GitHub",
    darkInvert: true,
    containerBg: "bg-white dark:bg-zinc-900/80",
  },
  notion: {
    src: "/logos/mcp/notion.svg",
    alt: "Notion",
    containerBg: "bg-white dark:bg-white/95",
  },
  slack: {
    src: "/logos/mcp/slack.svg",
    alt: "Slack",
    containerBg: "bg-white dark:bg-zinc-900/80",
  },
  linear: {
    src: "/logos/mcp/linear.svg",
    alt: "Linear",
    containerBg: "bg-white dark:bg-white/95",
  },
  jira: {
    src: "/logos/mcp/jira.svg",
    alt: "Jira",
    containerBg: "bg-white dark:bg-zinc-900/80",
  },
  postgres: {
    src: "/logos/mcp/postgres.svg",
    alt: "PostgreSQL",
    containerBg: "bg-white dark:bg-zinc-900/80",
  },
};

export function PlatformLogo({ platform, size = "md" }: PlatformLogoProps) {
  if (platform === "custom") {
    return (
      <span
        className={`inline-flex shrink-0 items-center justify-center border border-line bg-accent/10 text-accent ${CONTAINER_SIZES[size]}`}
        title="Custom MCP"
      >
        <Plug className="h-4 w-4" />
      </span>
    );
  }

  const meta = PLATFORM_META[platform];
  const px = IMG_PX[size];

  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center border border-line/70 shadow-2xs ${CONTAINER_SIZES[size]} ${meta.containerBg ?? "bg-surface"}`}
      title={meta.alt}
    >
      <Image
        src={meta.src}
        alt={meta.alt}
        width={px}
        height={px}
        unoptimized
        className={`h-full w-full object-contain ${meta.darkInvert ? "dark:invert" : ""}`}
      />
    </span>
  );
}
