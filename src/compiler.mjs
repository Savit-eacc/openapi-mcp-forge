/**
 * OpenAPI-MCP-Forge v2.0 Core Compiler
 * Pure zero-dependency ES module (works identically in Node 20+ and modern browsers).
 * - Parses OpenAPI 3.0/3.1 (and basic Swagger 2.0) in JSON OR YAML
 * - Deep cycle-safe $ref, allOf, oneOf/anyOf, nested object & typed array schema resolver
 * - Deterministic 0 to 100 Agent-Readiness Audit + Markdown PR report
 * - LLM prompt token estimator
 * - Dual-transport TypeScript MCP server emitter (stdio + Streamable HTTP)
 *   with retries, timeouts, Basic/Bearer/OAuth2/API-key (header or query) auth,
 *   modern tool annotations, and LLM-recoverable isError responses
 * - Interactive dry-run simulator (tools/list schema, tools/call JSON-RPC 2.0, curl)
 * - 11-file production .zip export (Dockerfile, CI workflow, VS Code/Cursor/Claude configs)
 */

const HTTP_METHODS = ["get", "post", "put", "patch", "delete", "head", "options"];

/* ---------------- Pure-JS Zero-Dependency YAML Subset Parser ---------------- */

function parseYamlScalar(raw) {
  const s = raw.trim();
  if (s === "" || s === "null" || s === "~") return null;
  if (s === "true") return true;
  if (s === "false") return false;
  if (/^-?\d+$/.test(s)) return Number(s);
  if (/^-?\d+\.\d+$/.test(s)) return Number(s);
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1).replace(/\\"/g, '"').replace(/''/g, "'");
  }
  if (s.startsWith("[") && s.endsWith("]")) {
    const inner = s.slice(1, -1).trim();
    if (!inner) return [];
    return inner.split(",").map((part) => parseYamlScalar(part));
  }
  if (s.startsWith("{") && s.endsWith("}")) {
    const inner = s.slice(1, -1).trim();
    if (!inner) return {};
    const obj = {};
    for (const pair of inner.split(",")) {
      const idx = pair.indexOf(":");
      if (idx > -1) {
        const k = pair.slice(0, idx).trim().replace(/^["']|["']$/g, "");
        const v = pair.slice(idx + 1).trim();
        obj[k] = parseYamlScalar(v);
      }
    }
    return obj;
  }
  return s;
}

function stripYamlComment(line) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle && line[i - 1] !== "\\") inDouble = !inDouble;
    else if (ch === "#" && !inSingle && !inDouble && (i === 0 || line[i - 1] === " " || line[i - 1] === "\t")) {
      return line.slice(0, i);
    }
  }
  return line;
}

export function parseYaml(input) {
  const rawLines = String(input || "").replace(/\r\n/g, "\n").split("\n");
  const lines = [];
  for (const rl of rawLines) {
    const clean = stripYamlComment(rl);
    if (!clean.trim()) continue;
    const indent = clean.match(/^[ ]*/)[0].length;
    lines.push({ indent, text: clean.trim() });
  }
  if (!lines.length) throw new Error("Empty YAML input.");

  let pos = 0;

  function parseBlock() {
    if (pos >= lines.length) return null;
    if (lines[pos].text.startsWith("- ") || lines[pos].text === "-") {
      return parseSeq(lines[pos].indent);
    }
    return parseMap(lines[pos].indent);
  }

  function parseSeq(seqIndent) {
    const arr = [];
    while (pos < lines.length && lines[pos].indent === seqIndent && (lines[pos].text.startsWith("- ") || lines[pos].text === "-")) {
      const rest = lines[pos].text.slice(1).trim();
      pos++;
      if (!rest) {
        arr.push(pos < lines.length && lines[pos].indent > seqIndent ? parseBlock() : null);
      } else {
        const kvIdx = rest.indexOf(":");
        const isInlineMap = kvIdx > 0 && !rest.startsWith('"') && !rest.startsWith("'") && !rest.startsWith("{") && !rest.startsWith("[") && (rest[kvIdx + 1] === " " || kvIdx === rest.length - 1);
        if (isInlineMap) {
          const obj = {};
          const k = rest.slice(0, kvIdx).trim().replace(/^["']|["']$/g, "");
          const vRaw = rest.slice(kvIdx + 1).trim();
          if (vRaw) obj[k] = parseYamlScalar(vRaw);
          else if (pos < lines.length && lines[pos].indent > seqIndent) obj[k] = parseBlock();
          else obj[k] = null;

          if (pos < lines.length && lines[pos].indent > seqIndent) {
            Object.assign(obj, parseMap(lines[pos].indent));
          }
          arr.push(obj);
        } else {
          arr.push(parseYamlScalar(rest));
        }
      }
    }
    return arr;
  }

  function parseMap(mapIndent) {
    const obj = {};
    while (pos < lines.length && lines[pos].indent === mapIndent && !lines[pos].text.startsWith("- ")) {
      const line = lines[pos].text;
      let colon = -1;
      let inS = false;
      let inD = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === "'" && !inD) inS = !inS;
        else if (ch === '"' && !inS && line[i - 1] !== "\\") inD = !inD;
        else if (ch === ":" && !inS && !inD && (i === line.length - 1 || line[i + 1] === " ")) {
          colon = i;
          break;
        }
      }
      if (colon === -1) { pos++; continue; }
      const key = line.slice(0, colon).trim().replace(/^["']|["']$/g, "");
      const rest = line.slice(colon + 1).trim();
      pos++;
      if (rest === "" || rest === "|" || rest === ">") {
        if (pos < lines.length && lines[pos].indent > mapIndent) {
          if (rest === "|" || rest === ">") {
            const blockIndent = lines[pos].indent;
            const buf = [];
            while (pos < lines.length && lines[pos].indent >= blockIndent) {
              buf.push(lines[pos].text);
              pos++;
            }
            obj[key] = buf.join(rest === ">" ? " " : "\n");
          } else {
            obj[key] = parseBlock();
          }
        } else {
          obj[key] = null;
        }
      } else {
        obj[key] = parseYamlScalar(rest);
      }
    }
    return obj;
  }

  return parseBlock();
}

/* ---------------- Cycle-Safe Deep Schema Resolver ---------------- */

export function slugify(input) {
  return String(input || "api-mcp-server")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "api-mcp-server";
}

function toSafeIdentifier(input, fallback = "tool") {
  const cleaned = String(input || fallback)
    .replace(/[^a-zA-Z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .replace(/_+/g, "_")
    .toLowerCase();
  if (!cleaned) return fallback;
  return /^[0-9]/.test(cleaned) ? `op_${cleaned}` : cleaned;
}

function lookupPointer(root, ref) {
  if (typeof ref !== "string" || !ref.startsWith("#/")) return null;
  const parts = ref.slice(2).split("/").map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"));
  let cur = root;
  for (const part of parts) {
    if (cur && Object.prototype.hasOwnProperty.call(cur, part)) {
      cur = cur[part];
    } else {
      return null;
    }
  }
  return cur;
}

function resolveRef(root, maybeRef) {
  if (!maybeRef || typeof maybeRef !== "object" || typeof maybeRef.$ref !== "string") {
    return maybeRef;
  }
  return lookupPointer(root, maybeRef.$ref) || maybeRef;
}

export function resolveSchema(root, raw, seen = new Set(), depth = 0) {
  if (!raw || typeof raw !== "object") return { type: "string" };
  if (depth > 8) return { type: "object", description: String(raw.description || "Max schema depth reached") };

  if (typeof raw.$ref === "string") {
    if (seen.has(raw.$ref)) {
      return { type: "object", _cyclic: true, description: `Recursive reference (${raw.$ref.split("/").pop()})` };
    }
    const target = lookupPointer(root, raw.$ref);
    if (!target || typeof target !== "object") {
      return { type: "object", description: `Unresolved ref (${raw.$ref})` };
    }
    const nextSeen = new Set(seen);
    nextSeen.add(raw.$ref);
    const resolved = resolveSchema(root, target, nextSeen, depth + 1);
    return {
      ...resolved,
      ...(raw.description ? { description: raw.description } : {}),
    };
  }

  if (Array.isArray(raw.allOf) && raw.allOf.length > 0) {
    const merged = { type: "object", properties: {}, required: [] };
    if (raw.description) merged.description = raw.description;
    for (const part of raw.allOf) {
      const rp = resolveSchema(root, part, seen, depth + 1);
      if (rp.properties && typeof rp.properties === "object") {
        Object.assign(merged.properties, rp.properties);
      }
      if (Array.isArray(rp.required)) {
        for (const r of rp.required) {
          if (!merged.required.includes(r)) merged.required.push(r);
        }
      }
      if (!merged.description && rp.description) merged.description = rp.description;
    }
    if (raw.properties && typeof raw.properties === "object") {
      for (const [k, v] of Object.entries(raw.properties)) {
        merged.properties[k] = resolveSchema(root, v, seen, depth + 1);
      }
    }
    if (Array.isArray(raw.required)) {
      for (const r of raw.required) {
        if (!merged.required.includes(r)) merged.required.push(r);
      }
    }
    return merged;
  }

  if (Array.isArray(raw.oneOf) && raw.oneOf.length > 0) {
    return {
      oneOf: raw.oneOf.map((v) => resolveSchema(root, v, seen, depth + 1)),
      description: String(raw.description || ""),
      default: raw.default,
    };
  }

  if (Array.isArray(raw.anyOf) && raw.anyOf.length > 0) {
    return {
      anyOf: raw.anyOf.map((v) => resolveSchema(root, v, seen, depth + 1)),
      description: String(raw.description || ""),
      default: raw.default,
    };
  }

  const normType = Array.isArray(raw.type)
    ? raw.type.find((t) => t !== "null") || "string"
    : raw.type || (raw.properties ? "object" : raw.items ? "array" : "string");

  const out = {
    type: normType,
    description: raw.description ? String(raw.description) : "",
  };
  if (Array.isArray(raw.enum)) out.enum = raw.enum;
  if (raw.default !== undefined) out.default = raw.default;
  if (raw.format) out.format = String(raw.format);
  if (typeof raw.minLength === "number") out.minLength = raw.minLength;
  if (typeof raw.maxLength === "number") out.maxLength = raw.maxLength;
  if (typeof raw.minimum === "number") out.minimum = raw.minimum;
  if (typeof raw.maximum === "number") out.maximum = raw.maximum;

  if (normType === "array" && raw.items) {
    out.items = resolveSchema(root, raw.items, seen, depth + 1);
  }
  if (normType === "object" && raw.properties && typeof raw.properties === "object") {
    out.properties = {};
    for (const [k, v] of Object.entries(raw.properties)) {
      out.properties[k] = resolveSchema(root, v, seen, depth + 1);
    }
    if (Array.isArray(raw.required)) out.required = [...raw.required];
  }
  return out;
}

function extractBodySchema(root, operation) {
  if (operation.requestBody) {
    const rb = resolveRef(root, operation.requestBody);
    const content = rb && rb.content ? rb.content : {};
    const jsonEntry = content["application/json"] || Object.values(content)[0];
    if (jsonEntry && jsonEntry.schema) {
      return resolveSchema(root, jsonEntry.schema);
    }
  }
  const bodyParam = (operation.parameters || []).find((p) => {
    const rp = resolveRef(root, p);
    return rp && rp.in === "body" && rp.schema;
  });
  return bodyParam ? resolveSchema(root, resolveRef(root, bodyParam).schema) : null;
}

function detectAuth(root) {
  const schemes = (root.components && root.components.securitySchemes) || root.securityDefinitions || {};
  const entries = Object.entries(schemes).map(([name, raw]) => {
    const s = resolveRef(root, raw) || {};
    return {
      name,
      type: s.type || "unknown",
      scheme: s.scheme ? String(s.scheme).toLowerCase() : "",
      in: s.in || "header",
      headerName: s.name || "Authorization",
      description: s.description || "",
    };
  });
  const bearer = entries.find((e) => e.type === "http" && e.scheme === "bearer");
  const basic = entries.find((e) => e.type === "http" && e.scheme === "basic");
  const apiKey = entries.find((e) => e.type === "apiKey");
  const oauth2 = entries.find((e) => e.type === "oauth2");
  const primary = bearer
    ? "bearer"
    : basic
    ? "basic"
    : apiKey
    ? "apiKey"
    : oauth2
    ? "oauth2"
    : entries.length
    ? entries[0].type
    : "none";

  return {
    schemes: entries,
    primary,
    headerName: apiKey ? apiKey.headerName : "Authorization",
    in: apiKey ? apiKey.in : "header",
    envVar: bearer || oauth2 ? "API_TOKEN" : basic ? "API_BASIC_AUTH" : "API_KEY",
  };
}

export function parseOpenApiSpec(input) {
  let root;
  if (typeof input === "string") {
    const trimmed = input.trim();
    if (!trimmed) throw new Error("Paste an OpenAPI JSON or YAML specification.");
    root = trimmed.startsWith("{") ? JSON.parse(trimmed) : parseYaml(trimmed);
  } else {
    root = input;
  }

  if (!root || typeof root !== "object") {
    throw new Error("OpenAPI spec must parse to an object.");
  }
  const specVersion = String(root.openapi || root.swagger || "");
  if (!specVersion) {
    throw new Error("Missing 'openapi' (3.x) or 'swagger' (2.0) field.");
  }
  if (!root.paths || typeof root.paths !== "object" || Object.keys(root.paths).length === 0) {
    throw new Error("Spec contains no 'paths' definitions.");
  }

  const info = root.info || {};
  const title = String(info.title || "API Server");
  const version = String(info.version || "1.0.0");
  const description = String(info.description || "");
  let baseUrl = "";
  if (Array.isArray(root.servers) && root.servers[0] && root.servers[0].url) {
    baseUrl = String(root.servers[0].url).replace(/\/+$/, "");
  } else if (root.host) {
    const scheme = (Array.isArray(root.schemes) && root.schemes[0]) || "https";
    baseUrl = `${scheme}://${root.host}${root.basePath || ""}`.replace(/\/+$/, "");
  }
  if (!baseUrl) baseUrl = "https://api.example.com";

  const auth = detectAuth(root);
  const operations = [];
  const usedIds = new Set();

  for (const [pathStr, pathItemRaw] of Object.entries(root.paths)) {
    const pathItem = resolveRef(root, pathItemRaw);
    if (!pathItem || typeof pathItem !== "object") continue;
    const sharedParams = Array.isArray(pathItem.parameters) ? pathItem.parameters : [];

    for (const method of HTTP_METHODS) {
      const op = pathItem[method];
      if (!op || typeof op !== "object") continue;

      const rawOpId = op.operationId || `${method}_${pathStr.replace(/[{}]/g, "")}`;
      let toolName = toSafeIdentifier(rawOpId, `${method}_endpoint`);
      let suffix = 2;
      while (usedIds.has(toolName)) {
        toolName = `${toSafeIdentifier(rawOpId, `${method}_endpoint`)}_${suffix++}`;
      }
      usedIds.add(toolName);

      const allParams = [...sharedParams, ...(Array.isArray(op.parameters) ? op.parameters : [])]
        .map((p) => resolveRef(root, p))
        .filter((p) => p && p.name && p.in && p.in !== "body");

      const bodySchema = extractBodySchema(root, op);
      const bodyFields = [];
      if (bodySchema && bodySchema.type === "object" && bodySchema.properties) {
        const reqSet = new Set(Array.isArray(bodySchema.required) ? bodySchema.required : []);
        for (const [fname, fs] of Object.entries(bodySchema.properties)) {
          bodyFields.push({
            name: fname,
            in: "body",
            required: reqSet.has(fname),
            type: fs.type || (fs.oneOf ? "union" : fs.anyOf ? "union" : "string"),
            enumValues: Array.isArray(fs.enum) ? fs.enum : null,
            description: String(fs.description || ""),
            schema: fs,
          });
        }
      }

      const normParams = allParams.map((p) => {
        const s = resolveSchema(root, p.schema || p);
        return {
          name: String(p.name),
          in: String(p.in),
          required: Boolean(p.required || p.in === "path"),
          type: s.type || "string",
          enumValues: Array.isArray(s.enum) ? s.enum : null,
          description: String(p.description || s.description || ""),
          schema: s,
        };
      });

      const responses = op.responses && typeof op.responses === "object" ? op.responses : {};
      const okResp = resolveRef(root, responses["200"] || responses["201"] || responses["202"] || responses["204"] || {});
      const hasResponseSchema = Boolean(
        (okResp && okResp.content && Object.values(okResp.content).some((c) => c && c.schema)) ||
        (okResp && okResp.schema)
      );

      operations.push({
        hasExplicitOperationId: Boolean(op.operationId),
        toolName,
        method: method.toUpperCase(),
        path: pathStr,
        summary: String(op.summary || "").trim(),
        description: String(op.description || op.summary || `${method.toUpperCase()} ${pathStr}`).trim(),
        readOnly: method === "get" || method === "head" || method === "options",
        destructive: method === "delete",
        idempotent: method === "get" || method === "put" || method === "delete" || method === "head",
        tags: Array.isArray(op.tags) ? op.tags : [],
        parameters: normParams,
        bodyFields,
        hasBodySchema: Boolean(bodySchema),
        hasResponseSchema,
      });
    }
  }

  return {
    specVersion,
    title,
    slug: slugify(title),
    version,
    description,
    baseUrl,
    auth,
    operations,
  };
}

export function estimateToolTokens(operations) {
  let chars = 0;
  for (const op of operations) {
    chars += op.toolName.length + op.description.length + 140;
    for (const f of [...op.parameters, ...op.bodyFields]) {
      chars += f.name.length + f.description.length + JSON.stringify(f.schema || {}).length * 0.4 + 28;
    }
  }
  const tokens = Math.round(chars / 4);
  return {
    tokens,
    warning: tokens > 4000 ? "High context footprint (>4,000 tokens). Toggle off unused endpoints before exporting." : null,
  };
}

export function auditAgentReadiness(parsed) {
  const ops = parsed.operations;
  const total = ops.length || 1;
  const checks = [];
  const issues = [];

  const withOpId = ops.filter((o) => o.hasExplicitOperationId).length;
  const opIdPts = Math.round((withOpId / total) * 20);
  checks.push({ id: "operation_ids", label: "Explicit operationId coverage", score: opIdPts, max: 20, detail: `${withOpId}/${ops.length} endpoints` });
  if (withOpId < ops.length) {
    issues.push(`Missing explicit operationId on ${ops.length - withOpId} endpoint(s). Agents rely on stable tool names.`);
  }

  const allFields = ops.flatMap((o) => [...o.parameters, ...o.bodyFields]);
  const opDescCount = ops.filter((o) => o.description.length >= 16).length;
  const fieldDescCount = allFields.length ? allFields.filter((f) => f.description.length >= 8).length : 1;
  const fieldTotal = allFields.length || 1;
  const descPts = Math.round(((opDescCount / total) * 0.55 + (fieldDescCount / fieldTotal) * 0.45) * 25);
  checks.push({ id: "descriptions", label: "Tool & parameter descriptions", score: descPts, max: 25, detail: `${opDescCount}/${ops.length} ops, ${allFields.length ? `${fieldDescCount}/${allFields.length}` : "n/a"} params` });
  if (descPts < 20) {
    issues.push("Add concise descriptions to operations and parameters so LLMs pass valid arguments on the first try.");
  }

  let authPts = 8;
  let authDetail = "No securityScheme declared";
  if (parsed.auth.schemes.length > 0) {
    if (["bearer", "oauth2", "basic"].includes(parsed.auth.primary)) {
      authPts = 20;
      authDetail = `${parsed.auth.primary.toUpperCase()} security scheme defined`;
    } else if (parsed.auth.primary === "apiKey") {
      authPts = 18;
      authDetail = `API key in ${parsed.auth.in} (${parsed.auth.headerName})`;
    } else {
      authPts = 14;
      authDetail = `Scheme type: ${parsed.auth.primary}`;
    }
  } else {
    issues.push("No components.securitySchemes declared. Clarify Bearer, Basic, or API key auth for MCP clients.");
  }
  checks.push({ id: "auth", label: "Authentication scheme clarity", score: authPts, max: 20, detail: authDetail });

  const withResp = ops.filter((o) => o.hasResponseSchema).length;
  const respPts = Math.round((withResp / total) * 20);
  checks.push({ id: "responses", label: "Success response schemas", score: respPts, max: 20, detail: `${withResp}/${ops.length} endpoints` });
  if (withResp < ops.length) {
    issues.push(`${ops.length - withResp} endpoint(s) lack 2xx response schemas, reducing reliable structured parsing.`);
  }

  const destructiveOps = ops.filter((o) => o.destructive);
  const documentedDestructive = destructiveOps.filter((o) => o.description.length >= 20).length;
  const safetyPts = destructiveOps.length === 0 ? 15 : Math.round((documentedDestructive / destructiveOps.length) * 15);
  checks.push({
    id: "safety",
    label: "Destructive action safety hints",
    score: safetyPts,
    max: 15,
    detail: destructiveOps.length === 0 ? "No DELETE ops exposed" : `${documentedDestructive}/${destructiveOps.length} DELETE ops documented`,
  });
  if (safetyPts < 15) {
    issues.push("Document DELETE endpoints with explicit safety warnings and keep destructiveHint enabled.");
  }

  const totalScore = checks.reduce((sum, c) => sum + c.score, 0);
  const grade = totalScore >= 85 ? "Production Ready" : totalScore >= 65 ? "Needs Polish" : "High Agent Friction";
  return { score: totalScore, grade, checks, issues };
}

export function generateAuditMarkdown(parsed, audit) {
  const tokenInfo = estimateToolTokens(parsed.operations);
  const rows = audit.checks.map((c) => `| ${c.label} | ${c.score}/${c.max} | ${c.detail} |`).join("\n");
  const fixes = audit.issues.length
    ? audit.issues.map((i) => `- ${i}`).join("\n")
    : "- None. Spec passed all 5 agent-readiness checks.";

  return `## MCP Agent-Readiness Audit: ${parsed.title}

- **OpenAPI Version:** ${parsed.specVersion}
- **Overall Score:** **${audit.score}/100** (${audit.grade})
- **Endpoints:** ${parsed.operations.length} (~${tokenInfo.tokens} prompt tokens)

| Check | Score | Details |
|---|---|---|
${rows}

### Recommended Fixes
${fixes}

*Generated by [OpenAPI-MCP-Forge v2.0](https://savit-eacc.github.io/openapi-mcp-forge/)*
`;
}

/* ---------------- Deep Recursive Zod Emitter ---------------- */

export function schemaToZod(schema, depth = 0, options = {}) {
  const s = schema && typeof schema === "object" ? schema : { type: "string" };
  let base;

  if (depth > 4 || s._cyclic) {
    base = "z.record(z.any())";
  } else if (Array.isArray(s.oneOf) && s.oneOf.length > 0) {
    const members = s.oneOf.map((sub) => schemaToZod(sub, depth + 1, { omitOptional: true }));
    base = members.length === 1 ? members[0] : `z.union([${members.join(", ")}])`;
  } else if (Array.isArray(s.anyOf) && s.anyOf.length > 0) {
    const members = s.anyOf.map((sub) => schemaToZod(sub, depth + 1, { omitOptional: true }));
    base = members.length === 1 ? members[0] : `z.union([${members.join(", ")}])`;
  } else if (Array.isArray(s.enum) && s.enum.length > 0 && s.enum.every((v) => typeof v === "string")) {
    base = `z.enum([${s.enum.map((v) => JSON.stringify(v)).join(", ")}])`;
  } else if (s.type === "integer") {
    base = "z.number().int()";
    if (typeof s.minimum === "number") base += `.min(${s.minimum})`;
    if (typeof s.maximum === "number") base += `.max(${s.maximum})`;
  } else if (s.type === "number") {
    base = "z.number()";
    if (typeof s.minimum === "number") base += `.min(${s.minimum})`;
    if (typeof s.maximum === "number") base += `.max(${s.maximum})`;
  } else if (s.type === "boolean") {
    base = "z.boolean()";
  } else if (s.type === "array") {
    base = s.items
      ? `z.array(${schemaToZod(s.items, depth + 1, { omitOptional: true })})`
      : "z.array(z.any())";
  } else if (s.type === "object" && s.properties && Object.keys(s.properties).length > 0) {
    const reqSet = new Set(Array.isArray(s.required) ? s.required : []);
    const entries = Object.entries(s.properties).map(([k, v]) => {
      let expr = schemaToZod(v, depth + 1, { omitOptional: true });
      if (!reqSet.has(k)) expr += ".optional()";
      return `${JSON.stringify(k)}: ${expr}`;
    });
    base = `z.object({ ${entries.join(", ")} })`;
  } else if (s.type === "object") {
    base = "z.record(z.any())";
  } else {
    base = "z.string()";
    if (s.format === "email") base += ".email()";
    else if (s.format === "uuid") base += ".uuid()";
    else if (s.format === "uri" || s.format === "url") base += ".url()";
    else if (s.format === "date-time") base += ".datetime()";
    if (typeof s.minLength === "number") base += `.min(${s.minLength})`;
    if (typeof s.maxLength === "number") base += `.max(${s.maxLength})`;
  }

  if (s.default !== undefined) {
    base += `.default(${JSON.stringify(s.default)})`;
  }
  const desc = s.description ? String(s.description).replace(/\s+/g, " ").trim() : "";
  if (desc && !options.skipDescribe) {
    base += `.describe(${JSON.stringify(desc)})`;
  }
  return base;
}

function fieldToZod(field) {
  const schema = field.schema
    ? { ...field.schema, ...(field.description ? { description: field.description } : {}) }
    : { type: field.type || "string", enum: field.enumValues, description: field.description };
  let expr = schemaToZod(schema, 0);
  if (!field.required && schema.default === undefined) expr += ".optional()";
  return expr;
}

/* ---------------- Interactive Dry-Run Simulator ---------------- */

function getUniqueFields(op) {
  const seen = new Set();
  return [...op.parameters, ...op.bodyFields].filter((f) => {
    if (seen.has(f.name)) return false;
    seen.add(f.name);
    return true;
  });
}

function cleanJsonSchema(s) {
  if (!s || typeof s !== "object") return { type: "string" };
  if (s._cyclic) return { type: "object", description: s.description };
  if (s.oneOf) return { oneOf: s.oneOf.map(cleanJsonSchema), ...(s.description ? { description: s.description } : {}) };
  if (s.anyOf) return { anyOf: s.anyOf.map(cleanJsonSchema), ...(s.description ? { description: s.description } : {}) };
  const out = { type: s.type || "string" };
  if (s.description) out.description = s.description;
  if (s.enum) out.enum = s.enum;
  if (s.format) out.format = s.format;
  if (s.default !== undefined) out.default = s.default;
  if (s.items) out.items = cleanJsonSchema(s.items);
  if (s.properties) {
    out.properties = {};
    for (const [k, v] of Object.entries(s.properties)) out.properties[k] = cleanJsonSchema(v);
    if (s.required && s.required.length) out.required = s.required;
  }
  return out;
}

export function buildToolDryRun(parsed, op, sampleArgs = {}) {
  const uniqueFields = getUniqueFields(op);
  const properties = {};
  const required = [];
  const validationErrors = [];
  const argsOut = {};

  for (const f of uniqueFields) {
    properties[f.name] = cleanJsonSchema(f.schema || { type: f.type, enum: f.enumValues, description: f.description });
    if (f.required) required.push(f.name);
    const val = sampleArgs[f.name];
    if (val === undefined || val === "") {
      if (f.required) validationErrors.push(`Missing required parameter: ${f.name}`);
    } else {
      if (f.type === "integer" || f.type === "number") {
        const num = Number(val);
        if (!Number.isFinite(num)) validationErrors.push(`${f.name} must be a valid ${f.type}.`);
        else argsOut[f.name] = num;
      } else if (f.type === "boolean") {
        argsOut[f.name] = val === true || val === "true";
      } else if (f.type === "object" || f.type === "array") {
        if (typeof val === "string") {
          try { argsOut[f.name] = JSON.parse(val); } catch { validationErrors.push(`${f.name} must be valid JSON.`); }
        } else {
          argsOut[f.name] = val;
        }
      } else {
        argsOut[f.name] = String(val);
      }
    }
  }

  let pathResolved = op.path;
  for (const p of op.parameters.filter((x) => x.in === "path")) {
    pathResolved = pathResolved.replace(`{${p.name}}`, encodeURIComponent(String(argsOut[p.name] ?? `{${p.name}}`)));
  }

  const targetUrl = new URL(`${parsed.baseUrl}${pathResolved}`);
  for (const q of op.parameters.filter((x) => x.in === "query")) {
    if (argsOut[q.name] !== undefined) targetUrl.searchParams.set(q.name, String(argsOut[q.name]));
  }
  if (parsed.auth.primary === "apiKey" && parsed.auth.in === "query") {
    targetUrl.searchParams.set(parsed.auth.headerName, `$${parsed.auth.envVar}`);
  }

  const headers = ["-H 'Accept: application/json'"];
  if (parsed.auth.primary === "apiKey" && parsed.auth.in === "header") {
    headers.push(`-H '${parsed.auth.headerName}: $${parsed.auth.envVar}'`);
  } else if (parsed.auth.primary === "basic") {
    headers.push(`-H 'Authorization: Basic $${parsed.auth.envVar}'`);
  } else if (parsed.auth.primary === "bearer" || parsed.auth.primary === "oauth2") {
    headers.push(`-H 'Authorization: Bearer $${parsed.auth.envVar}'`);
  }
  for (const h of op.parameters.filter((x) => x.in === "header")) {
    if (argsOut[h.name] !== undefined) headers.push(`-H '${h.name}: ${argsOut[h.name]}'`);
  }

  const bodyPayload = {};
  for (const b of op.bodyFields) {
    if (argsOut[b.name] !== undefined) bodyPayload[b.name] = argsOut[b.name];
  }
  const hasPayload = ["POST", "PUT", "PATCH"].includes(op.method) && Object.keys(bodyPayload).length > 0;
  if (hasPayload) headers.push("-H 'Content-Type: application/json'");

  const curlParts = [`curl -X ${op.method} '${targetUrl.toString()}'`, ...headers];
  if (hasPayload) curlParts.push(`-d '${JSON.stringify(bodyPayload)}'`);

  return {
    mcpToolSchema: {
      name: op.toolName,
      description: op.destructive ? `[DESTRUCTIVE] ${op.description}` : op.description,
      inputSchema: { type: "object", properties, required },
      annotations: {
        readOnlyHint: op.readOnly,
        destructiveHint: op.destructive,
        idempotentHint: op.idempotent,
        openWorldHint: true,
      },
    },
    jsonRpcRequest: {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: op.toolName, arguments: argsOut },
    },
    targetUrl: targetUrl.toString(),
    curlCommand: curlParts.join(" \\\n  "),
    validationErrors,
  };
}

/* ---------------- Dual-Transport MCP Project Emitter ---------------- */

function filterOperations(parsed, options) {
  if (Array.isArray(options.selectedToolNames) && options.selectedToolNames.length > 0) {
    const allowed = new Set(options.selectedToolNames);
    return parsed.operations.filter((o) => allowed.has(o.toolName));
  }
  return parsed.operations;
}

function generateIndexTs(parsed, selectedOps, options = {}) {
  const pkgName = options.packageName || `${parsed.slug}-mcp-server`;
  const transport = options.transport === "stdio" ? "stdio" : "dual";
  const baseUrlEnv = `${parsed.slug.replace(/-/g, "_").toUpperCase()}_BASE_URL`;
  const authEnv = parsed.auth.envVar;

  const toolBlocks = selectedOps.map((op) => {
    const uniqueFields = getUniqueFields(op);
    const schemaLines = uniqueFields
      .map((f) => `    ${JSON.stringify(f.name)}: ${fieldToZod(f)},`)
      .join("\n");

    const pathParams = op.parameters.filter((p) => p.in === "path");
    const queryParams = op.parameters.filter((p) => p.in === "query");
    const headerParams = op.parameters.filter((p) => p.in === "header");
    const bodyNames = op.bodyFields.map((b) => b.name);

    const pathBuild = pathParams.reduce(
      (acc, p) => acc.replace(`{${p.name}}`, `\${encodeURIComponent(String(args[${JSON.stringify(p.name)}] ?? ""))}`),
      op.path
    );

    const queryLines = queryParams
      .map((p) => `      if (args[${JSON.stringify(p.name)}] !== undefined) url.searchParams.set(${JSON.stringify(p.name)}, String(args[${JSON.stringify(p.name)}]));`)
      .join("\n");
    const extraHeaderLines = headerParams.length > 0
      ? `      const extraHeaders: Record<string, string> = {};\n` +
        headerParams.map((h) => `      if (args[${JSON.stringify(h.name)}] !== undefined) extraHeaders[${JSON.stringify(h.name)}] = String(args[${JSON.stringify(h.name)}]);`).join("\n")
      : `      const extraHeaders: Record<string, string> = {};`;

    const hasBody = ["POST", "PUT", "PATCH"].includes(op.method) && (bodyNames.length > 0 || op.hasBodySchema);
    const bodySnippet = bodyNames.length > 0
      ? `      const payload: Record<string, unknown> = {};\n` +
        bodyNames.map((n) => `      if (args[${JSON.stringify(n)}] !== undefined) payload[${JSON.stringify(n)}] = args[${JSON.stringify(n)}];`).join("\n") +
        `\n      const res = await apiRequest(${JSON.stringify(op.method)}, url, payload, extraHeaders, ${op.idempotent});`
      : hasBody
      ? `      const res = await apiRequest(${JSON.stringify(op.method)}, url, args, extraHeaders, ${op.idempotent});`
      : `      const res = await apiRequest(${JSON.stringify(op.method)}, url, undefined, extraHeaders, ${op.idempotent});`;

    const descText = op.destructive ? `[DESTRUCTIVE] ${op.description}` : op.description;
    const annotations = `{ readOnlyHint: ${op.readOnly}, destructiveHint: ${op.destructive}, idempotentHint: ${op.idempotent}, openWorldHint: true }`;

    return `  server.tool(
    ${JSON.stringify(op.toolName)},
    ${JSON.stringify(descText)},
    {
${schemaLines}
    },
    ${annotations},
    async (args) => {
      try {
        const url = new URL(\`${"${BASE_URL}"}${pathBuild}\`);
${queryLines}
${extraHeaderLines}
${bodySnippet}
        return {
          content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          isError: true,
          content: [{ type: "text", text: JSON.stringify({ error: msg, tool: ${JSON.stringify(op.toolName)}, hint: "Check required arguments, auth env var, and upstream status." }, null, 2) }],
        };
      }
    }
  );`;
  }).join("\n\n");

  let authApplySnippet = "";
  if (parsed.auth.primary === "apiKey" && parsed.auth.in === "query") {
    authApplySnippet = `if (API_CREDENTIAL) url.searchParams.set(${JSON.stringify(parsed.auth.headerName)}, API_CREDENTIAL);`;
  } else if (parsed.auth.primary === "apiKey" && parsed.auth.in === "header") {
    authApplySnippet = `if (API_CREDENTIAL) headers[${JSON.stringify(parsed.auth.headerName)}] = API_CREDENTIAL;`;
  } else if (parsed.auth.primary === "basic") {
    authApplySnippet = `if (API_CREDENTIAL) headers["Authorization"] = \`Basic \${Buffer.from(API_CREDENTIAL).toString("base64")}\`;`;
  } else {
    authApplySnippet = `if (API_CREDENTIAL) headers["Authorization"] = \`Bearer \${API_CREDENTIAL}\`;`;
  }

  const httpImport = transport === "dual"
    ? `import http from "node:http";\nimport { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";\n`
    : "";

  const startFn = transport === "dual"
    ? `async function main() {
  const useHttp = process.argv.includes("--transport") && process.argv.includes("http") || process.env.MCP_TRANSPORT === "http";
  if (useHttp) {
    const port = Number(process.env.PORT || 3001);
    const serverToken = process.env.MCP_SERVER_TOKEN || "";
    const httpServer = http.createServer(async (req, res) => {
      if (req.url === "/health") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, server: ${JSON.stringify(pkgName)}, version: ${JSON.stringify(parsed.version)} }));
        return;
      }
      if (req.url !== "/mcp") {
        res.writeHead(404); res.end("Not found"); return;
      }
      if (serverToken && req.headers.authorization !== \`Bearer \${serverToken}\`) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Unauthorized" }));
        return;
      }
      const instance = createServer();
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      await instance.connect(transport);
      res.on("close", () => { transport.close(); instance.close(); });
      await transport.handleRequest(req, res);
    });
    httpServer.listen(port, () => {
      console.error(${JSON.stringify(`${pkgName} listening on http://0.0.0.0:`)} + port + "/mcp");
    });
    const shutdown = () => { httpServer.close(() => process.exit(0)); };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
    return;
  }

  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(${JSON.stringify(`${pkgName} connected via stdio -> ${parsed.baseUrl}`)});
}`
    : `async function main() {
  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(${JSON.stringify(`${pkgName} connected via stdio -> ${parsed.baseUrl}`)});
}`;

  return `${httpImport}import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const BASE_URL = (process.env.${baseUrlEnv} || ${JSON.stringify(parsed.baseUrl)}).replace(/\\/+$/, "");
const API_CREDENTIAL = process.env.${authEnv} || "";
const API_TIMEOUT_MS = Number(process.env.API_TIMEOUT_MS || 15000);
const RETRYABLE_STATUS = new Set([429, 502, 503, 504]);

async function apiRequest(
  method: string,
  url: URL,
  body?: unknown,
  extraHeaders: Record<string, string> = {},
  idempotent = false
): Promise<unknown> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    ...extraHeaders,
  };
  ${authApplySnippet}
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  const maxAttempts = idempotent ? 3 : 1;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const response = await fetch(url.toString(), {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });

    if (RETRYABLE_STATUS.has(response.status) && attempt < maxAttempts) {
      await new Promise((r) => setTimeout(r, 250 * attempt));
      continue;
    }

    const text = await response.text();
    let data: unknown = text;
    try {
      data = text ? JSON.parse(text) : { ok: response.ok, status: response.status };
    } catch {
      data = text;
    }

    if (!response.ok) {
      throw new Error(\`HTTP \${response.status} \${response.statusText}: \${typeof data === "string" ? data : JSON.stringify(data)}\`);
    }
    return data;
  }
  throw new Error("Upstream request exhausted retries.");
}

function createServer(): McpServer {
  const server = new McpServer({
    name: ${JSON.stringify(pkgName)},
    version: ${JSON.stringify(parsed.version)},
  });

${toolBlocks}

  return server;
}

${startFn}

main().catch((err) => {
  console.error("Fatal MCP server error:", err);
  process.exit(1);
});
`;
}

export function generateMcpProject(parsed, options = {}) {
  const selectedOps = filterOperations(parsed, options);
  const pkgName = options.packageName || `${parsed.slug}-mcp-server`;
  const transport = options.transport === "stdio" ? "stdio" : "dual";
  const envBaseKey = `${parsed.slug.replace(/-/g, "_").toUpperCase()}_BASE_URL`;
  const envAuthKey = parsed.auth.envVar;

  const packageJson = JSON.stringify(
    {
      name: pkgName,
      version: parsed.version || "1.0.0",
      description: `Production MCP server (${transport}) generated from ${parsed.title} OpenAPI ${parsed.specVersion}`,
      type: "module",
      bin: { [pkgName]: "./dist/index.js" },
      scripts: {
        build: "tsc",
        start: "node dist/index.js",
        ...(transport === "dual" ? { "start:http": "node dist/index.js --transport http" } : {}),
        dev: "tsx src/index.ts",
        test: "node --test",
      },
      dependencies: {
        "@modelcontextprotocol/sdk": "^1.12.0",
        zod: "^3.24.2",
      },
      devDependencies: {
        "@types/node": "^22.0.0",
        tsx: "^4.19.0",
        typescript: "^5.7.0",
      },
    },
    null,
    2
  ) + "\n";

  const tsconfigJson = JSON.stringify(
    {
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        outDir: "dist",
        rootDir: "src",
        strict: true,
        skipLibCheck: true,
        esModuleInterop: true,
      },
      include: ["src/**/*.ts"],
    },
    null,
    2
  ) + "\n";

  const envExample = `${envBaseKey}=${parsed.baseUrl}
${envAuthKey}=YOUR_API_CREDENTIAL_HERE
API_TIMEOUT_MS=15000
${transport === "dual" ? "MCP_TRANSPORT=stdio\nPORT=3001\nMCP_SERVER_TOKEN=optional-bearer-token-for-http\n" : ""}`;

  const dockerfile = `FROM node:22-alpine AS builder
WORKDIR /app
COPY package*.json tsconfig.json ./
RUN npm install
COPY src ./src
RUN npm run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
RUN npm install --omit=dev
COPY --from=builder /app/dist ./dist
${transport === "dual" ? "EXPOSE 3001\nCMD [\"node\", \"dist/index.js\", \"--transport\", \"http\"]\n" : "CMD [\"node\", \"dist/index.js\"]\n"}`;

  const claudeConfig = JSON.stringify(
    {
      mcpServers: {
        [parsed.slug]: {
          command: "node",
          args: [`/absolute/path/to/${pkgName}/dist/index.js`],
          env: { [envBaseKey]: parsed.baseUrl, [envAuthKey]: "YOUR_API_CREDENTIAL_HERE" },
        },
      },
    },
    null,
    2
  ) + "\n";

  const cursorConfig = JSON.stringify(
    {
      mcpServers: {
        [parsed.slug]: {
          command: "npx",
          args: ["tsx", `/absolute/path/to/${pkgName}/src/index.ts`],
          env: { [envBaseKey]: parsed.baseUrl, [envAuthKey]: "YOUR_API_CREDENTIAL_HERE" },
        },
      },
    },
    null,
    2
  ) + "\n";

  const vscodeConfig = JSON.stringify(
    {
      servers: {
        [parsed.slug]: {
          type: "stdio",
          command: "node",
          args: [`\${workspaceFolder}/dist/index.js`],
          env: { [envBaseKey]: parsed.baseUrl, [envAuthKey]: "\${env:" + envAuthKey + "}" },
        },
      },
    },
    null,
    2
  ) + "\n";

  const ciWorkflow = `name: CI
on: [push, pull_request]
jobs:
  verify:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm install
      - run: npm run build
      - run: npm test
`;

  const smokeTest = `import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

test("generated MCP server contains all ${selectedOps.length} expected tools, annotations, and error guards", () => {
  const src = fs.readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  const expected = ${JSON.stringify(selectedOps.map((o) => o.toolName), null, 2)};
  for (const name of expected) {
    assert.ok(src.includes(JSON.stringify(name)), "Missing tool: " + name);
  }
  assert.match(src, /readOnlyHint/);
  assert.match(src, /destructiveHint/);
  assert.match(src, /isError: true/);
});
`;

  const toolListMd = selectedOps
    .map((o) => `- \`${o.toolName}\` (\`${o.method} ${o.path}\`): ${o.summary || o.description}`)
    .join("\n");

  const readmeMd = `# ${parsed.title} MCP Server

Generated automatically by **OpenAPI-MCP-Forge v2.0** from OpenAPI \`${parsed.specVersion}\` (transport: \`${transport}\`).

## Quick Start

\`\`\`bash
npm install
npm run build
npm test
npm start${transport === "dual" ? "\n# Or run remote Streamable HTTP mode:\nnpm run start:http" : ""}
\`\`\`

## Docker

\`\`\`bash
docker build -t ${pkgName} .
docker run --rm -p 3001:3001 --env-file .env.example ${pkgName}
\`\`\`

## Environment Variables

- \`${envBaseKey}\` (default: \`${parsed.baseUrl}\`)
- \`${envAuthKey}\` (required for authenticated endpoints)
- \`API_TIMEOUT_MS\` (default: \`15000\`)

## Generated Tools (${selectedOps.length})

${toolListMd}
`;

  return {
    "package.json": packageJson,
    "tsconfig.json": tsconfigJson,
    "src/index.ts": generateIndexTs(parsed, selectedOps, { packageName: pkgName, transport }),
    "test/smoke.test.mjs": smokeTest,
    "Dockerfile": dockerfile,
    ".env.example": envExample,
    "claude_desktop_config.json": claudeConfig,
    ".cursor/mcp.json": cursorConfig,
    ".vscode/mcp.json": vscodeConfig,
    ".github/workflows/ci.yml": ciWorkflow,
    "README.md": readmeMd,
  };
}

/* ---------------- Pure-JS Zero-Dependency ZIP Archive Builder ---------------- */

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[i] = c >>> 0;
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function writeU16(arr, off, val) { arr[off] = val & 0xff; arr[off + 1] = (val >>> 8) & 0xff; }
function writeU32(arr, off, val) {
  arr[off] = val & 0xff;
  arr[off + 1] = (val >>> 8) & 0xff;
  arr[off + 2] = (val >>> 16) & 0xff;
  arr[off + 3] = (val >>> 24) & 0xff;
}

export function buildZipUint8Array(fileMap) {
  const enc = new TextEncoder();
  const entries = Object.entries(fileMap).map(([name, content]) => {
    const nameBytes = enc.encode(name.replace(/^\/+/, ""));
    const dataBytes = content instanceof Uint8Array ? content : enc.encode(String(content));
    return { nameBytes, dataBytes, crc: crc32(dataBytes) };
  });

  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  for (const e of entries) {
    const localHeader = new Uint8Array(30 + e.nameBytes.length);
    writeU32(localHeader, 0, 0x04034b50);
    writeU16(localHeader, 4, 20);
    writeU16(localHeader, 6, 0x0800);
    writeU16(localHeader, 12, 0x5621);
    writeU32(localHeader, 14, e.crc);
    writeU32(localHeader, 18, e.dataBytes.length);
    writeU32(localHeader, 22, e.dataBytes.length);
    writeU16(localHeader, 26, e.nameBytes.length);
    localHeader.set(e.nameBytes, 30);
    localChunks.push(localHeader, e.dataBytes);

    const centralHeader = new Uint8Array(46 + e.nameBytes.length);
    writeU32(centralHeader, 0, 0x02014b50);
    writeU16(centralHeader, 4, 20);
    writeU16(centralHeader, 6, 20);
    writeU16(centralHeader, 8, 0x0800);
    writeU16(centralHeader, 14, 0x5621);
    writeU32(centralHeader, 16, e.crc);
    writeU32(centralHeader, 20, e.dataBytes.length);
    writeU32(centralHeader, 24, e.dataBytes.length);
    writeU16(centralHeader, 28, e.nameBytes.length);
    writeU32(centralHeader, 42, offset);
    centralHeader.set(e.nameBytes, 46);
    centralChunks.push(centralHeader);

    offset += localHeader.length + e.dataBytes.length;
  }

  const centralSize = centralChunks.reduce((s, c) => s + c.length, 0);
  const eocd = new Uint8Array(22);
  writeU32(eocd, 0, 0x06054b50);
  writeU16(eocd, 8, entries.length);
  writeU16(eocd, 10, entries.length);
  writeU32(eocd, 12, centralSize);
  writeU32(eocd, 16, offset);

  const out = new Uint8Array(offset + centralSize + eocd.length);
  let pos = 0;
  for (const ch of [...localChunks, ...centralChunks, eocd]) { out.set(ch, pos); pos += ch.length; }
  return out;
}
