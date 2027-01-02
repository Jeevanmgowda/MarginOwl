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
// Files have no scripts of their own, but a worker follows the policy that came with its file, and one reads PDFs.
const FILE_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "connect-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
].join("; ");
const fileHeaders = [{ key: "Content-Security-Policy", value: FILE_POLICY }];

const config: NextConfig = {
  // Part of the service worker's address, so each build replaces the files saved for offline use.
  env: { NEXT_PUBLIC_BUILD: String(Date.now()) },
  transpilePackages: ["@marginowl/api-client"],
  // The default of 30 seconds cuts off a model that thinks for longer. The API gives up after 90, and retries once.
  // A mixed exam asks twice.
  experimental: { proxyTimeout: 400_000 },
  // Same-origin API calls keep the session in HTTP-only cookies and avoid CORS.
  rewrites: async () => [{ source: "/api/v1/:path*", destination: `${api}/api/v1/:path*` }],
  // proxy.ts adds the content security policy of pages, which is different each time.
  headers: async () => [
    { source: "/_next/static/:path*", headers: fileHeaders },
    { source: "/:file(.*\\.(?:js|mjs))", headers: fileHeaders },
    {
      source: "/((?!api/).*)",
      headers: [
        { key: "Referrer-Policy", value: "same-origin" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        // Browsers ignore it without https, so it does nothing on localhost.
        { key: "Strict-Transport-Security", value: "max-age=31536000" },
      ],
    },
  ],
};

export default config;
