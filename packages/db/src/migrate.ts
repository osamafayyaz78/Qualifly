/**
 * Applies every pending migration in ./migrations to DATABASE_URL.
 * Used by CI (throwaway Postgres) and by the deploy workflow (Neon production) before the Worker deploys.
 *
 * Drizzle's migrator only applies files newer than the newest migration already in the database, so a
 * migration with an older timestamp (e.g. from a branch merged later) would be skipped silently. Before
 * migrating we compare every local migration with the applied ones and fail loudly instead (Spec 00 §6.3).
 * CI also refuses such branches before merge (scripts/check-migration-order.mjs).
 */
import { fileURLToPath } from "node:url";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

export const MIGRATIONS_FOLDER = fileURLToPath(new URL("../migrations", import.meta.url));

export interface LocalMigration {
  folderMillis: number;
  hash: string;
}
export interface AppliedMigration {
  createdAt: number;
  hash: string;
}

/**
 * Local migrations that drizzle would never apply: not in the database, yet not newer than the newest
 * applied one. A changed hash on an applied migration (someone edited an applied file) shows up here too.
 */
export function findSkippedMigrations(
  local: LocalMigration[],
  applied: AppliedMigration[],
): LocalMigration[] {
  if (applied.length === 0) return [];
  const newest = Math.max(...applied.map((a) => a.createdAt));
  const appliedHashes = new Set(applied.map((a) => a.hash));
  return local.filter((m) => m.folderMillis <= newest && !appliedHashes.has(m.hash));
}

export async function runMigrations(databaseUrl: string): Promise<void> {
  const client = postgres(databaseUrl, { max: 1, onnotice: () => {} });
  try {
    const [probe] = await client<{ exists: boolean }[]>`
      select to_regclass('drizzle.__drizzle_migrations') is not null as "exists"`;
    if (probe?.exists) {
      const applied = (
        await client<{ hash: string; created_at: string }[]>`
          select hash, created_at from drizzle.__drizzle_migrations`
      ).map((r) => ({ hash: r.hash, createdAt: Number(r.created_at) }));
      const local = readMigrationFiles({ migrationsFolder: MIGRATIONS_FOLDER });
      const skipped = findSkippedMigrations(local, applied);
      if (skipped.length > 0) {
        const when = skipped.map((m) => new Date(m.folderMillis).toISOString()).join(", ");
        throw new Error(
          `Refusing to migrate: ${skipped.length} migration(s) dated ${when} are not in the database but are ` +
            "older than the newest applied one, so they would be skipped. Either a branch merged with a stale " +
            "migration (rebase and regenerate it with a newer timestamp) or an applied migration file was edited.",
        );
      }
    }
    await migrate(drizzle({ client }), { migrationsFolder: MIGRATIONS_FOLDER });
  } finally {
    await client.end({ timeout: 5 });
  }
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error("DATABASE_URL is not set");
    process.exit(1);
  }
  runMigrations(url)
    .then(() => console.log("Migrations applied"))
    .catch((err) => {
      console.error("Migration failed:", err instanceof Error ? err.message : err);
      process.exit(1);
    });
}
