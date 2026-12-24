import type { NextConfig } from "next";
import { securityHeaderRules } from "./lib/http-security-headers";
const config: NextConfig = {
  poweredByHeader: false,
  output: "standalone",
  outputFileTracingIncludes: {
    "/*": ["./scripts/prepare-ocr-image.mjs", "./node_modules/sharp/**/*", "./node_modules/@img/**/*", "./node_modules/semver/**/*", "./node_modules/detect-libc/**/*"],
  },
  experimental: { cpus: 2 },
  async headers() {
    return securityHeaderRules();
  },
};
export default config;
