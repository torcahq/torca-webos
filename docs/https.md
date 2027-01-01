# https

torca sends its data only to an `https://` address, or to this app on the same machine. So a Bridge on another machine needs the app behind https. With an `https://` address in `TORCA_WEB_URL`, the login cookie is sent over https only.

## Your own proxy

If you already run a reverse proxy (nginx, Caddy, Traefik, a load balancer), use it:

1. Let it answer on your https address and forward to the app at `127.0.0.1:3310` (the compose file publishes that port on this machine only).
2. Pass the `Host` header on, and support long-lived requests.
3. Tell the app its public address, in a file named `.env` next to `compose.yml`:

   ```sh
   TORCA_WEB_URL=https://torca.example.com
   ```

4. `docker compose up -d --wait`

The address must be exactly what people type, without a path.

## With `compose.https.yml`

If you have no proxy, download `compose.https.yml` from the [latest release](https://github.com/torcahq/torca-webos/releases/latest), next to `compose.yml`. It adds [Caddy](https://caddyserver.com/), which gets a free certificate by itself.

You need:

- a name, for example `torca.example.com`, that points to this machine;
- ports 80 and 443 reachable from the internet, because the certificate authority checks the name through them.

Put the name in `.env`, and start both files together:

```sh
echo 'TORCA_DOMAIN=torca.example.com' >> .env
docker compose -f compose.yml -f compose.https.yml up -d --wait
```

It sets `TORCA_WEB_URL` to `https://` and the name for you. Certificates are kept in the Docker volume `torca-webos_caddy`; keep it when you upgrade. Use the same `-f` options in every later `docker compose` command.
