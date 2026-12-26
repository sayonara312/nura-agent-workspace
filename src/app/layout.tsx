import type { Metadata } from "next";
import { Inter, JetBrains_Mono, Playfair_Display } from "next/font/google";
import { I18nProvider } from "@/i18n/context";
import { DEFAULT_LOCALE } from "@/i18n/messages";
import { THEME_STORAGE_KEY } from "@/theme/constants";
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
      </head>
      <body className="antialiased bg-surface text-ink min-h-screen font-sans">
        <ThemeProvider>
          <I18nProvider initialLocale={DEFAULT_LOCALE}>{children}</I18nProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
