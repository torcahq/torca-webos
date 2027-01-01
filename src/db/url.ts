/**
 * The Postgres this app uses: DATABASE_URL, one login for everything (screens, the Bridges' pushes, migrations).
 * Plain relative imports only: scripts and drizzle.config.ts load this file directly.
 */
export function databaseUrl(): string {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) throw new Error("DATABASE_URL is not set: the address of the Postgres database, postgres://user:password@host:5432/name");
  // pg 8 reads sslmode=require as verify-full and warns that pg 9 will weaken it; say verify-full outright
  return url.replace(/([?&])sslmode=require\b/, "$1sslmode=verify-full");
}
