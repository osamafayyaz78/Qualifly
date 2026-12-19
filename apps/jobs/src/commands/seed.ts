import { seedCompanies } from "@qualifly/sources";
import type { Command } from "../context";

/** Upserts the checked-in seed list of company boards (Spec 01 §7.8). Never deletes, never changes `enabled`. */
export const seed: Command = async ({ db }) => seedCompanies(db);
