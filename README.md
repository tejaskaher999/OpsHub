# OpsHub — Homelab Command Center & DevOps Toolkit

A fast, zero-dependency, self-hosted web app designed for homelabs and cloud-native deployments. Works **100% offline/air-gapped** (no external CDN dependencies) and ships ready for **Docker**, **Docker Compose**, **Kubernetes (Kustomize)**, **Helm**, and **GitHub Actions CI/CD**.

## What's Included

- **Kubernetes Application Deployment Portal (`/k8s`)** — Kubernetes Dashboard–inspired control plane with real Kubernetes REST API support (`in-cluster` ServiceAccount or `~/.kube/config`) plus automatic persistent simulation mode when no cluster is connected:
  - CPU & Memory usage history SVG charts
  - Deploy applications via guided Form, raw multi-document YAML editor, or live YAML preview (auto-creates **Deployment + Service + optional Ingress**)
  - View **Namespaces, Nodes, PVs, Deployments, Replica Sets, Jobs, Pods, Services, Ingress, PVCs, ConfigMaps, Secrets** (values masked) and **Recent Events**
  - **Scale replicas**, trigger **rolling restarts**, inspect & live-edit **resource YAML**, view/filter/download **pod logs**, and delete resources
- **Services Dashboard** — Customizable bookmarks for homelab services, containers, and endpoints with search (`/`), category filters, JSON backup export/import, and live HTTP Ping status checks.
- **Runbooks & Snippets** — Persistent command notes (Docker, `kubectl`, Helm, Linux) with tagging, pinning, and one-click copy.
- **DevOps Toolkit** (client-side, instant):
  - **Kubernetes Manifest Generator** (`Deployment`, `Service`, `ConfigMap`, `Ingress`, `PVC`, `HPA`, probes, non-root `securityContext`)
  - **Dockerfile & Docker Compose Generator** (Node.js, Python, Go multi-stage, Nginx static)
  - **Secrets & Codec** (`.env` → Kubernetes `Secret` YAML, Base64 encode/decode, JSON formatter/validator, random Token & UUID v4 generator)
  - **Cron Builder** (presets, plain-English summary, next 5 scheduled local runs)
- **Cluster & Runtime** — Live telemetry view displaying Kubernetes Downward API variables (`POD_NAME`, `POD_NAMESPACE`, `NODE_NAME`), host CPU/memory, storage mode, and Prometheus metrics.

## Cloud-Native & Operational Design

- **Zero runtime npm dependencies** — tiny image (`node:22-alpine`), instant startup, minimal attack surface.
- **Health probes**: `GET /healthz` (liveness) and `GET /readyz` (readiness, flips to `503` during graceful shutdown).
- **Prometheus metrics**: `GET /metrics` (request counts, latency sum/count, uptime, memory, bookmark/note counts, persistence gauge).
- **12-Factor config**: all settings via environment variables; structured JSON logs to `stdout`/`stderr`.
- **Graceful shutdown**: handles `SIGTERM` and `SIGINT` cleanly for zero-downtime Kubernetes rollouts.
- **Hardened runtime**: non-root user (`uid 1000`), `readOnlyRootFilesystem: true`, `allowPrivilegeEscalation: false`, `capabilities.drop: ["ALL"]`, CSP & security headers.
- **Flexible storage**: persists JSON state atomically to `DATA_DIR/state.json`, automatically falling back to in-memory mode if mounted read-only.

---

## 1. Run Locally (Node.js 18+)

```bash
npm start
# or with auto-reload during development:
npm run dev
```

Open `http://localhost:8080`.

Run automated integration tests:

```bash
npm test
```

---

## 2. Run with Docker

```bash
docker build -t opshub:1.0.0 .
docker run -d \
  --name opshub \
  --restart unless-stopped \
  -p 8080:8080 \
  -v opshub_data:/app/data \
  opshub:1.0.0
```

## 3. Run with Docker Compose

```bash
cp .env.example .env   # optional overrides
docker compose up -d --build
```

Stop the stack:

```bash
docker compose down
```

---

## 4. Deploy to Kubernetes (Kustomize)

Preview rendered manifests:

```bash
kubectl kustomize k8s/
```

Apply to your cluster:

```bash
kubectl apply -k k8s/
kubectl -n opshub get pods,svc,ingress,pvc
```

Access locally via port-forward (if you don't use Ingress):

```bash
kubectl -n opshub port-forward svc/opshub 8080:80
```

> **Scaling note:** The default `k8s/deployment.yaml` uses `replicas: 1` with `strategy: Recreate` because `k8s/pvc.yaml` requests a `ReadWriteOnce` volume. To scale horizontally with `k8s/hpa.yaml`, switch the PVC to `ReadWriteMany` (e.g., NFS/Longhorn/EFS) or remove the PVC to run statelessly.

---

## 5. Deploy with Helm

```bash
helm lint helm/opshub
helm template opshub helm/opshub -n opshub
helm upgrade --install opshub helm/opshub -n opshub --create-namespace
```

Enable Ingress with a custom host:

```bash
helm upgrade --install opshub helm/opshub -n opshub --create-namespace \
  --set ingress.enabled=true \
  --set ingress.hosts[0].host=opshub.home.arpa
```

---

## Configuration (Environment Variables)

| Variable | Default | Description |
|---|---|---|
| `HOST` | `0.0.0.0` | Interface to bind |
| `PORT` | `8080` | HTTP listen port |
| `APP_NAME` | `OpsHub` | Display name shown in UI and `/healthz` |
| `APP_ENV` | `development` (`production` in Docker/K8s) | Environment badge |
| `APP_VERSION` | `1.0.0` | Reported version |
| `DATA_DIR` | `./data` (`/app/data` in Docker/K8s) | Persistent volume mount for `state.json` |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, or `error` |
| `ENABLE_HEALTH_CHECKS` | `true` | Enable/disable `/api/check` server-side HTTP pings |
| `POD_NAME`, `POD_NAMESPACE`, `NODE_NAME` | — | Auto-populated via Kubernetes Downward API |

## Project Layout

```text
opshub/
├── src/server.js               # Zero-dependency HTTP API, probes, metrics & static server
├── public/                     # Offline-first SPA (HTML, CSS, JS, SVG)
├── test/server.test.js         # Automated integration tests (node:test)
├── Dockerfile                  # Non-root alpine production image with HEALTHCHECK
├── docker-compose.yml          # Hardened Compose config with volume & limits
├── k8s/                        # Kustomize manifests (Namespace, ConfigMap, PVC, Deploy, Svc, Ingress, PDB, NetPol, HPA, ServiceMonitor)
├── helm/opshub/                # Production Helm v3 chart
├── .github/workflows/ci.yml    # Tests, manifest validation & multi-arch GHCR build
├── Makefile                    # Convenient shortcuts
└── .env.example                # Documented configuration
```

## Security Note

OpsHub is designed for trusted LAN / homelab / internal cluster networks behind a reverse proxy or Ingress with authentication (e.g., Authelia, Authentik, oauth2-proxy, or VPN/Tailscale). If exposing publicly, place authentication in front of it and set `ENABLE_HEALTH_CHECKS=false` if you don't want the server making outbound HTTP status checks.
