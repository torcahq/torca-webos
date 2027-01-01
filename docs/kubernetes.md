# Kubernetes

This is a plain manifest you can read in one minute: a Secret, one Deployment with one replica, and a Service. There is no Helm chart, on purpose. The app is one container and a database, so a chart would only hide these few lines behind a layer of settings. Copy the manifest and change it.

## Before you start

- A Postgres 15 or newer that the cluster can reach: see [own-postgres.md](own-postgres.md). The manifest does not run Postgres.
- One replica only. The app keeps the setup code and its backups in its data folder, and is not built to run twice. The Deployment uses `Recreate` so the old pod stops before the new one starts.
- The three keys are in the Secret, so the pod needs no disk for them. Keep the Secret safe and keep a copy: if you lose the keys, everybody is signed out and every Bridge needs a new token.
- The data folder `/data` is an `emptyDir`: the backup that the app writes before a migration is lost when the pod is replaced. Make your own backup first (`kubectl exec deploy/torca-webos -- torca-webos backup > torca-backup.tar`), or mount a volume there.
- Bridges need an https address. Put your Ingress or Gateway in front of the Service ([https.md](https.md)) and set `TORCA_WEB_URL` to that address.

## Make the keys

```sh
key() { printf '%s%s' "$1" "$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=')"; }
echo "AUTH_SECRET=$(key torca_as_)"
echo "TOKEN_HMAC_KEY=$(key torca_hk_)"
echo "REQUEST_SIGNING_KEY=$(key torca_sk_)"
```

Put the values into the Secret below, with your `DATABASE_URL`.

## Manifest

```yaml
apiVersion: v1
kind: Secret
metadata:
  name: torca-webos
type: Opaque
stringData:
  DATABASE_URL: postgres://torca:change-me@postgres.example.com:5432/torca
  AUTH_SECRET: torca_as_replace-with-a-generated-key
  TOKEN_HMAC_KEY: torca_hk_replace-with-a-generated-key
  REQUEST_SIGNING_KEY: torca_sk_replace-with-a-generated-key
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: torca-webos
spec:
  replicas: 1
  strategy:
    type: Recreate
  selector:
    matchLabels:
      app: torca-webos
  template:
    metadata:
      labels:
        app: torca-webos
    spec:
      containers:
        - name: web
          image: ghcr.io/torcahq/torca-webos:1
          ports:
            - containerPort: 3310
          env:
            - name: TORCA_WEB_URL
              value: https://torca.example.com
            - name: DATABASE_URL
              valueFrom:
                secretKeyRef:
                  name: torca-webos
                  key: DATABASE_URL
            - name: AUTH_SECRET
              valueFrom:
                secretKeyRef:
                  name: torca-webos
                  key: AUTH_SECRET
            - name: TOKEN_HMAC_KEY
              valueFrom:
                secretKeyRef:
                  name: torca-webos
                  key: TOKEN_HMAC_KEY
            - name: REQUEST_SIGNING_KEY
              valueFrom:
                secretKeyRef:
                  name: torca-webos
                  key: REQUEST_SIGNING_KEY
          # the first start of a new version may back up and migrate a big database before it answers: up to 15 minutes
          startupProbe:
            httpGet:
              path: /healthz
              port: 3310
            periodSeconds: 10
            failureThreshold: 90
          readinessProbe:
            httpGet:
              path: /healthz
              port: 3310
            periodSeconds: 10
          livenessProbe:
            httpGet:
              path: /healthz
              port: 3310
            periodSeconds: 30
          volumeMounts:
            - name: data
              mountPath: /data
      volumes:
        - name: data
          emptyDir: {}
---
apiVersion: v1
kind: Service
metadata:
  name: torca-webos
spec:
  selector:
    app: torca-webos
  ports:
    - port: 80
      targetPort: 3310
```

## Use it

```sh
kubectl apply -f torca-webos.yaml
kubectl rollout status deploy/torca-webos
kubectl exec deploy/torca-webos -- torca-webos setup-code    # prints the link
```

Migrations run at every start, so an upgrade is a new image tag (or a restart, with the tag `1`) and nothing else. The setup link uses `TORCA_WEB_URL`; until your Ingress works, open it through `kubectl port-forward deploy/torca-webos 3310:3310` and change the address in the link to `http://localhost:3310`.
