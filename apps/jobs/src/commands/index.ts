import type { Command } from "../context";
import { crawl } from "./crawl";
import { healthcheck } from "./healthcheck";
import { normalize } from "./normalize";
import { retention } from "./retention";
import { seed } from "./seed";

/**
 * Registration point (Spec 00 §5.9): one line per command. Later specs add theirs here,
 * e.g. normalize (Spec 02), radar (Spec 04).
 */
export const commands: Record<string, Command> = {
  healthcheck,
  seed, // Spec 01
  crawl, // Spec 01
  retention, // Spec 01
  normalize, // Spec 02
};
