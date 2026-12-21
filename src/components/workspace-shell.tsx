"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  BookOpen,
  Bot,
  CalendarClock,
  Cpu,
  FileCheck2,
  Layers,
  MessageSquare,
  Plug,
  Shield,
} from "lucide-react";

const NAV_ITEMS = [
  { href: "/", label: "Chat", icon: MessageSquare },
  { href: "/agents", label: "Agents", icon: Bot },
  { href: "/connections", label: "Connections", icon: Plug },
  { href: "/schedules", label: "Schedules", icon: CalendarClock },
  { href: "/models", label: "Models", icon: Cpu },
  { href: "/permissions", label: "Permissions", icon: Shield },
  { href: "/governance", label: "Governance", icon: FileCheck2 },
  { href: "/lessons", label: "Lessons", icon: BookOpen },
];

export function WorkspaceShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();

  return (
    <div className="flex min-h-screen bg-white text-[#14171a]">
      <aside className="sticky top-0 flex h-screen w-52 shrink-0 flex-col border-r border-[#e6e8ec] bg-[#f5f6f8] px-3 py-4">
        <Link href="/" className="mb-6 flex items-center gap-2.5 px-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-md bg-[#0f5c53] text-white">
            <Layers className="h-4 w-4" />
          </div>
          <span className="text-sm font-semibold tracking-tight text-[#14171a]">
            Nura
          </span>
        </Link>

        <nav className="flex-1 space-y-0.5" aria-label="Workspace navigation">
          {NAV_ITEMS.map(({ href, label, icon: Icon }) => {
            const active =
              href === "/" ? pathname === "/" : pathname.startsWith(href);
            return (
              <Link
                key={href}
                href={href}
                className={`flex items-center gap-2.5 rounded-md px-2.5 py-2 text-[13px] font-medium transition-colors ${
                  active
                    ? "bg-white text-[#0f5c53] shadow-[0_1px_2px_rgba(0,0,0,0.04)] ring-1 ring-[#e6e8ec]"
                    : "text-[#4a5056] hover:bg-[#eceef2] hover:text-[#14171a]"
                }`}
              >
                <Icon
                  className={`h-4 w-4 shrink-0 ${
                    active ? "text-[#0f5c53]" : "text-[#6b7280]"
                  }`}
                />
                {label}
              </Link>
            );
          })}
        </nav>

        <div className="border-t border-[#e6e8ec] pt-3 px-2">
          <div className="flex items-center gap-2 text-xs text-[#5c636a]">
            <span className="h-2 w-2 rounded-full bg-[#10b981]" />
            <span className="truncate">Local Workspace</span>
          </div>
        </div>
      </aside>

      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
