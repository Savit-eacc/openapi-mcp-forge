/**
 * OpenAPI-MCP-Forge v1.1 Core Compiler
 * Pure zero-dependency ES module (works identically in Node 20+ and modern browsers).
 * - Parses OpenAPI 3.0/3.1 (and basic Swagger 2.0) in JSON OR YAML
 * - Audits Agent-Readiness (0 to 100 score across 5 deterministic engineering checks)
 * - Estimates LLM prompt token footprint for selected tools
 * - Generates runnable TypeScript MCP server (@modelcontextprotocol/sdk + zod)
 *   with modern MCP tool annotations (readOnlyHint, destructiveHint, idempotentHint)
 *   and an included test/smoke.test.mjs
 * - Packages the entire file map into a valid .zip archive in memory (CRC32 + store)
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

  function parseBlock(minIndent) {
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
        if (pos < lines.length && lines[pos].indent > seqIndent) {
          arr.push(parseBlock(lines[pos].indent));
        } else {
          arr.push(null);
        }
      } else {
        const kvIdx = rest.indexOf(":");
        const isInlineMap = kvIdx > 0 && !rest.startsWith('"') && !rest.startsWith("'") && !rest.startsWith("{") && !rest.startsWith("[") && (rest[kvIdx + 1] === " " || kvIdx === rest.length - 1);
        if (isInlineMap) {
          const obj = {};
          const k = rest.slice(0, kvIdx).trim().replace(/^["']|["']$/g, "");
          const vRaw = rest.slice(kvIdx + 1).trim();
          if (vRaw) obj[k] = parseYamlScalar(vRaw);
          else if (pos < lines.length && lines[pos].indent > seqIndent) obj[k] = parseBlock(lines[pos].indent);
          else obj[k] = null;

          if (pos < lines.length && lines[pos].indent > seqIndent) {
            const extra = parseMap(lines[pos].indent);
            Object.assign(obj, extra);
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
      // Find colon outside quotes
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
      if (colon === -1) {
        pos++;
        continue;
      }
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
            obj[key] = parseBlock(lines[pos].indent);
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

  return parseBlock(lines[0].indent);
}

/* ---------------- OpenAPI 3.0 / 3.1 / Swagger 2.0 Parser ---------------- */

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

function resolveRef(root, maybeRef) {
  if (!maybeRef || typeof maybeRef !== "object" || typeof maybeRef.$ref !== "string") {
    return maybeRef;
  }
  const ref = maybeRef.$ref;
  if (!ref.startsWith("#/")) return maybeRef;
  const parts = ref.slice(2).split("/").map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"));
  let cur = root;
  for (const part of parts) {
    if (cur && Object.prototype.hasOwnProperty.call(cur, part)) {
      cur = cur[part];
    } else {
      return maybeRef;
    }
  }
  return cur;
}

function extractBodySchema(root, operation) {
  if (operation.requestBody) {
    const rb = resolveRef(root, operation.requestBody);
    const content = rb && rb.content ? rb.content : {};
    const jsonEntry = content["application/json"] || Object.values(content)[0];
    if (jsonEntry && jsonEntry.schema) {
      return resolveRef(root, jsonEntry.schema);
    }
  }
  const bodyParam = (operation.parameters || []).find((p) => {
    const rp = resolveRef(root, p);
    return rp && rp.in === "body" && rp.schema;
  });
  return bodyParam ? resolveRef(root, resolveRef(root, bodyParam).schema) : null;
}

function detectAuth(root) {
  const schemes = (root.components && root.components.securitySchemes) || root.securityDefinitions || {};
  const entries = Object.entries(schemes).map(([name, raw]) => {
    const s = resolveRef(root, raw) || {};
    return {
      name,
      type: s.type || "unknown",
      scheme: s.scheme || "",
      in: s.in || "header",
      headerName: s.name || "Authorization",
      description: s.description || "",
    };
  });
  const bearer = entries.find((e) => e.type === "http" && String(e.scheme).toLowerCase() === "bearer");
  const apiKey = entries.find((e) => e.type === "apiKey");
  const oauth2 = entries.find((e) => e.type === "oauth2");
  return {
    schemes: entries,
    primary: bearer ? "bearer" : apiKey ? "apiKey" : oauth2 ? "oauth2" : entries.length ? entries[0].type : "none",
    headerName: apiKey ? apiKey.headerName : "Authorization",
    in: apiKey ? apiKey.in : "header",
    envVar: bearer || oauth2 ? "API_TOKEN" : apiKey ? "API_KEY" : "API_KEY",
  };
}

export function parseOpenApiSpec(input) {
  let root;
  if (typeof input === "string") {
    const trimmed = input.trim();
    if (!trimmed) throw new Error("Paste an OpenAPI JSON or YAML specification.");
    if (trimmed.startsWith("{")) {
      root = JSON.parse(trimmed);
    } else {
      root = parseYaml(trimmed);
    }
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
    const bp = root.basePath || "";
    baseUrl = `${scheme}://${root.host}${bp}`.replace(/\/+$/, "");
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
        for (const [fname, fraw] of Object.entries(bodySchema.properties)) {
          const fs = resolveRef(root, fraw) || {};
          bodyFields.push({
            name: fname,
            in: "body",
            required: reqSet.has(fname),
            type: Array.isArray(fs.type) ? fs.type[0] : (fs.type || "string"),
            enumValues: Array.isArray(fs.enum) ? fs.enum : null,
            description: String(fs.description || ""),
          });
        }
      }

      const normParams = allParams.map((p) => {
        const s = resolveRef(root, p.schema) || p;
        return {
          name: String(p.name),
          in: String(p.in),
          required: Boolean(p.required || p.in === "path"),
          type: Array.isArray(s.type) ? s.type[0] : (s.type || "string"),
          enumValues: Array.isArray(s.enum) ? s.enum : null,
          description: String(p.description || s.description || ""),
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

/**
 * Estimate LLM prompt token cost of exposing these MCP tools.
 */
export function estimateToolTokens(operations) {
  let chars = 0;
  for (const op of operations) {
    chars += op.toolName.length + op.description.length + 120;
    for (const f of [...op.parameters, ...op.bodyFields]) {
      chars += f.name.length + f.description.length + (f.enumValues ? f.enumValues.join(",").length : 0) + 32;
    }
  }
  const tokens = Math.round(chars / 4);
  return {
    tokens,
    warning: tokens > 4000 ? "High context footprint (>4,000 tokens). Toggle off unused endpoints before exporting." : null,
  };
}

/**
 * Deterministic 0 to 100 Agent-Readiness Audit across 5 engineering dimensions.
 */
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
    if (parsed.auth.primary === "bearer" || parsed.auth.primary === "oauth2") {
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
    issues.push("No components.securitySchemes declared. Clarify Bearer or API key authentication for MCP clients.");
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

*Generated by [OpenAPI-MCP-Forge](https://savit-eacc.github.io/openapi-mcp-forge/)*
`;
}

function zodExpr(field) {
  let base;
  if (field.enumValues && field.enumValues.length > 0 && field.enumValues.every((v) => typeof v === "string")) {
    const vals = field.enumValues.map((v) => JSON.stringify(v)).join(", ");
    base = `z.enum([${vals}])`;
  } else if (field.type === "integer") {
    base = "z.number().int()";
  } else if (field.type === "number") {
    base = "z.number()";
  } else if (field.type === "boolean") {
    base = "z.boolean()";
  } else if (field.type === "array") {
    base = "z.array(z.any())";
  } else if (field.type === "object") {
    base = "z.record(z.any())";
  } else {
    base = "z.string()";
  }
  const desc = field.description ? field.description.replace(/\s+/g, " ").trim() : "";
  if (desc) base += `.describe(${JSON.stringify(desc)})`;
  if (!field.required) base += ".optional()";
  return base;
}

function filterOperations(parsed, options) {
  if (Array.isArray(options.selectedToolNames) && options.selectedToolNames.length > 0) {
    const allowed = new Set(options.selectedToolNames);
    return parsed.operations.filter((o) => allowed.has(o.toolName));
  }
  return parsed.operations;
}

function generateIndexTs(parsed, selectedOps, options = {}) {
  const pkgName = options.packageName || `${parsed.slug}-mcp-server`;
  const baseUrlEnv = `${parsed.slug.replace(/-/g, "_").toUpperCase()}_BASE_URL`;
  const authEnv = parsed.auth.envVar;

  const toolBlocks = selectedOps.map((op) => {
    const fields = [...op.parameters, ...op.bodyFields];
    const seenNames = new Set();
    const uniqueFields = fields.filter((f) => {
      if (seenNames.has(f.name)) return false;
      seenNames.add(f.name);
      return true;
    });

    const schemaLines = uniqueFields
      .map((f) => `    ${JSON.stringify(f.name)}: ${zodExpr(f)},`)
      .join("\n");

    const pathParams = op.parameters.filter((p) => p.in === "path");
    const queryParams = op.parameters.filter((p) => p.in === "query");
    const bodyNames = op.bodyFields.map((b) => b.name);

    const pathBuild = pathParams.reduce(
      (acc, p) => acc.replace(`{${p.name}}`, `\${encodeURIComponent(String(args[${JSON.stringify(p.name)}] ?? ""))}`),
      op.path
    );

    const queryLines = queryParams
      .map((p) => `    if (args[${JSON.stringify(p.name)}] !== undefined) url.searchParams.set(${JSON.stringify(p.name)}, String(args[${JSON.stringify(p.name)}]));`)
      .join("\n");

    const hasBody = ["POST", "PUT", "PATCH"].includes(op.method) && (bodyNames.length > 0 || op.hasBodySchema);
    const bodySnippet = bodyNames.length > 0
      ? `    const payload: Record<string, unknown> = {};\n` +
        bodyNames.map((n) => `    if (args[${JSON.stringify(n)}] !== undefined) payload[${JSON.stringify(n)}] = args[${JSON.stringify(n)}];`).join("\n") +
        `\n    const res = await apiRequest(${JSON.stringify(op.method)}, url, payload);`
      : hasBody
      ? `    const res = await apiRequest(${JSON.stringify(op.method)}, url, args);`
      : `    const res = await apiRequest(${JSON.stringify(op.method)}, url);`;

    const descText = op.destructive ? `[DESTRUCTIVE] ${op.description}` : op.description;
    const annotations = `{ readOnlyHint: ${op.readOnly}, destructiveHint: ${op.destructive}, idempotentHint: ${op.idempotent}, openWorldHint: true }`;

    return `server.tool(
  ${JSON.stringify(op.toolName)},
  ${JSON.stringify(descText)},
  {
${schemaLines}
  },
  ${annotations},
  async (args) => {
    const url = new URL(\`${"${BASE_URL}"}${pathBuild}\`);
${queryLines}
${bodySnippet}
    return {
      content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
    };
  }
);`;
  }).join("\n\n");

  const authHeaderLine = parsed.auth.primary === "apiKey" && parsed.auth.in === "header"
    ? `if (API_CREDENTIAL) headers[${JSON.stringify(parsed.auth.headerName)}] = API_CREDENTIAL;`
    : `if (API_CREDENTIAL) headers["Authorization"] = \`Bearer \${API_CREDENTIAL}\`;`;

  return `import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const BASE_URL = (process.env.${baseUrlEnv} || ${JSON.stringify(parsed.baseUrl)}).replace(/\\/+$/, "");
const API_CREDENTIAL = process.env.${authEnv} || "";

async function apiRequest(method: string, url: URL, body?: unknown): Promise<unknown> {
  const headers: Record<string, string> = {
    Accept: "application/json",
  };
  ${authHeaderLine}
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  const response = await fetch(url.toString(), {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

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

const server = new McpServer({
  name: ${JSON.stringify(pkgName)},
  version: ${JSON.stringify(parsed.version)},
});

${toolBlocks}

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(${JSON.stringify(`${pkgName} connected via stdio -> ${parsed.baseUrl}`)});
}

main().catch((err) => {
  console.error("Fatal MCP server error:", err);
  process.exit(1);
});
`;
}

export function generateMcpProject(parsed, options = {}) {
  const selectedOps = filterOperations(parsed, options);
  const pkgName = options.packageName || `${parsed.slug}-mcp-server`;
  const envBaseKey = `${parsed.slug.replace(/-/g, "_").toUpperCase()}_BASE_URL`;
  const envAuthKey = parsed.auth.envVar;

  const packageJson = JSON.stringify(
    {
      name: pkgName,
      version: parsed.version || "1.0.0",
      description: `MCP server generated from ${parsed.title} OpenAPI ${parsed.specVersion}`,
      type: "module",
      bin: { [pkgName]: "./dist/index.js" },
      scripts: {
        build: "tsc",
        start: "node dist/index.js",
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

  const claudeConfig = JSON.stringify(
    {
      mcpServers: {
        [parsed.slug]: {
          command: "node",
          args: [`/absolute/path/to/${pkgName}/dist/index.js`],
          env: {
            [envBaseKey]: parsed.baseUrl,
            [envAuthKey]: "YOUR_API_KEY_HERE",
          },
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
          env: {
            [envBaseKey]: parsed.baseUrl,
            [envAuthKey]: "YOUR_API_KEY_HERE",
          },
        },
      },
    },
    null,
    2
  ) + "\n";

  const smokeTest = `import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

test("generated MCP server contains all ${selectedOps.length} expected tools and annotations", () => {
  const src = fs.readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  const expected = ${JSON.stringify(selectedOps.map((o) => o.toolName), null, 2)};
  for (const name of expected) {
    assert.ok(src.includes(JSON.stringify(name)), "Missing tool: " + name);
  }
  assert.match(src, /readOnlyHint/);
  assert.match(src, /destructiveHint/);
});
`;

  const toolListMd = selectedOps
    .map((o) => `- \`${o.toolName}\` (\`${o.method} ${o.path}\`): ${o.summary || o.description}`)
    .join("\n");

  const readmeMd = `# ${parsed.title} MCP Server

Generated automatically by **OpenAPI-MCP-Forge v1.1** from OpenAPI \`${parsed.specVersion}\`.

## Quick Start

\`\`\`bash
npm install
npm test
npm run build
\`\`\`

## Environment Variables

- \`${envBaseKey}\` (default: \`${parsed.baseUrl}\`)
- \`${envAuthKey}\` (required for authenticated endpoints)

## Connect to Claude Desktop / Cursor

Use \`claude_desktop_config.json\` or \`cursor-mcp.json\` and replace the absolute path and API credential placeholder.

## Generated Tools (${selectedOps.length})

${toolListMd}
`;

  return {
    "package.json": packageJson,
    "tsconfig.json": tsconfigJson,
    "src/index.ts": generateIndexTs(parsed, selectedOps, { packageName: pkgName }),
    "test/smoke.test.mjs": smokeTest,
    "claude_desktop_config.json": claudeConfig,
    "cursor-mcp.json": cursorConfig,
    "README.md": readmeMd,
  };
}

/* ---------------- Pure-JS Zero-Dependency ZIP Archive Builder ---------------- */

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function writeU16(arr, off, val) {
  arr[off] = val & 0xff;
  arr[off + 1] = (val >>> 8) & 0xff;
}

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
    writeU16(localHeader, 8, 0);
    writeU16(localHeader, 10, 0);
    writeU16(localHeader, 12, 0x5621);
    writeU32(localHeader, 14, e.crc);
    writeU32(localHeader, 18, e.dataBytes.length);
    writeU32(localHeader, 22, e.dataBytes.length);
    writeU16(localHeader, 26, e.nameBytes.length);
    writeU16(localHeader, 28, 0);
    localHeader.set(e.nameBytes, 30);

    localChunks.push(localHeader, e.dataBytes);

    const centralHeader = new Uint8Array(46 + e.nameBytes.length);
    writeU32(centralHeader, 0, 0x02014b50);
    writeU16(centralHeader, 4, 20);
    writeU16(centralHeader, 6, 20);
    writeU16(centralHeader, 8, 0x0800);
    writeU16(centralHeader, 10, 0);
    writeU16(centralHeader, 12, 0);
    writeU16(centralHeader, 14, 0x5621);
    writeU32(centralHeader, 16, e.crc);
    writeU32(centralHeader, 20, e.dataBytes.length);
    writeU32(centralHeader, 24, e.dataBytes.length);
    writeU16(centralHeader, 28, e.nameBytes.length);
    writeU16(centralHeader, 30, 0);
    writeU16(centralHeader, 32, 0);
    writeU16(centralHeader, 34, 0);
    writeU16(centralHeader, 36, 0);
    writeU32(centralHeader, 38, 0);
    writeU32(centralHeader, 42, offset);
    centralHeader.set(e.nameBytes, 46);
    centralChunks.push(centralHeader);

    offset += localHeader.length + e.dataBytes.length;
  }

  const centralSize = centralChunks.reduce((s, c) => s + c.length, 0);
  const eocd = new Uint8Array(22);
  writeU32(eocd, 0, 0x06054b50);
  writeU16(eocd, 4, 0);
  writeU16(eocd, 6, 0);
  writeU16(eocd, 8, entries.length);
  writeU16(eocd, 10, entries.length);
  writeU32(eocd, 12, centralSize);
  writeU32(eocd, 16, offset);
  writeU16(eocd, 20, 0);

  const out = new Uint8Array(offset + centralSize + eocd.length);
  let pos = 0;
  for (const ch of [...localChunks, ...centralChunks, eocd]) {
    out.set(ch, pos);
    pos += ch.length;
  }
  return out;
}
