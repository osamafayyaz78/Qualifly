import { z } from "zod";
import { ATS, ItTrack } from "./enums";

/** Shared read model of a posting (Spec 00 §5.4). */
export const Posting = z.object({
  id: z.uuid(),
  companyId: z.uuid(),
  companyName: z.string(),
  ats: ATS,
  boardSlug: z.string(),
  externalJobId: z.string(),
  title: z.string(),
  itTrack: ItTrack,
  /** As written by the employer. */
  location: z.string().nullable(),
  remote: z.boolean().nullable(),
  applyUrl: z.url(),
  jobUrl: z.url(),
  /** 8 characters, used in public URLs. */
  shortId: z.string().length(8),
  /** "{company-slug}/{title-slug}-{shortId}" */
  urlSlug: z.string(),
  firstSeenAt: z.coerce.date(),
  lastChangedAt: z.coerce.date(),
  closedAt: z.coerce.date().nullable(),
});
export type Posting = z.infer<typeof Posting>;
