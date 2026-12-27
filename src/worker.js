// ============================================================================
// Feature Worker: mcp-plugin-oaf (Onions-and-Flagons, v1.0.0)
// Generic JSON Character Sheet & World Entity Manager with JQL + Graph Querying
// Backed by Cloudflare D1 (OAF_DB). Engine-agnostic (D&D 5e, PF2e, BitD, Fate,
// GURPS, homebrew, etc.).
// ============================================================================

const SERVICE_INFO = { name: "mcp-plugin-oaf", version: "1.0.0", alias: "Onions-and-Flagons" };

function parsePathTokens(pathStr) {
  let s = String(pathStr || "").trim();
  if (s.startsWith("$.")) s = s.slice(2);
  else if (s.startsWith("$")) s = s.slice(1);
  if (!s) return [];
  const tokens = [];
  let i = 0;
  while (i < s.length) {
    if (s[i] === ".") {
      if (s[i + 1] === ".") { tokens.push({ type: "deep" }); i += 2; continue; }
      i++; continue;
    }
    if (s[i] === "[") {
      const end = s.indexOf("]", i);
      if (end === -1) throw new Error("Unclosed '[' in path: " + pathStr);
      const inner = s.slice(i + 1, end).trim();
      if (inner === "*") tokens.push({ type: "wildcard" });
      else if (/^-?\d+$/.test(inner)) tokens.push({ type: "index", value: Number(inner) });
      else tokens.push({ type: "prop", value: inner.replace(/^['"]|['"]$/g, "") });
      i = end + 1; continue;
    }
    let key = "";
    while (i < s.length && s[i] !== "." && s[i] !== "[") key += s[i++];
    if (key === "*") tokens.push({ type: "wildcard" });
    else if (key) tokens.push({ type: "prop", value: key });
  }
  return tokens;
}

function collectDeep(node, out = []) {
  if (node && typeof node === "object") {
    out.push(node);
    if (Array.isArray(node)) for (const item of node) collectDeep(item, out);
    else for (const v of Object.values(node)) collectDeep(v, out);
  }
  return out;
}

function evalJsonPath(obj, pathStr) {
  const tokens = parsePathTokens(pathStr);
  if (!tokens.length) return { found: true, multi: false, values: [obj] };
  let current = [obj];
  let multi = false;
  for (let idx = 0; idx < tokens.length; idx++) {
    const tok = tokens[idx];
    const next = [];
    if (tok.type === "deep") {
      multi = true;
      for (const item of current) collectDeep(item, next);
    } else if (tok.type === "wildcard") {
      multi = true;
      for (const item of current) {
        if (Array.isArray(item)) next.push(...item);
        else if (item && typeof item === "object") next.push(...Object.values(item));
      }
    } else if (tok.type === "index") {
      for (const item of current) {
        if (Array.isArray(item)) {
          const k = tok.value < 0 ? item.length + tok.value : tok.value;
          if (k >= 0 && k < item.length) next.push(item[k]);
        }
      }
    } else if (tok.type === "prop") {
      for (const item of current) {
        if (item && typeof item === "object" && !Array.isArray(item) && Object.prototype.hasOwnProperty.call(item, tok.value)) {
          next.push(item[tok.value]);
        }
      }
    }
    current = next;
    if (!current.length) break;
  }
  return { found: current.length > 0, multi, values: current };
}

function getEntityField(entity, fieldExpr) {
  const s = String(fieldExpr || "").trim();
  if (s.startsWith("$")) return evalJsonPath(entity.sheet, s);
  const topFields = new Set(["id", "kind", "name", "system", "campaign", "owner", "tags", "version", "created_at", "updated_at"]);
  if (topFields.has(s)) {
    const val = entity[s];
    if (Array.isArray(val)) return { found: true, multi: true, values: val };
    return { found: val !== undefined && val !== null, multi: false, values: [val] };
  }
  return evalJsonPath(entity.sheet, "$." + s);
}

function setByPath(root, pathStr, value) {
  const tokens = parsePathTokens(pathStr);
  if (!tokens.length) throw new Error("Path cannot be empty.");
  let cur = root;
  for (let i = 0; i < tokens.length - 1; i++) {
    const t = tokens[i], nextT = tokens[i + 1];
    const key = t.value;
    if (cur[key] === undefined || cur[key] === null || typeof cur[key] !== "object") {
      cur[key] = nextT.type === "index" ? [] : {};
    }
    cur = cur[key];
  }
  const last = tokens[tokens.length - 1];
  if (last.type === "wildcard" || last.type === "deep") throw new Error("Cannot mutate wildcard/deep path: " + pathStr);
  cur[last.value] = value;
}

function deleteByPath(root, pathStr) {
  const tokens = parsePathTokens(pathStr);
  if (!tokens.length) throw new Error("Path cannot be empty.");
  let cur = root;
  for (let i = 0; i < tokens.length - 1; i++) {
    const k = tokens[i].value;
    if (!cur || typeof cur !== "object" || !(k in cur)) return false;
    cur = cur[k];
  }
  const last = tokens[tokens.length - 1];
  if (Array.isArray(cur) && typeof last.value === "number") {
    cur.splice(last.value, 1);
    return true;
  }
  if (cur && typeof cur === "object" && last.value in cur) {
    delete cur[last.value];
    return true;
  }
  return false;
}

function tokenizeJql(input) {
  const s = String(input || "").trim();
  const tokens = [];
  let i = 0;
  const keywords = new Set(["AND", "OR", "NOT", "IN", "CONTAINS", "EXISTS", "IS", "NULL", "TRUE", "FALSE", "ORDER", "BY", "ASC", "DESC", "LIMIT"]);
  while (i < s.length) {
    const ch = s[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === "(" || ch === ")" || ch === "[" || ch === "]" || ch === ",") {
      tokens.push({ type: "punct", val: ch }); i++; continue;
    }
    const two = s.slice(i, i + 2);
    if (["!=", ">=", "<=", "!~", "=="].includes(two)) {
      tokens.push({ type: "op", val: two === "==" ? "=" : two }); i += 2; continue;
    }
    if (["=", ">", "<", "~"].includes(ch)) {
      tokens.push({ type: "op", val: ch }); i++; continue;
    }
    if (ch === '"' || ch === "'") {
      const q = ch; i++;
      let str = "";
      while (i < s.length && s[i] !== q) {
        if (s[i] === "\\" && i + 1 < s.length) { str += s[i + 1]; i += 2; }
        else str += s[i++];
      }
      if (s[i] !== q) throw new Error("Unterminated string literal in JQL.");
      i++;
      tokens.push({ type: "str", val: str }); continue;
    }
    if (/[0-9]/.test(ch) || (ch === "-" && /[0-9]/.test(s[i + 1] || ""))) {
      let num = s[i++];
      while (i < s.length && /[0-9.]/.test(s[i])) num += s[i++];
      tokens.push({ type: "num", val: Number(num) }); continue;
    }
    if (ch === "$") {
      let path = "$"; i++;
      while (i < s.length && !/[\s(),=!<>~]/.test(s[i])) path += s[i++];
      tokens.push({ type: "path", val: path }); continue;
    }
    if (/[a-zA-Z_]/.test(ch)) {
      let word = "";
      while (i < s.length && /[a-zA-Z0-9_.*\[\]-]/.test(s[i])) word += s[i++];
      const up = word.toUpperCase();
      if (keywords.has(up)) tokens.push({ type: "kw", val: up });
      else tokens.push({ type: "path", val: word });
      continue;
    }
    throw new Error("Unexpected character in JQL: " + ch);
  }
  return tokens;
}

function parseJql(jqlStr) {
  const s = String(jqlStr || "").trim();
  if (!s) return { where: null, orderBy: null, limit: null };
  const tokens = tokenizeJql(s);
  let pos = 0;
  const peek = () => tokens[pos];
  const next = () => tokens[pos++];
  const isKw = (k) => peek()?.type === "kw" && peek().val === k;

  function parseOr() {
    let left = parseAnd();
    while (isKw("OR")) { next(); left = { type: "or", left, right: parseAnd() }; }
    return left;
  }
  function parseAnd() {
    let left = parseNot();
    while (isKw("AND")) { next(); left = { type: "and", left, right: parseNot() }; }
    return left;
  }
  function parseNot() {
    if (isKw("NOT")) { next(); return { type: "not", expr: parseNot() }; }
    return parsePrimary();
  }
  function parsePrimary() {
    if (peek()?.type === "punct" && peek().val === "(") {
      next();
      const expr = parseOr();
      if (next()?.val !== ")") throw new Error("Missing closing ')' in JQL.");
      return expr;
    }
    const lhs = next();
    if (!lhs || lhs.type !== "path") throw new Error("Expected field or $.path in JQL, got: " + JSON.stringify(lhs));

    if (isKw("EXISTS")) { next(); return { type: "pred", op: "EXISTS", lhs: lhs.val }; }
    if (isKw("IS")) {
      next();
      let negated = false;
      if (isKw("NOT")) { negated = true; next(); }
      if (!isKw("NULL")) throw new Error("Expected NULL after IS / IS NOT.");
      next();
      return { type: "pred", op: negated ? "IS_NOT_NULL" : "IS_NULL", lhs: lhs.val };
    }
    const opTok = next();
    if (!opTok) throw new Error("Expected operator after " + lhs.val);
    const op = opTok.val;
    if (!["=", "!=", ">", ">=", "<", "<=", "~", "!~", "CONTAINS", "IN"].includes(op)) {
      throw new Error("Unsupported JQL operator: " + op);
    }
    const rhs = parseValue(op === "IN");
    return { type: "pred", op, lhs: lhs.val, rhs };
  }
  function parseValue(expectList = false) {
    if (expectList || (peek()?.type === "punct" && (peek().val === "[" || peek().val === "("))) {
      const open = next();
      const close = open?.val === "[" ? "]" : ")";
      const list = [];
      if (peek()?.val !== close) {
        list.push(parseScalar());
        while (peek()?.type === "punct" && peek().val === ",") { next(); list.push(parseScalar()); }
      }
      if (next()?.val !== close) throw new Error("Missing closing '" + close + "' in JQL list.");
      return { type: "list", val: list };
    }
    return parseScalar();
  }
  function parseScalar() {
    const t = next();
    if (!t) throw new Error("Unexpected end of JQL expecting value.");
    if (t.type === "str" || t.type === "num") return { type: "lit", val: t.val };
    if (t.type === "kw" && t.val === "TRUE") return { type: "lit", val: true };
    if (t.type === "kw" && t.val === "FALSE") return { type: "lit", val: false };
    if (t.type === "kw" && t.val === "NULL") return { type: "lit", val: null };
    if (t.type === "path") return { type: "ref", val: t.val };
    throw new Error("Invalid value token in JQL: " + JSON.stringify(t));
  }

  let where = null;
  if (!isKw("ORDER") && !isKw("LIMIT")) where = parseOr();

  let orderBy = null;
  if (isKw("ORDER")) {
    next();
    if (!isKw("BY")) throw new Error("Expected BY after ORDER.");
    next();
    const field = next();
    if (!field || field.type !== "path") throw new Error("Expected field/path after ORDER BY.");
    let dir = "ASC";
    if (isKw("ASC") || isKw("DESC")) dir = next().val;
    orderBy = { field: field.val, dir };
  }

  let limit = null;
  if (isKw("LIMIT")) {
    next();
    const n = next();
    if (!n || n.type !== "num") throw new Error("Expected number after LIMIT.");
    limit = Math.max(1, Math.min(200, Math.floor(n.val)));
  }

  if (pos < tokens.length) throw new Error("Unexpected trailing JQL token: " + JSON.stringify(tokens[pos]));
  return { where, orderBy, limit };
}

function compareScalar(a, op, b) {
  if (op === "=") return a === b || (typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase());
  if (op === "!=") return !compareScalar(a, "=", b);
  if (op === ">") return typeof a === "number" && typeof b === "number" && a > b;
  if (op === ">=") return typeof a === "number" && typeof b === "number" && a >= b;
  if (op === "<") return typeof a === "number" && typeof b === "number" && a < b;
  if (op === "<=") return typeof a === "number" && typeof b === "number" && a <= b;
  if (op === "~" || op === "CONTAINS") {
    if (a === null || a === undefined || b === null || b === undefined) return false;
    return String(a).toLowerCase().includes(String(b).toLowerCase());
  }
  if (op === "!~") return !compareScalar(a, "~", b);
  return false;
}

function evalJqlNode(node, entity) {
  if (!node) return true;
  if (node.type === "and") return evalJqlNode(node.left, entity) && evalJqlNode(node.right, entity);
  if (node.type === "or") return evalJqlNode(node.left, entity) || evalJqlNode(node.right, entity);
  if (node.type === "not") return !evalJqlNode(node.expr, entity);
  if (node.type === "pred") {
    const res = getEntityField(entity, node.lhs);
    if (node.op === "EXISTS") return res.found && res.values.some((v) => v !== undefined);
    if (node.op === "IS_NULL") return !res.found || res.values.every((v) => v === null || v === undefined);
    if (node.op === "IS_NOT_NULL") return res.found && res.values.some((v) => v !== null && v !== undefined);
    if (!res.found) return node.op === "!=" || node.op === "!~";

    const lhsVals = [];
    for (const v of res.values) {
      if (Array.isArray(v)) lhsVals.push(...v);
      else lhsVals.push(v);
    }

    if (node.op === "IN") {
      const targetSet = node.rhs.val.map((x) => (x.type === "ref" ? getEntityField(entity, x.val).values[0] : x.val));
      return lhsVals.some((lv) => targetSet.some((tv) => compareScalar(lv, "=", tv)));
    }
    const rhsVal = node.rhs.type === "ref" ? getEntityField(entity, node.rhs.val).values[0] : node.rhs.val;
    if (node.op === "!=" || node.op === "!~") {
      return lhsVals.every((lv) => compareScalar(lv, node.op, rhsVal));
    }
    return lhsVals.some((lv) => compareScalar(lv, node.op, rhsVal));
  }
  return false;
}

function hydrateEntity(row) {
  if (!row) return null;
  let tags = [], sheet = {};
  try { tags = JSON.parse(row.tags || "[]"); } catch {}
  try { sheet = JSON.parse(row.sheet || "{}"); } catch {}
  return {
    id: row.id, kind: row.kind, name: row.name, system: row.system,
    campaign: row.campaign, owner: row.owner, tags, sheet,
    version: row.version, created_at: row.created_at, updated_at: row.updated_at,
  };
}

function hydrateEdge(row) {
  let properties = {};
  try { properties = JSON.parse(row.properties || "{}"); } catch {}
  return {
    id: row.id, source_id: row.source_id, relation: row.relation, target_id: row.target_id,
    campaign: row.campaign, weight: row.weight, properties, created_at: row.created_at, updated_at: row.updated_at,
  };
}

function slugify(text) {
  return String(text || "entity").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48) || "entity";
}

async function loadEntities(env, { campaign, system, kind } = {}) {
  const conds = [], params = [];
  if (campaign) { conds.push("campaign = ?"); params.push(campaign); }
  if (system) { conds.push("system = ?"); params.push(system); }
  if (kind) { conds.push("kind = ?"); params.push(kind); }
  const sql = "SELECT * FROM oaf_entities" + (conds.length ? " WHERE " + conds.join(" AND ") : "") + " ORDER BY updated_at DESC LIMIT 500";
  const res = await env.OAF_DB.prepare(sql).bind(...params).all();
  return (res.results || []).map(hydrateEntity);
}

async function handleUpsert(env, args, originUrl) {
  if (!args?.name && !args?.id) throw new Error("Provide at least name (and optionally id).");
  const now = new Date().toISOString();
  const id = args.id ? slugify(args.id) : slugify(args.name);
  const existingRow = await env.OAF_DB.prepare("SELECT * FROM oaf_entities WHERE id = ?").bind(id).first();
  const existing = hydrateEntity(existingRow);

  const kind = String(args.kind || existing?.kind || "character");
  const name = String(args.name || existing?.name || id);
  const system = String(args.system || existing?.system || "generic");
  const campaign = String(args.campaign || existing?.campaign || "default");
  const owner = args.owner !== undefined ? String(args.owner) : (existing?.owner || "");
  const tags = Array.isArray(args.tags) ? args.tags.map(String) : (existing?.tags || []);
  const sheet = args.sheet && typeof args.sheet === "object" ? args.sheet : (existing?.sheet || {});
  const version = existing ? existing.version + 1 : 1;
  const createdAt = existing?.created_at || now;

  await env.OAF_DB.prepare(
    "INSERT INTO oaf_entities (id, kind, name, system, campaign, owner, tags, sheet, version, created_at, updated_at) " +
    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
    "ON CONFLICT(id) DO UPDATE SET kind=excluded.kind, name=excluded.name, system=excluded.system, campaign=excluded.campaign, " +
    "owner=excluded.owner, tags=excluded.tags, sheet=excluded.sheet, version=excluded.version, updated_at=excluded.updated_at"
  ).bind(id, kind, name, system, campaign, owner, JSON.stringify(tags), JSON.stringify(sheet), version, createdAt, now).run();

  await env.OAF_DB.prepare(
    "INSERT INTO oaf_history (entity_id, version, summary, ops, created_at) VALUES (?, ?, ?, ?, ?)"
  ).bind(id, version, existing ? "upsert (replaced)" : "created", JSON.stringify({ op: "upsert" }), now).run();

  return {
    status: existing ? "updated" : "created",
    id,
    version,
    view_url: originUrl + "/oaf/view/" + encodeURIComponent(id),
    entity: { id, kind, name, system, campaign, owner, tags, sheet, version, created_at: createdAt, updated_at: now },
  };
}

async function handleGet(env, args, originUrl) {
  if (!args?.id) throw new Error("Missing required parameter: id");
  const row = await env.OAF_DB.prepare("SELECT * FROM oaf_entities WHERE id = ?").bind(args.id).first();
  if (!row) throw new Error("Entity not found: " + args.id);
  const entity = hydrateEntity(row);
  const out = { entity, view_url: originUrl + "/oaf/view/" + encodeURIComponent(entity.id) };

  if (args.include_edges !== false) {
    const outEdges = await env.OAF_DB.prepare("SELECT * FROM oaf_edges WHERE source_id = ?").bind(entity.id).all();
    const inEdges = await env.OAF_DB.prepare("SELECT * FROM oaf_edges WHERE target_id = ?").bind(entity.id).all();
    out.edges = {
      outgoing: (outEdges.results || []).map(hydrateEdge),
      incoming: (inEdges.results || []).map(hydrateEdge),
    };
  }
  if (args.include_history) {
    const hist = await env.OAF_DB.prepare("SELECT version, summary, ops, created_at FROM oaf_history WHERE entity_id = ? ORDER BY version DESC LIMIT 10").bind(entity.id).all();
    out.history = (hist.results || []).map((h) => ({ ...h, ops: JSON.parse(h.ops || "{}") }));
  }
  return out;
}

async function handlePatch(env, args, originUrl) {
  if (!args?.id) throw new Error("Missing required parameter: id");
  if (!Array.isArray(args.ops) || !args.ops.length) throw new Error("Provide a non-empty ops array.");
  const row = await env.OAF_DB.prepare("SELECT * FROM oaf_entities WHERE id = ?").bind(args.id).first();
  if (!row) throw new Error("Entity not found: " + args.id);
  const entity = hydrateEntity(row);

  for (const op of args.ops) {
    const action = String(op.op || "set").toLowerCase();
    const path = String(op.path || "");
    if (!path) throw new Error("Each op requires a path.");
    if (path === "name") { entity.name = String(op.value); continue; }
    if (path === "campaign") { entity.campaign = String(op.value); continue; }
    if (path === "owner") { entity.owner = String(op.value); continue; }
    if (path === "system") { entity.system = String(op.value); continue; }
    if (path === "kind") { entity.kind = String(op.value); continue; }
    if (path === "tags") {
      if (action === "push") { if (!entity.tags.includes(String(op.value))) entity.tags.push(String(op.value)); }
      else if (action === "pull") { entity.tags = entity.tags.filter((t) => t !== String(op.value)); }
      else if (action === "set" && Array.isArray(op.value)) { entity.tags = op.value.map(String); }
      continue;
    }

    if (action === "set") {
      setByPath(entity.sheet, path, op.value);
    } else if (action === "delete") {
      deleteByPath(entity.sheet, path);
    } else if (action === "inc" || action === "dec") {
      const curRes = evalJsonPath(entity.sheet, path);
      const curVal = Number(curRes.found ? curRes.values[0] : 0);
      const delta = Number(op.by ?? op.value ?? 1) * (action === "dec" ? -1 : 1);
      if (!Number.isFinite(curVal) || !Number.isFinite(delta)) throw new Error("Non-numeric inc/dec at " + path);
      let nextVal = curVal + delta;
      if (op.min !== undefined) nextVal = Math.max(Number(op.min), nextVal);
      if (op.max !== undefined) nextVal = Math.min(Number(op.max), nextVal);
      setByPath(entity.sheet, path, Number(nextVal.toFixed(6)));
    } else if (action === "push") {
      const curRes = evalJsonPath(entity.sheet, path);
      const arr = curRes.found && Array.isArray(curRes.values[0]) ? [...curRes.values[0]] : [];
      arr.push(op.value);
      setByPath(entity.sheet, path, arr);
    } else if (action === "pull") {
      const curRes = evalJsonPath(entity.sheet, path);
      if (curRes.found && Array.isArray(curRes.values[0])) {
        const filtered = curRes.values[0].filter((item) => {
          if (op.match && typeof op.match === "object" && item && typeof item === "object") {
            return !Object.entries(op.match).every(([k, v]) => item[k] === v);
          }
          return item !== op.value;
        });
        setByPath(entity.sheet, path, filtered);
      }
    } else {
      throw new Error("Unsupported patch op: " + action);
    }
  }

  const now = new Date().toISOString();
  const nextVer = entity.version + 1;
  await env.OAF_DB.prepare(
    "UPDATE oaf_entities SET kind=?, name=?, system=?, campaign=?, owner=?, tags=?, sheet=?, version=?, updated_at=? WHERE id=?"
  ).bind(entity.kind, entity.name, entity.system, entity.campaign, entity.owner, JSON.stringify(entity.tags), JSON.stringify(entity.sheet), nextVer, now, entity.id).run();

  await env.OAF_DB.prepare(
    "INSERT INTO oaf_history (entity_id, version, summary, ops, created_at) VALUES (?, ?, ?, ?, ?)"
  ).bind(entity.id, nextVer, String(args.summary || "patch (" + args.ops.length + " ops)"), JSON.stringify(args.ops), now).run();

  entity.version = nextVer;
  entity.updated_at = now;
  return { status: "patched", id: entity.id, version: nextVer, view_url: originUrl + "/oaf/view/" + encodeURIComponent(entity.id), entity };
}

async function handleJql(env, args, originUrl) {
  const parsed = parseJql(args.jql || "");
  const all = await loadEntities(env, { campaign: args.campaign, system: args.system, kind: args.kind });
  let matched = all.filter((e) => evalJqlNode(parsed.where, e));

  if (parsed.orderBy) {
    const { field, dir } = parsed.orderBy;
    const mult = dir === "DESC" ? -1 : 1;
    matched.sort((a, b) => {
      const va = getEntityField(a, field).values[0];
      const vb = getEntityField(b, field).values[0];
      if (va === vb) return 0;
      if (va === undefined || va === null) return 1;
      if (vb === undefined || vb === null) return -1;
      return (typeof va === "number" && typeof vb === "number" ? va - vb : String(va).localeCompare(String(vb))) * mult;
    });
  }

  const limit = parsed.limit || Math.min(100, Math.max(1, Number(args.limit) || 50));
  const totalMatched = matched.length;
  matched = matched.slice(0, limit);

  const select = Array.isArray(args.select) && args.select.length ? args.select : null;
  const rows = matched.map((e) => {
    if (!select) {
      return {
        id: e.id, kind: e.kind, name: e.name, system: e.system, campaign: e.campaign,
        owner: e.owner, tags: e.tags, version: e.version,
        view_url: originUrl + "/oaf/view/" + encodeURIComponent(e.id),
        ...(args.include_sheet !== false ? { sheet: e.sheet } : {}),
      };
    }
    const proj = { id: e.id, name: e.name };
    for (const path of select) {
      const r = getEntityField(e, path);
      proj[path] = !r.found ? null : (r.multi ? r.values : r.values[0]);
    }
    return proj;
  });

  return { jql: args.jql || "", total_matched: totalMatched, returned: rows.length, results: rows };
}

async function handleLink(env, args) {
  const action = String(args.action || "upsert").toLowerCase();
  if (!args.source_id || !args.relation || !args.target_id) {
    throw new Error("oaf_link requires source_id, relation, and target_id.");
  }
  if (action === "delete") {
    const r = await env.OAF_DB.prepare(
      "DELETE FROM oaf_edges WHERE source_id = ? AND relation = ? AND target_id = ?"
    ).bind(args.source_id, args.relation, args.target_id).run();
    return { status: "deleted", changes: r.meta?.changes || 0 };
  }
  const now = new Date().toISOString();
  const campaign = String(args.campaign || "default");
  const weight = Number.isFinite(Number(args.weight)) ? Number(args.weight) : 1.0;
  const props = JSON.stringify(args.properties && typeof args.properties === "object" ? args.properties : {});
  await env.OAF_DB.prepare(
    "INSERT INTO oaf_edges (source_id, relation, target_id, campaign, weight, properties, created_at, updated_at) " +
    "VALUES (?, ?, ?, ?, ?, ?, ?, ?) " +
    "ON CONFLICT(source_id, relation, target_id) DO UPDATE SET campaign=excluded.campaign, weight=excluded.weight, properties=excluded.properties, updated_at=excluded.updated_at"
  ).bind(args.source_id, args.relation, args.target_id, campaign, weight, props, now, now).run();
  return { status: "linked", edge: { source_id: args.source_id, relation: args.relation, target_id: args.target_id, campaign, weight, properties: JSON.parse(props) } };
}

async function handleGraph(env, args) {
  const mode = String(args.mode || "traverse").toLowerCase();
  const edgeSql = args.campaign ? "SELECT * FROM oaf_edges WHERE campaign = ?" : "SELECT * FROM oaf_edges";
  const edgeRes = args.campaign
    ? await env.OAF_DB.prepare(edgeSql).bind(args.campaign).all()
    : await env.OAF_DB.prepare(edgeSql).all();
  let edges = (edgeRes.results || []).map(hydrateEdge);

  if (Array.isArray(args.relations) && args.relations.length) {
    const relSet = new Set(args.relations.map((r) => String(r).toLowerCase()));
    edges = edges.filter((e) => relSet.has(e.relation.toLowerCase()));
  }

  const entities = await loadEntities(env, args.campaign ? { campaign: args.campaign } : {});
  const entityMap = new Map(entities.map((e) => [e.id, e]));
  const nodeSummary = (id) => {
    const e = entityMap.get(id);
    return e ? { id: e.id, name: e.name, kind: e.kind, system: e.system, campaign: e.campaign, tags: e.tags } : { id, missing: true };
  };

  if (mode === "match") {
    const srcAst = args.source_jql ? parseJql(args.source_jql).where : null;
    const tgtAst = args.target_jql ? parseJql(args.target_jql).where : null;
    const relFilter = args.relation ? String(args.relation).toLowerCase() : null;
    const matches = [];
    for (const edge of edges) {
      if (relFilter && edge.relation.toLowerCase() !== relFilter) continue;
      const src = entityMap.get(edge.source_id);
      const tgt = entityMap.get(edge.target_id);
      if (srcAst && (!src || !evalJqlNode(srcAst, src))) continue;
      if (tgtAst && (!tgt || !evalJqlNode(tgtAst, tgt))) continue;
      matches.push({ source: nodeSummary(edge.source_id), edge, target: nodeSummary(edge.target_id) });
    }
    return { mode: "match", count: matches.length, matches: matches.slice(0, 100) };
  }

  const direction = String(args.direction || "both").toLowerCase();
  const adj = new Map();
  const addAdj = (u, v, edge, dir) => {
    if (!adj.has(u)) adj.set(u, []);
    adj.get(u).push({ next: v, edge, dir });
  };
  for (const e of edges) {
    if (direction === "out" || direction === "both") addAdj(e.source_id, e.target_id, e, "out");
    if (direction === "in" || direction === "both") addAdj(e.target_id, e.source_id, e, "in");
  }

  if (mode === "shortest_path") {
    if (!args.start_id || !args.target_id) throw new Error("shortest_path requires start_id and target_id.");
    if (args.start_id === args.target_id) return { mode: "shortest_path", found: true, hops: 0, path: [nodeSummary(args.start_id)], edges: [] };
    const visited = new Set([args.start_id]);
    const queue = [{ id: args.start_id, nodes: [args.start_id], edges: [] }];
    while (queue.length) {
      const cur = queue.shift();
      for (const step of adj.get(cur.id) || []) {
        if (visited.has(step.next)) continue;
        const nextNodes = [...cur.nodes, step.next];
        const nextEdges = [...cur.edges, { ...step.edge, traversed: step.dir }];
        if (step.next === args.target_id) {
          return { mode: "shortest_path", found: true, hops: nextEdges.length, path: nextNodes.map(nodeSummary), edges: nextEdges };
        }
        visited.add(step.next);
        queue.push({ id: step.next, nodes: nextNodes, edges: nextEdges });
      }
    }
    return { mode: "shortest_path", found: false, start_id: args.start_id, target_id: args.target_id };
  }

  if (!args.start_id) throw new Error("traverse requires start_id.");
  const maxDepth = Math.min(6, Math.max(1, Number(args.max_depth) || 2));
  const nodeAst = args.node_jql ? parseJql(args.node_jql).where : null;
  const visited = new Map([[args.start_id, 0]]);
  const queue = [{ id: args.start_id, depth: 0 }];
  const foundEdges = [];
  const edgeSeen = new Set();

  while (queue.length) {
    const cur = queue.shift();
    if (cur.depth >= maxDepth) continue;
    for (const step of adj.get(cur.id) || []) {
      const ek = step.edge.source_id + "|" + step.edge.relation + "|" + step.edge.target_id;
      if (!edgeSeen.has(ek)) { edgeSeen.add(ek); foundEdges.push(step.edge); }
      if (!visited.has(step.next)) {
        visited.set(step.next, cur.depth + 1);
        queue.push({ id: step.next, depth: cur.depth + 1 });
      }
    }
  }

  const nodes = [];
  for (const [id, depth] of visited.entries()) {
    const ent = entityMap.get(id);
    if (depth > 0 && nodeAst && (!ent || !evalJqlNode(nodeAst, ent))) continue;
    nodes.push({ depth, ...nodeSummary(id) });
  }
  return { mode: "traverse", start_id: args.start_id, max_depth: maxDepth, direction, node_count: nodes.length, edge_count: foundEdges.length, nodes, edges: foundEdges };
}

const esc = (s = "") => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function renderIndexHtml(entities) {
  const rows = entities.map((e) =>
    '<tr><td><a href="/oaf/view/' + encodeURIComponent(e.id) + '">' + esc(e.name) + '</a></td>' +
    '<td>' + esc(e.kind) + '</td><td>' + esc(e.system) + '</td><td>' + esc(e.campaign) + '</td>' +
    '<td>v' + e.version + '</td><td>' + esc(e.tags.join(", ")) + '</td></tr>'
  ).join("");
  return [
    '<!doctype html><html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" />',
    '<title>OAF · Onions-and-Flagons Registry</title><style>',
    'body{margin:0;padding:1.5rem;font-family:system-ui,-apple-system,sans-serif;background:#0f172a;color:#f8fafc;}',
    'h1{margin:0 0 .35rem;font-size:1.35rem;}.sub{color:#94a3b8;margin:0 0 1.25rem;font-size:.9rem;}',
    'table{width:100%;border-collapse:collapse;background:#1e293b;border-radius:12px;overflow:hidden;}',
    'th,td{text-align:left;padding:.7rem .9rem;border-bottom:1px solid #334155;font-size:.9rem;}',
    'th{background:#0b1220;color:#94a3b8;font-weight:600;}a{color:#38bdf8;text-decoration:none;font-weight:600;}',
    '</style></head><body><h1>OAF · Onions-and-Flagons</h1>',
    '<p class="sub">' + entities.length + ' stored entities across all campaigns &amp; game engines</p>',
    entities.length
      ? '<table><thead><tr><th>Name</th><th>Kind</th><th>System</th><th>Campaign</th><th>Ver</th><th>Tags</th></tr></thead><tbody>' + rows + '</tbody></table>'
      : '<p>No character sheets stored yet. Use <code>oaf_upsert</code> from your MCP client to add your first entity.</p>',
    '</body></html>',
  ].join("\n");
}

function renderEntityHtml(entity, outEdges, inEdges, history) {
  const edgeItem = (e, dir) => {
    const other = dir === "out" ? e.target_id : e.source_id;
    const arrow = dir === "out" ? "→" : "←";
    return '<li><code>' + esc(e.relation) + '</code> ' + arrow + ' <a href="/oaf/view/' + encodeURIComponent(other) + '">' + esc(other) + '</a> <span class="muted">' + esc(JSON.stringify(e.properties)) + '</span></li>';
  };
  const histItems = history.map((h) => '<li><strong>v' + h.version + '</strong> · ' + esc(h.summary) + ' <span class="muted">(' + esc(h.created_at) + ')</span></li>').join("");
  return [
    '<!doctype html><html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" />',
    '<title>' + esc(entity.name) + ' · OAF</title><style>',
    'body{margin:0;padding:1.5rem;font-family:system-ui,-apple-system,sans-serif;background:#0f172a;color:#f8fafc;max-width:960px;margin-inline:auto;}',
    'a{color:#38bdf8;text-decoration:none;}.top{display:flex;justify-content:space-between;align-items:baseline;flex-wrap:wrap;gap:.5rem;margin-bottom:1rem;}',
    'h1{margin:0;font-size:1.45rem;}.meta{color:#94a3b8;font-size:.88rem;margin-bottom:1rem;}',
    '.card{background:#1e293b;border-radius:12px;padding:1rem 1.25rem;margin-bottom:1rem;}',
    'h2{margin:0 0 .6rem;font-size:1rem;color:#cbd5e1;}pre{margin:0;overflow:auto;background:#0b1220;padding:1rem;border-radius:8px;font-size:.86rem;line-height:1.45;color:#e2e8f0;}',
    'ul{margin:0;padding-left:1.2rem;}li{margin:.3rem 0;font-size:.9rem;}.muted{color:#94a3b8;font-size:.82rem;}',
    '</style></head><body>',
    '<div class="top"><h1>' + esc(entity.name) + '</h1><a href="/oaf/view">← All OAF Entities</a></div>',
    '<div class="meta">ID: <code>' + esc(entity.id) + '</code> · Kind: <strong>' + esc(entity.kind) + '</strong> · System: <strong>' + esc(entity.system) + '</strong> · Campaign: <strong>' + esc(entity.campaign) + '</strong> · v' + entity.version + ' · Tags: ' + esc(entity.tags.join(", ") || "none") + '</div>',
    '<div class="card"><h2>Character / Entity Sheet (JSON)</h2><pre>' + esc(JSON.stringify(entity.sheet, null, 2)) + '</pre></div>',
    '<div class="card"><h2>Graph Connections (' + (outEdges.length + inEdges.length) + ')</h2><ul>' +
      (outEdges.map((e) => edgeItem(e, "out")).join("") + inEdges.map((e) => edgeItem(e, "in")).join("") || '<li class="muted">No edges linked yet.</li>') +
    '</ul></div>',
    '<div class="card"><h2>Recent History</h2><ul>' + (histItems || '<li class="muted">No history.</li>') + '</ul></div>',
    '</body></html>',
  ].join("\n");
}

const TOOLS = {
  oaf_upsert: {
    definition: {
      name: "oaf_upsert",
      description: "[OAF / Onions-and-Flagons] Create or replace an engine-agnostic JSON character sheet or world entity (character, npc, item, faction, location, quest, spell) in D1.",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", description: "Optional stable slug ID (auto-generated from name if omitted)." },
          name: { type: "string", description: "Display name of the character or entity." },
          kind: { type: "string", default: "character", description: "Entity type: character, npc, item, faction, location, quest, spell, etc." },
          system: { type: "string", default: "generic", description: "Game engine/ruleset (e.g. dnd5e, pf2e, bitd, fate, gurps, generic)." },
          campaign: { type: "string", default: "default", description: "Campaign or world namespace." },
          owner: { type: "string", description: "Player or GM owner." },
          tags: { type: "array", items: { type: "string" }, description: "Freeform tags for quick filtering." },
          sheet: { type: "object", description: "Arbitrary nested JSON character sheet or entity payload." },
        },
        required: ["name", "sheet"],
      },
    },
    handler: (env, args, originUrl) => handleUpsert(env, args, originUrl),
  },
  oaf_get: {
    definition: {
      name: "oaf_get",
      description: "[OAF / Onions-and-Flagons] Fetch a character sheet or entity by ID, including its immediate incoming/outgoing graph edges and optional version history.",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string" },
          include_edges: { type: "boolean", default: true },
          include_history: { type: "boolean", default: false },
        },
        required: ["id"],
      },
    },
    handler: (env, args, originUrl) => handleGet(env, args, originUrl),
  },
  oaf_patch: {
    definition: {
      name: "oaf_patch",
      description: "[OAF / Onions-and-Flagons] Apply atomic JSON-path updates to an entity sheet (set, delete, inc, dec, push, pull) with automatic version bump and audit log.",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string" },
          summary: { type: "string", description: "Short changelog note (e.g. Took 8 fire damage)." },
          ops: {
            type: "array",
            items: {
              type: "object",
              properties: {
                op: { type: "string", enum: ["set", "delete", "inc", "dec", "push", "pull"] },
                path: { type: "string", description: "JSONPath in sheet (e.g. $.hp.current, $.inventory) or top-level field (tags, name)." },
                value: {},
                by: { type: "number", description: "Delta amount for inc/dec." },
                min: { type: "number", description: "Optional lower clamp for inc/dec." },
                max: { type: "number", description: "Optional upper clamp for inc/dec." },
                match: { type: "object", description: "Optional key/value filter for pull on arrays of objects." },
              },
              required: ["op", "path"],
            },
          },
        },
        required: ["id", "ops"],
      },
    },
    handler: (env, args, originUrl) => handlePatch(env, args, originUrl),
  },
  oaf_jql: {
    definition: {
      name: "oaf_jql",
      description: "[OAF / Onions-and-Flagons] Query character sheets and entities across any game engine using JQL (e.g. system = 'dnd5e' AND $.level >= 5 AND $.inventory[*].name ~ 'sword' ORDER BY $.level DESC) with optional JSONPath field projection.",
      inputSchema: {
        type: "object",
        properties: {
          jql: { type: "string", description: "JQL filter string supporting AND/OR/NOT, =, !=, >, >=, <, <=, ~, !~, CONTAINS, IN, EXISTS, IS NULL, ORDER BY, LIMIT, and $.json.paths (including [*] and $..)." },
          select: { type: "array", items: { type: "string" }, description: "Optional list of fields/JSONPaths to project instead of full sheets." },
          campaign: { type: "string" },
          system: { type: "string" },
          kind: { type: "string" },
          include_sheet: { type: "boolean", default: true },
          limit: { type: "number", default: 50 },
        },
      },
    },
    handler: (env, args, originUrl) => handleJql(env, args, originUrl),
  },
  oaf_link: {
    definition: {
      name: "oaf_link",
      description: "[OAF / Onions-and-Flagons] Create, update, or delete a typed directed graph edge between two entities (e.g. carries, member_of, located_in, allied_with, knows_spell).",
      inputSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["upsert", "delete"], default: "upsert" },
          source_id: { type: "string" },
          relation: { type: "string" },
          target_id: { type: "string" },
          campaign: { type: "string", default: "default" },
          weight: { type: "number", default: 1 },
          properties: { type: "object", description: "Optional JSON metadata on the edge (e.g. { equipped: true, qty: 2 })." },
        },
        required: ["source_id", "relation", "target_id"],
      },
    },
    handler: (env, args) => handleLink(env, args),
  },
  oaf_graph: {
    definition: {
      name: "oaf_graph",
      description: "[OAF / Onions-and-Flagons] Run graph queries over OAF entities and edges: BFS neighborhood traversal (traverse), shortest path between two entities (shortest_path), or JQL-filtered triple pattern matching (match).",
      inputSchema: {
        type: "object",
        properties: {
          mode: { type: "string", enum: ["traverse", "shortest_path", "match"], default: "traverse" },
          start_id: { type: "string", description: "Starting entity ID (traverse / shortest_path)." },
          target_id: { type: "string", description: "Target entity ID (shortest_path)." },
          direction: { type: "string", enum: ["out", "in", "both"], default: "both" },
          max_depth: { type: "number", default: 2, description: "Max BFS hops 1-6 (traverse)." },
          relations: { type: "array", items: { type: "string" }, description: "Optional whitelist of edge relation types." },
          relation: { type: "string", description: "Single relation filter (match)." },
          node_jql: { type: "string", description: "Optional JQL filter on reached nodes (traverse)." },
          source_jql: { type: "string", description: "Optional JQL filter on source node (match)." },
          target_jql: { type: "string", description: "Optional JQL filter on target node (match)." },
          campaign: { type: "string" },
        },
      },
    },
    handler: (env, args) => handleGraph(env, args),
  },
};

const jsonRpc = (id, body) => new Response(JSON.stringify({ jsonrpc: "2.0", id, ...body }), {
  headers: { "Content-Type": "application/json", "X-MCP-Route": "mcp-plugin-oaf" },
});

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;
    const publicOrigin = request.headers.get("X-Forwarded-Origin") || url.origin;

    if (pathname === "/health" || pathname === "/oaf/health") {
      const eCount = await env.OAF_DB.prepare("SELECT COUNT(*) as c FROM oaf_entities").first();
      const gCount = await env.OAF_DB.prepare("SELECT COUNT(*) as c FROM oaf_edges").first();
      return new Response(JSON.stringify({
        status: "ok",
        service: SERVICE_INFO,
        tools: Object.keys(TOOLS),
        counts: { entities: eCount?.c || 0, edges: gCount?.c || 0 },
      }, null, 2), { headers: { "Content-Type": "application/json" } });
    }

    if (pathname === "/" || pathname === "/oaf/view" || pathname === "/oaf/view/") {
      const entities = await loadEntities(env);
      return new Response(renderIndexHtml(entities), { headers: { "Content-Type": "text/html; charset=utf-8" } });
    }

    const viewMatch = pathname.match(/^\/oaf\/view\/([^/]+)\/?$/);
    if (viewMatch && request.method === "GET") {
      const id = decodeURIComponent(viewMatch[1]);
      const row = await env.OAF_DB.prepare("SELECT * FROM oaf_entities WHERE id = ?").bind(id).first();
      if (!row) return new Response("Entity not found: " + id, { status: 404 });
      const entity = hydrateEntity(row);
      const outEdges = ((await env.OAF_DB.prepare("SELECT * FROM oaf_edges WHERE source_id = ?").bind(id).all()).results || []).map(hydrateEdge);
      const inEdges = ((await env.OAF_DB.prepare("SELECT * FROM oaf_edges WHERE target_id = ?").bind(id).all()).results || []).map(hydrateEdge);
      const history = ((await env.OAF_DB.prepare("SELECT version, summary, created_at FROM oaf_history WHERE entity_id = ? ORDER BY version DESC LIMIT 10").bind(id).all()).results || []);
      return new Response(renderEntityHtml(entity, outEdges, inEdges, history), { headers: { "Content-Type": "text/html; charset=utf-8" } });
    }

    if (pathname === "/mcp" && request.method === "POST") {
      let rpc;
      try { rpc = await request.json(); } catch { return jsonRpc(null, { error: { code: -32700, message: "Invalid JSON" } }); }
      const { id, method, params } = rpc;
      if (method === "ping") return jsonRpc(id, { result: {} });
      if (method === "initialize") {
        return jsonRpc(id, { result: { protocolVersion: params?.protocolVersion || "2025-03-26", capabilities: { tools: {} }, serverInfo: SERVICE_INFO } });
      }
      if (method === "tools/list") return jsonRpc(id, { result: { tools: Object.values(TOOLS).map((t) => t.definition) } });
      if (method === "tools/call") {
        const tool = TOOLS[params?.name];
        if (!tool) return jsonRpc(id, { error: { code: -32601, message: "Unknown OAF tool: " + params?.name } });
        try {
          const data = await tool.handler(env, params?.arguments || {}, publicOrigin);
          return jsonRpc(id, { result: { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] } });
        } catch (err) {
          return jsonRpc(id, { result: { isError: true, content: [{ type: "text", text: err.message }] } });
        }
      }
      return jsonRpc(id, { error: { code: -32601, message: "Unsupported method: " + method } });
    }

    return new Response("Not Found", { status: 404 });
  },
};
