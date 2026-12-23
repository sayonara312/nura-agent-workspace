import type { Metadata } from "next";
import { Inter, JetBrains_Mono, Playfair_Display } from "next/font/google";
import { I18nProvider } from "@/i18n/context";
import { DEFAULT_LOCALE } from "@/i18n/messages";
import { LAYOUT_STORAGE_KEY } from "@/layout/config";
import { LayoutProvider } from "@/layout/context";
import { THEME_STORAGE_KEY } from "@/theme/constants";
import { THEME_TOKENS_STYLE_ID } from "@/theme/tokens";
import { ThemeProvider } from "@/theme/context";
import "./globals.css";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin", "vietnamese"],
});

const jetbrainsMono = JetBrains_Mono({
  variable: "--font-jetbrains-mono",
  subsets: ["latin"],
});

const playfairDisplay = Playfair_Display({
  variable: "--font-editorial",
  subsets: ["latin", "vietnamese"],
});

export const metadata: Metadata = {
  title: "Nura Agent Workspace — Multi-Agent Deep Research",
  description:
    "Multi-agent deep research workspace built with Next.js, Mastra, TypeScript, and structured Zod streaming.",
};

const themeInitScript = `try{var t=localStorage.getItem(${JSON.stringify(
  THEME_STORAGE_KEY,
)});if(t==="light"||t==="dark"){document.documentElement.setAttribute("data-theme",t)}}catch(e){}`;

const layoutInitScript = `try{var l=JSON.parse(localStorage.getItem(${JSON.stringify(
  LAYOUT_STORAGE_KEY,
)})||"null");if(l&&l.shellMode){document.documentElement.setAttribute("data-shell-mode",l.shellMode)}if(l&&l.navDensity){document.documentElement.setAttribute("data-nav-density",l.navDensity)}if(l&&typeof l.styleId==="string"){document.documentElement.setAttribute("data-ui-style",l.styleId)}if(l&&typeof l.surfacePattern==="string"){document.documentElement.setAttribute("data-surface-pattern",l.surfacePattern)}if(l&&typeof l.motion==="string"){document.documentElement.setAttribute("data-motion",l.motion)}if(l&&typeof l.morph==="string"){document.documentElement.setAttribute("data-morph",l.morph)}if(l&&typeof l.themeTokensCss==="string"&&l.themeTokensCss.length>0&&l.themeTokensCss.length<8192){var s=document.createElement("style");s.id=${JSON.stringify(
  THEME_TOKENS_STYLE_ID,
)};s.textContent=l.themeTokensCss;document.head.appendChild(s)}}catch(e){}`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang={DEFAULT_LOCALE}
      suppressHydrationWarning
      className={`${inter.variable} ${jetbrainsMono.variable} ${playfairDisplay.variable}`}
    >
      <head>
        <script
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: themeInitScript }}
        />
        <script
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: layoutInitScript }}
        />
      </head>
      <body className="antialiased bg-surface text-ink min-h-screen font-sans">
        <ThemeProvider>
          <I18nProvider initialLocale={DEFAULT_LOCALE}>
            <LayoutProvider>{children}</LayoutProvider>
          </I18nProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
