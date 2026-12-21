import type { Metadata } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import "./globals.css";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin", "vietnamese"],
});

const jetbrainsMono = JetBrains_Mono({
  variable: "--font-jetbrains-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Nura Agent Workspace — Multi-Agent Deep Research",
  description:
    "Multi-agent deep research workspace built with Next.js, Mastra, TypeScript, and structured Zod streaming.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="vi" className={`${inter.variable} ${jetbrainsMono.variable}`}>
      <body className="antialiased bg-[#f7f7f5] text-[#14171a] min-h-screen font-sans">
        {children}
      </body>
    </html>
  );
}
