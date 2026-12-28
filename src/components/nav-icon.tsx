"use client";

import {
  Activity,
  BookOpen,
  Bot,
  CalendarClock,
  Cpu,
  Database,
  FileCheck2,
  Languages,
  LayoutGrid,
  MessageSquare,
  Plug,
  Shield,
  Sparkles,
} from "lucide-react";

export type NavIconName =
  | "message-square"
  | "sparkles"
  | "bot"
  | "plug"
  | "calendar-clock"
  | "cpu"
  | "shield"
  | "file-check"
  | "activity"
  | "book-open"
  | "languages"
  | "layout-grid"
  | "database";

const ICON_MAP: Record<NavIconName, typeof MessageSquare> = {
  "message-square": MessageSquare,
  sparkles: Sparkles,
  bot: Bot,
  plug: Plug,
  "calendar-clock": CalendarClock,
  cpu: Cpu,
  shield: Shield,
  "file-check": FileCheck2,
  activity: Activity,
  "book-open": BookOpen,
  languages: Languages,
  "layout-grid": LayoutGrid,
  database: Database,
};

export function NavIcon({
  name,
  className,
}: {
  name: NavIconName;
  className?: string;
}) {
  const Icon = ICON_MAP[name];
  return <Icon className={className} />;
}
