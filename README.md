# torca webOS

The web app for [torca](https://github.com/torcahq/torca). See what your machines work on, approve and order tickets, and manage queues, from a browser.

- Free and open source (AGPL-3.0). You run it yourself, with your own accounts and your own database.
- No account with us, and no telemetry: it sends nothing to anybody.
- It needs torca. A torca **Bridge** on your machine sends its data to this app.

## Install

You need Docker with Compose v2. The web app runs on macOS, Linux and Windows with WSL2. The Bridge needs Linux or WSL2.

```sh
curl -fsSL https://torcahq.com/webos/install.sh | sh
```

It checks that Docker works, downloads `compose.yml` and its checksum from the latest release into `~/torca-webos`, checks the checksum, starts the app and a Postgres database, and prints a link. Open the link and choose the admin's user ID and password. It never uses `sudo` and writes only in that folder. If it is already installed, it keeps your data and prints the link again if no admin exists yet.

Settings for the installer (environment variables): `TORCA_WEBOS_DIR` (the folder), `TORCA_WEBOS_PORT` (default `3310`).

**Read it first:** `curl -fsSL https://torcahq.com/webos/install.sh -o install.sh`, read `install.sh`, then run `sh install.sh`. The script is also in [`release/install.sh`](release/install.sh).

**By hand:** download `compose.yml` from the [latest release](https://github.com/torcahq/torca-webos/releases/latest) into an empty folder, and run:

```sh
docker compose up -d --wait
docker compose exec web torca-webos setup-code    # prints the link
```

The app listens on `127.0.0.1:3310` only. To use another port, put `PORT=4000` in a file named `.env` next to `compose.yml`. Other machines need https: see [docs/https.md](docs/https.md).

The commands below are run in the install folder.

## Connect a Bridge

1. In the app open **Settings → Bridges**, add a Bridge and create its token.
2. On the Bridge machine, run the command the app shows. It looks like this, and asks for the token (it is never part of the command):

   ```sh
   torca web connect --url http://127.0.0.1:3310 --token -
   ```

torca sends only to an `https://` address, or to this app on the same machine. If the Bridge is on another machine, use an https address ([docs/https.md](docs/https.md)) and set `TORCA_WEB_URL` to it.

## Upgrade

```sh
docker compose pull
docker compose up -d --wait
```

The image tag `1` follows every 1.x release. New database migrations run by themselves at the start, and the app first writes a backup of the database. Do not change the Postgres image tag to upgrade Postgres: see [docs/postgres-upgrade.md](docs/postgres-upgrade.md).

## Back up and restore

```sh
docker compose exec -T web torca-webos backup > torca-backup.tar
```

The file holds the database and the keys. **Keep it like a password.** Without the keys everybody is signed out and every Bridge needs a new token.

To restore, stop the app, give the file on standard input, and start the app again. Without `--replace` the database must be empty; with it, what is there is replaced (all or nothing).

```sh
docker compose stop web
docker compose run --rm -T web torca-webos restore --replace < torca-backup.tar
docker compose start web
```

A backup made by a newer version of the app is refused.

## Go back a version

Before it migrates a database that has data, the app writes `/data/backups/before-<version>-<time>.tar` (the newest 3 stay; `TORCA_BACKUP_BEFORE_MIGRATE=0` turns this off). An older app refuses a database that a newer one has migrated, so going back means restoring that file:

1. `docker compose stop web`
2. In `compose.yml` change the image tag to the version you want, for example `ghcr.io/torcahq/torca-webos:1.0.0`.
3. `docker compose run --rm web sh -c 'ls /data/backups'` shows the files. Restore one (use its name):

   ```sh
   docker compose run --rm web sh -c 'torca-webos restore --replace < /data/backups/before-<version>-<time>.tar'
   ```
4. `docker compose up -d --wait`

Everything that happened after that backup is lost.

## Uninstall

Stop and remove the containers, and **keep** the data:

```sh
docker compose down
```

Remove the containers **and delete all data** (the database and the keys; this cannot be undone, so make a backup first):

```sh
docker compose down --volumes
```

Then delete the install folder.

## Run from Git

With Docker:

```sh
git clone https://github.com/torcahq/torca-webos && cd torca-webos
docker compose up -d --build
docker compose exec web torca-webos setup-code
```

Without Docker you need Node.js 24 and your own Postgres 15 or newer ([docs/own-postgres.md](docs/own-postgres.md)):

```sh
npm ci
cp .env.example .env       # set DATABASE_URL
npm run build
npm start                  # prints a link to create the admin account
```

Migrations run by themselves at every start. Nobody runs Drizzle by hand. Without Docker the command is `node scripts/torca-webos.ts <command>` instead of `torca-webos <command>`.

## Commands

`torca-webos` in the container:

| Command | What it does |
|---|---|
| `setup-code` | prints the link that creates the admin account |
| `reset-password <user ID>` | sets a new password, prints it, and signs that user out |
| `backup > file.tar` | writes a backup to standard output |
| `restore [--replace] < file.tar` | restores a backup |
| `version` | prints the version |

## Accounts

Nobody can sign up. An admin adds users under **Settings → Users** and gives them their password. The app sends no mail. Locked out? `docker compose exec web torca-webos reset-password <user ID>` prints a new password. **Members** see everything and act on tickets. **Admins** also manage Bridges, queues, workers and users.

## More

- [Your own Postgres and all settings](docs/own-postgres.md)
- [Moving to a new Postgres major version](docs/postgres-upgrade.md)
- [https](docs/https.md)
- [Kubernetes](docs/kubernetes.md)
- [Contributing](CONTRIBUTING.md)

## License

[AGPL-3.0](LICENSE) (GNU Affero General Public License, version 3): free to use, change and host yourself, forever. If you
pass torca webOS on, or let others use your changed version over a network, you must offer them its source code under the
same license. 1.0.0 and earlier versions were released under Apache-2.0 and stay available under it.

### Using torca at work?

Companies can use torca webOS for free under the same license, and you do not need to ask. We would love to hear from you,
though: [hello@torcahq.com](mailto:hello@torcahq.com).

If the AGPL does not fit your company, or you want to build torca webOS into a product or service of your own without sharing
your source, write to us for a separate written license. Write to us for support or a custom feature too.

The license does not cover the names. Please do not use "torca", "torca webOS" or "torca HQ", or the logos, for your own
product or hosted service without our written permission.
