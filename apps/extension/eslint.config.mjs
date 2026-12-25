import web from "../web/eslint.config.mjs";

const config = [{ ignores: [".wxt/**", "dist/**"] }, ...web];

export default config;
