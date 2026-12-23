import next from "eslint-config-next/core-web-vitals";
import typescript from "eslint-config-next/typescript";

const config = [
  { ignores: [".next/**", "next-env.d.ts", "public/pdfjs/**", "test-results/**", "playwright-report/**"] },
  ...next,
  ...typescript,
  // Signing in and out reload the whole page on purpose, which clears one person's data before the next signs in.
  { rules: { "@next/next/no-location-assign-relative-destination": "off" } },
];

export default config;
