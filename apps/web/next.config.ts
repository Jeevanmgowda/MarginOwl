import { cpSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { NextConfig } from "next";

const pdfjs = path.dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
const folders = ["cmaps", "standard_fonts", "wasm", "iccs"];
for (const folder of folders) cpSync(path.join(pdfjs, folder), path.join("public/pdfjs", folder), { recursive: true });
// A browser cannot list a folder, and reading offline needs all of them.
const files = folders.flatMap((folder) => readdirSync(path.join(pdfjs, folder)).map((name) => `/pdfjs/${folder}/${name}`));
const { version } = createRequire(import.meta.url)("pdfjs-dist/package.json");
writeFileSync("public/pdfjs/files.json", JSON.stringify({ version, files }));

const api = process.env.MARGINOWL_API_URL ?? "http://127.0.0.1:8000";
const dev = process.env.NODE_ENV === "development";

const csp = [
  "default-src 'self'",
  // Next.js inlines its bootstrap scripts. 'unsafe-eval' is only for its development tooling.
  `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'${dev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  `connect-src 'self' blob:${dev ? " ws:" : ""}`,
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const config: NextConfig = {
  // Part of the service worker's address, so each build replaces the files saved for offline use.
  env: { NEXT_PUBLIC_BUILD: String(Date.now()) },
  transpilePackages: ["@marginowl/api-client"],
  // The default of 30 seconds cuts off a model that thinks for longer. The API gives up after 90, and retries once.
  experimental: { proxyTimeout: 200_000 },
  // Same-origin API calls keep the session in HTTP-only cookies and avoid CORS.
  rewrites: async () => [{ source: "/api/v1/:path*", destination: `${api}/api/v1/:path*` }],
  headers: async () => [
    {
      source: "/((?!api/).*)",
      headers: [
        { key: "Content-Security-Policy", value: csp },
        { key: "Referrer-Policy", value: "same-origin" },
        { key: "X-Content-Type-Options", value: "nosniff" },
      ],
    },
  ],
};

export default config;
