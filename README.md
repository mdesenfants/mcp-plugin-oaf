# mcp-plugin-oaf

1-click Cloudflare Workers plugin for [mcp-core](https://github.com/mdesenfants/mcp-core): **Onions-and-Flagons (OAF)** — an engine-agnostic JSON character sheet and world-entity graph store backed by Cloudflare D1 with JQL querying, atomic JSONPath live-play patching, and BFS/shortest-path graph traversal.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/mdesenfants/mcp-plugin-oaf)

## MCP Tools

- `oaf_upsert` — Create or replace a full JSON character sheet or world entity
- `oaf_get` — Fetch an entity with immediate incoming/outgoing graph edges and optional version history
- `oaf_patch` — Atomic JSONPath edits (`set`, `delete`, `inc`/`dec` with clamps, `push`/`pull`) with audit log
- `oaf_jql` — Jira/SQL-style JSON Query Language (`AND`/`OR`/`NOT`, `CONTAINS`, `IN`, `EXISTS`, `ORDER BY`, `$.json.paths`)
- `oaf_link` — Create or delete typed directed graph edges (`carries`, `member_of`, `located_in`, etc.)
- `oaf_graph` — BFS neighborhood traversal, shortest path, and JQL-filtered triple pattern matching

## Endpoints

| Endpoint | Purpose |
| :--- | :--- |
| `POST /mcp` | MCP JSON-RPC 2.0 endpoint |
| `GET /oaf/view` | Hosted HTML entity registry and sheet viewer |
| `GET /oaf/health` | Service health & D1 counts |
| `GET /.well-known/mcp-plugin.json` | Auto-discovery manifest for `mcp-core` |
| `POST /register` | Explicitly register with `CORE_ROUTER_URL` |
