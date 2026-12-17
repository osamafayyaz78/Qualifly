import type { Command } from "../context";
import { healthcheck } from "./healthcheck";

/**
 * Registration point (Spec 00 §5.9): one line per command. Later specs add theirs here,
 * e.g. crawl (Spec 01), normalize (Spec 02), radar (Spec 04), retention (Spec 01).
 */
export const commands: Record<string, Command> = {
  healthcheck,
};
