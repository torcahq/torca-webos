# Move to a new Postgres major version

The compose file starts Postgres 18. When a newer major version comes out, **changing the image tag is not an upgrade**. Postgres cannot open the data folder of another major version, and the new image starts with an empty database next to the old data. The app then refuses to start: the database is empty, but its keys say it was set up before. Going back to the old tag brings your data back.

To move to a new major version, make a backup, start the new Postgres empty, and restore. These steps are for the compose file from the release; run them in its folder.

1. Make a backup and check that the file is not empty:

   ```sh
   docker compose exec -T web torca-webos backup > torca-backup.tar
   ls -l torca-backup.tar
   ```

2. Stop the app, and remove the old database volume. This deletes the old database, so do it only when the backup is good. (Keep the volume if you prefer: rename the `db` volume in `compose.yml` instead and remove the old one later.)

   ```sh
   docker compose down
   docker volume rm torca-webos_db
   ```

   Do not use `--volumes`: that would also delete the keys.

3. In `compose.yml` change `image: postgres:18-alpine` to the new major version, for example `postgres:19-alpine`.

4. Start only the new, empty database, and restore:

   ```sh
   docker compose up -d --wait db
   docker compose run --rm -T web torca-webos restore < torca-backup.tar
   docker compose up -d --wait
   ```

The image of the app has the version 19 client tools. They restore into a server of version 19 or older. For a newer server, use a newer app release.

With your own Postgres the steps are the same: back up, create the new server and an empty database ([own-postgres.md](own-postgres.md)), point `DATABASE_URL` at it, restore, start.
