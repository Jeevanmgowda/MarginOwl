import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono, Noto_Sans_Devanagari, Noto_Sans_Kannada, Source_Serif_4 } from "next/font/google";
import { headers } from "next/headers";
import { Providers } from "@/components/providers";
import "./globals.css";

const geist = Geist({ subsets: ["latin"], variable: "--font-geist" });
const geistMono = Geist_Mono({ subsets: ["latin"], variable: "--font-geist-mono", preload: false });
const sourceSerif = Source_Serif_4({ subsets: ["latin"], variable: "--font-source-serif" });
const kannada = Noto_Sans_Kannada({ subsets: ["kannada"], variable: "--font-kannada", preload: false });
const devanagari = Noto_Sans_Devanagari({ subsets: ["devanagari"], variable: "--font-devanagari", preload: false });

export const metadata: Metadata = {
  description: "Understand anything. Remember what matters.",
  icons: "/icons/192.png", // without it browsers ask for /favicon.ico
};

export const viewport: Viewport = {
  viewportFit: "cover",
  interactiveWidget: "resizes-content",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f7f8fa" },
    { media: "(prefers-color-scheme: dark)", color: "#0b1020" },
  ],
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const fonts = [geist, geistMono, sourceSerif, kannada, devanagari].map((f) => f.variable).join(" ");
  const nonce = (await headers()).get("x-nonce") ?? undefined; // see proxy.ts
  return (
    <html lang="en" className={fonts} suppressHydrationWarning>
      {/* Not in the metadata, which Next.js writes again after useTitle() gave the page its own name. */}
      <head>
        <title>MarginOwl</title>
      </head>
      <body>
        <Providers nonce={nonce}>{children}</Providers>
      </body>
    </html>
  );
}
