import { AppError } from "@qualifly/core";
import { z } from "zod";

/**
 * Validates environment variables at startup. Throws AppError("CONFIG_INVALID") listing every
 * missing or invalid variable at once, so a misconfigured job fails before doing any work.
 */
export function loadEnv<S extends z.ZodType>(schema: S, source: Record<string, unknown>): z.infer<S> {
  const result = schema.safeParse(source);
  if (result.success) return result.data;
  const problems = result.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`);
  throw new AppError("CONFIG_INVALID", `Invalid environment:\n  ${problems.join("\n  ")}`, 500, {
    problems,
  });
}

/** Reusable pieces for app env schemas. */
export const EnvParts = {
  databaseUrl: z.string().regex(/^postgres(ql)?:\/\//, "must be a postgres:// connection string"),
  /** 32 random bytes, base64. */
  encryptionKey: z
    .string()
    .refine((v) => base64ByteLength(v) === 32, "must be 32 random bytes encoded as base64"),
  keyVersion: z.coerce.number().int().min(1),
};

function base64ByteLength(b64: string): number {
  try {
    return atob(b64).length;
  } catch {
    return -1;
  }
}
