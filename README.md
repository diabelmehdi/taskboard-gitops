# IncidentOps — Real-Time Incident Management Platform

Production-grade incident management deployed on Kubernetes via FluxCD GitOps with Traefik and automated TLS.

## Architecture

### Services

| Service | Stack | Port | Role |
|---------|-------|------|------|
| frontend | HTML/JS + Nginx | 80 | Incident board SPA: drag-and-drop, severity tracking, MTTR, timeline |
| api-gateway | Go 1.22 + PostgreSQL + Redis | 8080 | REST CRUD, auto-migration, rate limiting, pub/sub events |
| task-worker | Node.js 20 + Redis | 8081 | Event processor: SLA tracking, escalation logic, Prometheus metrics |
| notifier | Node.js 20 + ws + Redis | 8082 | WebSocket relay: real-time broadcast to all browsers |

### Data Layer

| Store | Version | Replicas | Persistence | Purpose |
|-------|---------|----------|-------------|---------|
| Redis 7.x | 7.4-alpine | 1 | None (ephemeral) | Message broker (pub/sub), session cache, rate-limit counters |
| PostgreSQL 16 | 16-alpine | 1 | 5Gi PVC | Task records, user accounts, audit logs |

### Routing (Traefik IngressRoute)

| Path | Target | Port | Strip Prefix | Notes |
|------|--------|------|--------------|-------|
| `/` | frontend | 80 | No | Static SPA |
| `/api` | api-gateway | 8080 | Yes → `/` | REST API |
| `/tasks` | task-worker | 8081 | No | Task processing |
| `/ws` | notifier | 8082 | Yes → `/` | WebSocket upgrades |

All routes enforce HSTS headers and are served over HTTPS with HTTP → HTTPS redirect.

### Namespace Separation

| Namespace | Contents |
|-----------|----------|
| `traefik` | Traefik ingress controller (HelmRelease) |
| `cert-manager` | cert-manager for automated TLS (HelmRelease) |
| `data` | Redis StatefulSet, PostgreSQL StatefulSet, NetworkPolicies, PDBs |
| `incidentops` | Application deployments, services, IngressRoutes, NetworkPolicies, PDBs |

### FluxCD Dependency Chain

```
flux-system → infrastructure (Traefik, cert-manager) → data (Redis, PostgreSQL) → apps
```

Each phase uses `dependsOn` to ensure the previous layer is healthy before proceeding.

## TLS Configuration

- **cert-manager** with Let's Encrypt production (HTTP-01 solver via Traefik)
- **TLS 1.2 minimum**, TLS 1.3 maximum
- Restricted cipher suites (ECDHE + AES-GCM / ChaCha20-Poly1305)
- HSTS: `max-age=63072000` (2 years), `includeSubDomains`, `preload`
- Targets **A+ on Qualys SSL Labs**

## Security

- **NetworkPolicies**: Default deny ingress in all namespaces. Only Traefik can reach app pods. Only api-gateway can reach PostgreSQL. Redis accessible by api-gateway, task-worker, and notifier.
- **PodDisruptionBudgets**: `minAvailable: 1` on all multi-replica deployments and data stores.
- **PodSecurity**: `baseline` enforce on app/data namespaces, `privileged` on traefik (requires hostPort).
- **LimitRanges / ResourceQuotas**: Enforced in data and incidentops namespaces.

## Trade-offs & Decisions

1. **ClusterIP + hostPort**: Traefik uses ClusterIP with hostPort 80/443 for direct node binding, serving traffic on standard ports.

2. **Redis without persistence**: Redis is used only as an ephemeral message broker and cache. Data durability is handled by PostgreSQL.

3. **sniStrict disabled temporarily**: TLS strict SNI checking is disabled until DNS delegation is complete and Let's Encrypt provisions a valid certificate. Once active, re-enable `sniStrict: true` in `clusters/production/data/traefik-config.yaml`.

4. **Baseline PodSecurity for apps**: The application container images run as non-root users (appuser/node) but lack numeric UIDs, which prevents `restricted` enforcement. `baseline` is used as a pragmatic middle ground.

5. **Single-node cluster**: PDBs are configured for future multi-node expansion. Replicas (2 per app) provide rolling update resilience.

## Re-bootstrap from Scratch

```bash
# 1. Bootstrap FluxCD
flux bootstrap gitlab \
  --owner=<user> \
  --repository=taskboard-gitops \
  --branch=main \
  --path=clusters/production \
  --personal

# 2. Build and push container images
cd docker
for svc in frontend api-gateway task-worker notifier; do
  docker build -t registry.gitlab.com/<user>/taskboard-gitops/$svc:v1.1.0 -f $svc/Dockerfile ..
  docker push registry.gitlab.com/<user>/taskboard-gitops/$svc:v1.1.0
done

# 3. Create secrets (not stored in Git)
kubectl create secret generic postgresql-credentials \
  --from-literal=password=<DB_PASSWORD> \
  -n incidentops

# 4. FluxCD will automatically reconcile:
#    infrastructure → data → apps
#    Monitor with: flux get kustomizations -A
```
