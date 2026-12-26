import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "wxt";

const web = path.resolve("../web");
export const server = process.env.WXT_MARGINOWL_URL || "http://localhost:3000";

export default defineConfig({
  modules: ["@wxt-dev/module-react"],
  outDir: "dist", // without a dot, so it is easy to find for "Load unpacked"
  // The panel uses the website's own components, so there is one safe way to show text from outside.
  alias: { "@web": web, "next/link": path.resolve("lib/link.tsx") },
  vite: () => ({
    plugins: [tailwindcss()],
    define: { __SERVER__: JSON.stringify(server) },
    build: { chunkSizeWarningLimit: 1500 },
  }),
  manifest: {
    name: "MarginOwl",
    description: "Explain text you select on any page, find it in your documents, save it, and send PDFs to your library.",
    // Keeps the id the same on every computer. The API only accepts ids in MARGINOWL_EXTENSION_IDS.
    key: "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEApv2Rvsmkkerx93qr1EZuAWh+IPPVuPYEVwguZ2+KFTQwEIRubc5MXlM1VZVCcpDKmC4ANU/nKn/0/bST2NVT/JnQ3DETyGXxZBD1J+6vm+aC/xbceESovtxhVH45Ddqd4WwMyYf7VikF9nV5yPcbp4QLcgciZDetItfT7l9Uekxfy8W2k75/77Gc8krbgNbB9OKL7A4+3cWDtGIhyGUK+IS+S/h3AzeuCXbhl4XLoB7OF/Y35B6tio85lvFUtKLJfLaNe/AxSwcRy9ZE+pc0qm61bXwKhDGJDZ6cRA5yXOYAN204yT8j7mG+u5AX1K1tQwaePB4bi/krO5+zySVsMwIDAQAB",
    minimum_chrome_version: "116",
    // activeTab opens a page only after the student clicks the extension or its menu there. No page is read otherwise.
    permissions: ["activeTab", "contextMenus", "identity", "scripting", "sidePanel", "storage"],
    host_permissions: [`${server}/*`],
    action: { default_title: "Open MarginOwl with the selected text or this PDF" },
    commands: { _execute_action: { suggested_key: { default: "Alt+Shift+M" } } },
  },
});
