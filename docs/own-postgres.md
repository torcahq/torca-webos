# Your own Postgres

The app keeps everything in one Postgres database. The compose file starts one for you. Use your own if you already run Postgres, or use a managed service.

## Version

Postgres **15 or newer**. Every migration is written for 15. Use a supported major version.

## Make a database and a role

As an admin of your Postgres:

```sql
CREATE ROLE torca LOGIN PASSWORD 'choose-a-long-password';
CREATE DATABASE torca OWNER torca;
```

The role that the app connects with must be able to:

- create and change tables, indexes and types in the `public` schema of its database. Owning the database is the simplest way. Since Postgres 15 an ordinary role cannot create objects in `public` of a database it does not own.
- create the schema `drizzle`, where the app keeps a list of applied migrations.
- drop and create the schemas `public` and `drizzle`, if you use `torca-webos restore --replace`.
- create the extension `pg_trgm` (see below).

The app uses one login for everything: the pages, what a Bridge sends, and the migrations. It needs no superuser and no replication rights. Do not let it share a database with other software.

## The `pg_trgm` extension

Ticket search uses `pg_trgm`. The first migration runs `CREATE EXTENSION IF NOT EXISTS pg_trgm`. Since Postgres 13 this extension is "trusted", so the owner of the database may create it. If your service does not allow that, ask an admin to run this once in the `torca` database, before the first start:

```sql
CREATE EXTENSION IF NOT EXISTS pg_trgm;
```

The extension is part of the standard contrib package. Some minimal packages leave it out: install `postgresql-contrib` or the equivalent.

## Managed services

Any service that offers Postgres 15 or newer, a normal login and `pg_trgm` works. Check three things:

- The app must reach it over the network. Add the address of the app to the service's allow list if it has one.
- Use TLS if the service asks for it: add `?sslmode=verify-full` to `DATABASE_URL` (`sslmode=require` is read as `verify-full`).
- Use a direct connection, or a pooler in *session* mode. The app takes an advisory lock while it migrates, and a pooler in transaction mode does not keep it.

Backups and restores of the app need the PostgreSQL client tools (`pg_dump`, `pg_restore`, `psql`) in the same major version as your server or newer. The image has version 19. Without Docker, install your system's PostgreSQL client package.

## Use it with the compose file

In `compose.yml`, delete the whole `db` service, the `depends_on` block of `web`, and the `db` volume. Then set `DATABASE_URL` under `web` to your database.

## Settings

Set these as environment variables. Without Docker you can also put them in a file named `.env` in the app's folder; a variable that is already set wins over the file.

| Variable | Default | Meaning |
|---|---|---|
| `DATABASE_URL` | none, **required** | The database: `postgres://user:password@host:5432/name`. Percent-encode special characters in the password. |
| `TORCA_WEB_URL` | `http://localhost:3310` | The address people type in the browser. With `https://` the login cookie is sent over https only. Bridges on other machines need an https address. |
| `HOST` | `127.0.0.1` (`0.0.0.0` in the image) | Where the server listens. |
| `PORT` | `3310` | The port the server listens on. In the compose files it is also the port on the host. |
| `TORCA_WEB_PORT` | `PORT` | The port people use on the server itself, for the SSH tunnel command the app shows. The compose files set it. |
| `PUSH_INTERVAL_S` | `30` | How often a Bridge sends its data, in seconds (10 to 3600). An admin can change it under Settings. |
| `TORCA_WEB_DATA` | `./data` (`/data` in the image) | The folder for `secrets.json`, the setup code and `backups/`. Keep it between starts. |
| `AUTH_SECRET` | made on the first start | Key that signs sessions. |
| `TOKEN_HMAC_KEY` | made on the first start | Key that hashes connection tokens. |
| `REQUEST_SIGNING_KEY` | made on the first start | Key that signs what the app asks a Bridge to do. |
| `TORCA_BACKUP_BEFORE_MIGRATE` | `1` | Set `0` to stop the backup before a migration. |
| `TORCA_NEW_DATABASE` | unset | Set `1` for one start to accept an empty database where an earlier installation left its keys. |
| `TORCA_SETUP_CODE` | made by the app | Set by the app itself for the setup link. Do not set it. |
| `PGPASSWORD` | unset | Read by the backup tools if the password is not in `DATABASE_URL`. |

### The keys

`AUTH_SECRET`, `TOKEN_HMAC_KEY` and `REQUEST_SIGNING_KEY` are made at the first start and kept in `<TORCA_WEB_DATA>/secrets.json`. You may set all three yourself (for a server with no disk to keep): a value in the environment wins and is not written. Each is `torca_as_`, `torca_hk_` or `torca_sk_` followed by 43 characters of base64url from 32 random bytes:

```sh
printf 'torca_as_%s\n' "$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=')"
```

Use `torca_hk_` and `torca_sk_` in the same way for the other two. If you lose the keys, everybody is signed out and every Bridge needs a new token. A backup from `torca-webos backup` includes them.

## Start

```sh
npm ci && npm run build
DATABASE_URL=postgres://torca:...@db.example.com:5432/torca npm start
```

The app waits up to a minute for the database, applies the migrations, and prints the setup link while there is no admin. A wrong password or database name stops it at once with the reason.
