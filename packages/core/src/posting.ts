import { z } from "zod";
import { ATS, EmploymentType, ItTrack } from "./enums";

/** An absolute http or https URL. */
export const HttpUrl = z.url({ protocol: /^https?$/ });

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
  /** Added by Spec 01 (Q9). */
  department: z.string().nullable(),
  employmentType: EmploymentType.nullable(),
  /** http(s) only: these are rendered as links, so javascript: and data: URLs must never pass. */
  applyUrl: HttpUrl,
  jobUrl: HttpUrl,
  /** 8 characters, used in public URLs. */
  shortId: z.string().length(8),
  /** "{company-slug}/{title-slug}-{shortId}" */
  urlSlug: z.string(),
  firstSeenAt: z.coerce.date(),
  lastChangedAt: z.coerce.date(),
  closedAt: z.coerce.date().nullable(),
});
export type Posting = z.infer<typeof Posting>;
