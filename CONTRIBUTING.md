# Contributing

## Run it from a clone

You need Node.js 24 or newer and Postgres 15 or newer.

```sh
npm ci
cp .env.example .env       # set DATABASE_URL
npm run dev
```

## Tests

```sh
npm run lint && npm run typecheck && npm test
TEST_DATABASE_URL=<url of a throwaway Postgres> npm run test:db
```

`npm test` needs no database. It also checks the migrations (see below) and that no private data is in the repository.
`npm run test:db` needs an empty Postgres that you can lose. CI runs it on Postgres 15, 18 and 19.

## Add a migration

1. Change `src/db/schema.ts`.
2. `npm run db:generate -- --name add_something`
3. `npm run db:checksum` adds the new file's line to `db/migrations/checksums.json`.
4. `npm run test:db`

Rules:

- One migration in a pull request.
- Never edit a released migration. Add a new one. `npm run db:checksum` refuses to change or remove a line, and `npm test` fails on an edited file.
- Write only SQL that Postgres 15, the oldest supported version, runs.
- No statement that destroys data (`DROP`, `TRUNCATE`, a narrower column type, a `DELETE`) without a note for the release that says what is lost and what to do first.

### Why the checks are there

Drizzle skips a migration that is dated before the newest one applied, and it does not notice that an applied file was edited.
Either mistake breaks a database and says nothing. `npm test` therefore checks that:

- every SQL file is in `db/migrations/meta/_journal.json`, and every journal entry has its file;
- each `when` is larger than all before it (if you merged another migration first, regenerate yours);
- each file's SHA-256 is the one in `db/migrations/checksums.json`.

## License

By contributing, you agree that your contributions are licensed under the [GNU Affero General Public License, version
3](LICENSE), the same license as the project. You also allow the owner of the torca project to offer your contribution
under other license terms, such as a commercial license. You keep the copyright to your work.
