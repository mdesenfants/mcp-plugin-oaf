# mcp-plugin-oaf

1-click Cloudflare Workers plugin for [mcp-core](https://github.com/mdesenfants/mcp-core): **Onions-and-Flagons (OAF)** — an engine-agnostic JSON character sheet and world-entity graph store backed by Cloudflare D1 with JQL querying, atomic JSONPath live-play patching, and BFS/shortest-path graph traversal.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/mdesenfants/mcp-plugin-oaf)

## Why It Exists (LLM Guardrail)

Ad-hoc JSON edits clobber nested sheets, miss HP clamps, and forget entity links. This plugin enforces atomic JSONPath patches, JQL queries, and versioned history.

## MCP Tools & Examples

- `oaf_upsert` — `{"name":"Aria","kind":"character","system":"dnd5e","sheet":{"hp":{"current":28,"max":28}}}`
- `oaf_get` — `{"id":"aria","include_edges":true}`
- `oaf_patch` — `{"id":"aria","ops":[{"op":"dec","path":"$.hp.current","by":8,"min":0}]}`
- `oaf_jql` — `{"jql":"$.hp.current < 20 ORDER BY $.hp.current ASC"}`
- `oaf_link` — `{"source_id":"aria","relation":"carries","target_id":"lantern"}`
- `oaf_graph` — `{"mode":"shortest_path","start_id":"aria","target_id":"keep"}`

## Endpoints

| Endpoint | Purpose |
| :--- | :--- |
| `POST /mcp` | MCP JSON-RPC 2.0 endpoint |
| `GET /oaf/view` | Hosted HTML entity registry and sheet viewer |
| `GET /oaf/health` | Service health & D1 counts |
| `GET /.well-known/mcp-plugin.json` | Auto-discovery manifest for `mcp-core` |
| `POST /register` | Explicitly register with `CORE_ROUTER_URL` |
