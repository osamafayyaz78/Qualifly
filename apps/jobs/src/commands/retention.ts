import { runRetention } from "@qualifly/sources";
import type { Command } from "../context";

/** Clears description text of postings closed more than 90 days ago (Spec 01 §7.9). */
export const retention: Command = async ({ db }) => runRetention(db);
