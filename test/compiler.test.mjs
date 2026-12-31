import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  auditAgentReadiness,
  buildToolDryRun,
  buildZipUint8Array,
  estimateToolTokens,
  generateAuditMarkdown,
  generateMcpProject,
  parseOpenApiSpec,
} from "../src/compiler.mjs";

const SAMPLE_OPENAPI_JSON = {
  openapi: "3.1.0",
  info: { title: "LedgerPay Billing API", version: "2.1.0" },
  servers: [{ url: "https://api.ledgerpay.example/v2" }],
  components: {
    securitySchemes: {
      bearerAuth: { type: "http", scheme: "bearer" },
    },
  },
  paths: {
    "/invoices": {
      get: {
        operationId: "listInvoices",
        summary: "List customer invoices",
        description: "Returns paginated invoices filtered by payment status and customer ID.",
        parameters: [
          {
            name: "status",
            in: "query",
            schema: { type: "string", enum: ["draft", "open", "paid"] },
            description: "Filter invoices by lifecycle state.",
          },
          {
            name: "limit",
            in: "query",
            schema: { type: "integer", minimum: 1, maximum: 100 },
            description: "Maximum number of invoices to return.",
          },
        ],
        responses: {
          "200": { description: "Invoice list", content: { "application/json": { schema: { type: "object" } } } },
        },
      },
      post: {
        operationId: "createInvoice",
        summary: "Create invoice",
        description: "Creates a draft invoice for an existing customer account.",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["customerId", "amountCents"],
                properties: {
                  customerId: { type: "string", format: "uuid", description: "Target customer identifier." },
                  amountCents: { type: "integer", minimum: 50, description: "Total invoice amount in cents." },
                },
              },
            },
          },
        },
        responses: {
          "201": { description: "Created invoice", content: { "application/json": { schema: { type: "object" } } } },
        },
      },
    },
    "/invoices/{id}": {
      delete: {
        summary: "Void invoice",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: { "204": { description: "Voided" } },
      },
    },
  },
};

const SAMPLE_OPENAPI_YAML = `
openapi: "3.1.0"
info:
  title: DispatchFlow YAML API
  version: "1.2.0"
servers:
  - url: https://api.dispatchflow.example/v1
components:
  securitySchemes:
    apiKeyAuth:
      type: apiKey
      in: header
      name: X-API-Key
paths:
  /jobs:
    get:
      operationId: listJobs
      summary: List dispatch jobs
      description: Returns active and scheduled field service jobs.
      parameters:
        - name: status
          in: query
          description: Current job status filter.
          schema:
            type: string
            enum: [queued, active, done]
      responses:
        "200":
          description: Job list
          content:
            application/json:
              schema:
                type: object
  /jobs/{jobId}:
    delete:
      operationId: cancelJob
      summary: Cancel dispatch job
      description: Permanently cancels a queued job after explicit user confirmation.
      parameters:
        - name: jobId
          in: path
          required: true
          description: Target job ID.
          schema:
            type: string
      responses:
        "200":
          description: Cancelled
          content:
            application/json:
              schema:
                type: object
`;

const SAMPLE_NESTED_SPEC = {
  openapi: "3.1.0",
  info: { title: "Nested Pay API", version: "3.0.0" },
  servers: [{ url: "https://api.nested.example/v3" }],
  components: {
    securitySchemes: {
      queryKey: { type: "apiKey", in: "query", name: "api_key" },
    },
    schemas: {
      Meta: {
        type: "object",
        required: ["reqId"],
        properties: {
          reqId: { type: "string", format: "uuid", description: "Idempotency UUID." },
        },
      },
      Card: {
        type: "object",
        required: ["kind", "last4"],
        properties: {
          kind: { type: "string", enum: ["card"] },
          last4: { type: "string", minLength: 4, maxLength: 4 },
        },
      },
      Ach: {
        type: "object",
        required: ["kind", "routing"],
        properties: {
          kind: { type: "string", enum: ["ach"] },
          routing: { type: "string" },
        },
      },
      IntentBody: {
        allOf: [
          { $ref: "#/components/schemas/Meta" },
          {
            type: "object",
            required: ["email", "items", "source"],
            properties: {
              email: { type: "string", format: "email", description: "Customer email." },
              items: {
                type: "array",
                description: "Line items.",
                items: {
                  type: "object",
                  required: ["sku", "qty"],
                  properties: {
                    sku: { type: "string" },
                    qty: { type: "integer", minimum: 1 },
                  },
                },
              },
              source: {
                oneOf: [
                  { $ref: "#/components/schemas/Card" },
                  { $ref: "#/components/schemas/Ach" },
                ],
              },
            },
          },
        ],
      },
    },
  },
  paths: {
    "/intents": {
      post: {
        operationId: "createIntent",
        description: "Creates a nested payment intent.",
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/IntentBody" } } },
        },
        responses: { "201": { description: "Created", content: { "application/json": { schema: { type: "object" } } } } },
      },
    },
  },
};

test("1) JSON OpenAPI 3.1: dual transport, retry/timeout, isError, and 11-file valid ZIP", () => {
  const parsed = parseOpenApiSpec(JSON.stringify(SAMPLE_OPENAPI_JSON));
  assert.equal(parsed.slug, "ledgerpay-billing-api");
  assert.equal(parsed.operations.length, 3);

  const audit = auditAgentReadiness(parsed);
  assert.ok(audit.score > 40 && audit.score < 100);
  assert.match(generateAuditMarkdown(parsed, audit), /Overall Score:/);
  assert.ok(estimateToolTokens(parsed.operations).tokens > 50);

  const files = generateMcpProject(parsed, {
    selectedToolNames: ["listinvoices", "delete_invoices_id"],
    transport: "dual",
  });
  const ts = files["src/index.ts"];
  assert.match(ts, /StreamableHTTPServerTransport/);
  assert.match(ts, /StdioServerTransport/);
  assert.match(ts, /AbortSignal\.timeout/);
  assert.match(ts, /RETRYABLE_STATUS/);
  assert.match(ts, /isError: true/);
  assert.match(ts, /readOnlyHint: true/);
  assert.match(ts, /destructiveHint: true/);
  assert.doesNotMatch(ts, /"createinvoice"/);

  const expectedFiles = [
    "package.json",
    "tsconfig.json",
    "src/index.ts",
    "test/smoke.test.mjs",
    "Dockerfile",
    ".env.example",
    "claude_desktop_config.json",
    ".cursor/mcp.json",
    ".vscode/mcp.json",
    ".github/workflows/ci.yml",
    "README.md",
  ];
  assert.deepEqual(Object.keys(files).sort(), expectedFiles.sort());

  const zipBytes = buildZipUint8Array(files);
  const tmpFile = path.join(os.tmpdir(), `mcp-forge-v20-${Date.now()}.zip`);
  fs.writeFileSync(tmpFile, zipBytes);
  try {
    const out = execFileSync("unzip", ["-t", tmpFile], { encoding: "utf8" });
    assert.match(out, /No errors detected/);
    assert.match(out, /Dockerfile/);
    assert.match(out, /\.vscode\/mcp\.json/);
    assert.match(out, /\.github\/workflows\/ci\.yml/);
  } finally {
    fs.unlinkSync(tmpFile);
  }
});

test("2) YAML OpenAPI 3.1: nested maps, lists, enums, apiKey header auth, stdio-only mode", () => {
  const parsed = parseOpenApiSpec(SAMPLE_OPENAPI_YAML);
  assert.equal(parsed.auth.primary, "apiKey");
  assert.equal(parsed.auth.headerName, "X-API-Key");
  const files = generateMcpProject(parsed, { transport: "stdio" });
  assert.doesNotMatch(files["src/index.ts"], /StreamableHTTPServerTransport/);
  assert.match(files["src/index.ts"], /StdioServerTransport/);
  assert.ok(auditAgentReadiness(parsed).score >= 90);
});

test("3) Deep nested $ref + allOf + oneOf + typed arrays + formats + query apiKey + Basic auth", () => {
  const parsed = parseOpenApiSpec(JSON.stringify(SAMPLE_NESTED_SPEC));
  const files = generateMcpProject(parsed, { transport: "dual" });
  const ts = files["src/index.ts"];
  assert.match(ts, /url\.searchParams\.set\("api_key", API_CREDENTIAL\)/);
  assert.match(ts, /\.email\(\)/);
  assert.match(ts, /\.uuid\(\)/);
  assert.match(ts, /z\.array\(z\.object\(/);
  assert.match(ts, /z\.union\(\[/);

  const basicSpec = {
    ...SAMPLE_NESTED_SPEC,
    components: {
      ...SAMPLE_NESTED_SPEC.components,
      securitySchemes: { basicAuth: { type: "http", scheme: "basic" } },
    },
  };
  const basicFiles = generateMcpProject(parseOpenApiSpec(basicSpec));
  assert.match(basicFiles["src/index.ts"], /Authorization.*Basic /);
});

test("4) buildToolDryRun: valid call, missing required validation, JSON-RPC 2.0, curl output", () => {
  const parsed = parseOpenApiSpec(JSON.stringify(SAMPLE_OPENAPI_JSON));
  const postOp = parsed.operations.find((o) => o.toolName === "createinvoice");

  const valid = buildToolDryRun(parsed, postOp, {
    customerId: "550e8400-e29b-41d4-a716-446655440000",
    amountCents: 2500,
  });
  assert.equal(valid.validationErrors.length, 0);
  assert.equal(valid.jsonRpcRequest.method, "tools/call");
  assert.equal(valid.jsonRpcRequest.params.arguments.amountCents, 2500);
  assert.match(valid.curlCommand, /curl -X POST/);
  assert.match(valid.curlCommand, /Authorization: Bearer/);

  const invalid = buildToolDryRun(parsed, postOp, { amountCents: "not-a-number" });
  assert.ok(invalid.validationErrors.some((e) => e.includes("customerId")));
  assert.ok(invalid.validationErrors.some((e) => e.includes("amountCents")));
});

test("5) Cycle-safe recursive $ref does not overflow stack", () => {
  const cyclicSpec = {
    openapi: "3.1.0",
    info: { title: "Cyclic Tree API", version: "1.0.0" },
    servers: [{ url: "https://api.tree.example" }],
    components: {
      schemas: {
        Node: {
          type: "object",
          properties: {
            label: { type: "string" },
            child: { $ref: "#/components/schemas/Node" },
          },
        },
      },
    },
    paths: {
      "/nodes": {
        post: {
          operationId: "createNode",
          requestBody: {
            required: true,
            content: { "application/json": { schema: { $ref: "#/components/schemas/Node" } } },
          },
          responses: { "200": { description: "OK" } },
        },
      },
    },
  };
  const parsed = parseOpenApiSpec(cyclicSpec);
  const files = generateMcpProject(parsed);
  assert.match(files["src/index.ts"], /"createNode"|createnode/i);
  assert.match(files["src/index.ts"], /z\.record\(z\.any\(\)\)/);
});
