import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/schema.ts",
  out: "./migrations",
  // Timestamp prefixes so migrations from parallel specs never collide (Spec 00 §6.3).
  migrations: { prefix: "timestamp" },
  dbCredentials: { url: process.env.DATABASE_URL ?? "" },
  strict: true,
});
