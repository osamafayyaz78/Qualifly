import { bindings, defineConfig } from "cf/config";

// Spec 00 §5.8: Worker "app" on the account subdomain "qualifly" → https://app.qualifly.workers.dev
export default defineConfig({
  worker: {
    name: "app",
    compatibilityDate: "2026-12-17",
    compatibilityFlags: ["nodejs_compat"],
    workersDev: true,
    observability: { enabled: true },
    env: {
      RAW_SNAPSHOTS: bindings.r2({ name: "qualifly-raw" }),
      // Secret values are not stored here: CI passes them with `cf deploy --secrets-file`,
      // and local development reads them from .dev.vars.
      DATABASE_URL: bindings.secret(),
      // Short git SHA in CI deploys, "dev" locally; reported by /api/health.
      APP_VERSION: bindings.text(process.env.APP_VERSION ?? process.env.GITHUB_SHA?.slice(0, 7) ?? "dev"),
    },
  },
});
