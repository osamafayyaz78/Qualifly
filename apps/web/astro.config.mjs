import cloudflare from "@astrojs/cloudflare";
import react from "@astrojs/react";
import { defineConfig } from "astro/config";

export default defineConfig({
  output: "server",
  // No Cloudflare Images or KV sessions: Spec 00 provisions only the Worker, its assets and R2.
  adapter: cloudflare({ imageService: "passthrough" }),
  session: false,
  integrations: [react()],
  vite: { build: { minify: false } },
});
