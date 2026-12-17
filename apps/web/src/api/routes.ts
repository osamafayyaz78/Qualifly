import type { Hono } from "hono";
import type { AppEnv } from "./app";
import { healthRoutes } from "./routes/health";

/**
 * Registration point (Spec 00 §5.8): each spec mounts its router here with one line,
 * e.g. app.route("/check", checkRoutes) for Spec 06. Feature code lives in src/features/<spec>/.
 */
export function registerRoutes(app: Hono<AppEnv>) {
  app.route("/health", healthRoutes);
}
