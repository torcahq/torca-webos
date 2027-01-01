/**
 * Keeps `db/migrations/checksums.json`: one SHA-256 per migration file. Adds lines for new migrations, and refuses to
 * change or remove a line that exists. Usage: `npm run db:checksum [-- <migrations folder>]`.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const sha256 = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

/** Migration names (file name without `.sql`), in order. */
export const sqlNames = (dir: string) =>
  readdirSync(dir).filter((f) => f.endsWith(".sql")).map((f) => f.slice(0, -4)).sort();

export const readChecksums = (dir: string): Record<string, string> => {
  try {
    return JSON.parse(readFileSync(join(dir, "checksums.json"), "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw e;
  }
};

/** One line per migration, so a change shows as one line in a diff. */
export const formatChecksums = (sums: Record<string, string>) => {
  const lines = Object.entries(sums).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`);
  return lines.length ? `{\n${lines.join(",\n")}\n}\n` : "{}\n";
};

/** Returns the new content and the names added, or the problems that stop it. */
export const update = (dir: string) => {
  const old = readChecksums(dir);
  const sums = { ...old };
  const problems: string[] = [];
  const names = sqlNames(dir);
  for (const name of Object.keys(old)) {
    if (!names.includes(name)) problems.push(`${name}: the file is gone, but its line stays (a released migration is never removed)`);
  }
  const added: string[] = [];
  for (const name of names) {
    const sum = sha256(join(dir, `${name}.sql`));
    if (!(name in old)) {
      sums[name] = sum;
      added.push(name);
    } else if (old[name] !== sum) problems.push(`${name}: the file changed since its line was written (never edit a released migration)`);
  }
  return { sums, added, problems };
};

/** The problems in a migrations folder; an empty list means it is safe to ship. */
export const problems = (dir: string): string[] => {
  const out: string[] = [];
  const journal: { entries: { tag: string; when: number }[] } = JSON.parse(readFileSync(join(dir, "meta", "_journal.json"), "utf8"));
  const tags = journal.entries.map((e) => e.tag);
  const files = sqlNames(dir);
  for (const f of files) if (!tags.includes(f)) out.push(`${f}.sql is not in the journal`);
  for (const t of tags) if (!files.includes(t)) out.push(`${t} is in the journal but has no SQL file`);
  journal.entries.forEach((e, i) => {
    if (i > 0 && !(e.when > journal.entries[i - 1].when)) out.push(`${e.tag}: "when" is not larger than the one before`);
  });
  const sums = readChecksums(dir);
  for (const f of files) {
    if (!(f in sums)) out.push(`${f}: no line in checksums.json (run npm run db:checksum)`);
    else if (sums[f] !== sha256(join(dir, `${f}.sql`))) out.push(`${f}: the file does not match its checksum`);
  }
  for (const k of Object.keys(sums)) if (!files.includes(k)) out.push(`${k}: checksums.json has a line but no SQL file`);
  return out;
};

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const dir = process.argv[2] ?? join(import.meta.dirname, "..", "db", "migrations");
  const { sums, added, problems } = update(dir);
  if (problems.length) {
    console.error(`Not changed:\n${problems.map((p) => `- ${p}`).join("\n")}`);
    process.exit(1);
  }
  if (added.length) writeFileSync(join(dir, "checksums.json"), formatChecksums(sums));
  console.log(added.length ? `Added: ${added.join(", ")}` : "Nothing to add.");
}
