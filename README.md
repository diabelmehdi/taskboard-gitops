# IncidentOps — Real-Time Incident Management Platform

Production-grade incident management deployed on Kubernetes via FluxCD GitOps with Traefik and automated TLS.

## Services

| Service | Stack | Port | Role |
|---------|-------|------|------|
| frontend | HTML/JS + Nginx | 80 | Incident board SPA: drag-and-drop, severity tracking, MTTR, timeline |
| api-gateway | Go 1.22 + PostgreSQL + Redis | 8080 | REST CRUD, auto-migration, rate limiting, pub/sub events |
| task-worker | Node.js 20 + Redis | 8081 | Event processor: SLA tracking, escalation logic, Prometheus metrics |
| notifier | Node.js 20 + ws + Redis | 8082 | WebSocket relay: real-time broadcast to all browsers |

## FluxCD Dependency Chain

```
flux-system → infrastructure (Traefik, cert-manager) → data (Redis, PostgreSQL) → apps
```

## Quick Start

```bash
flux bootstrap gitlab --owner=YOUR_USER --repository=taskboard-gitops --branch=main --path=clusters/production --personal
./build-and-push.sh YOUR_USER
```
