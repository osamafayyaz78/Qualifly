import { z } from "zod";

/** Append-only: later specs may add codes, never remove or rename them. */
export const ErrorCode = z.enum([
  "VALIDATION_FAILED",
  "NOT_FOUND",
  "POSTING_NOT_FOUND",
  "UNSUPPORTED_ATS",
  "UNAUTHENTICATED",
  "FORBIDDEN",
  "RATE_LIMITED",
  "LLM_BUDGET_EXHAUSTED",
  "LLM_PAUSED",
  "LLM_FAILED",
  "UPSTREAM_FAILED",
  "CONFIG_INVALID",
  "INTERNAL",
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

/** Expected failures. Anything else is treated as INTERNAL (HTTP 500, no details exposed). */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly httpStatus: number;
  readonly details?: unknown;

  constructor(code: ErrorCode, message: string, httpStatus = 400, details?: unknown) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.httpStatus = httpStatus;
    this.details = details;
  }
}

export function isAppError(err: unknown): err is AppError {
  return err instanceof AppError;
}

/** Body of every API error response. */
export const ApiErrorBody = z.object({
  error: z.object({
    code: ErrorCode,
    message: z.string(),
    requestId: z.string(),
  }),
});
export type ApiErrorBody = z.infer<typeof ApiErrorBody>;
