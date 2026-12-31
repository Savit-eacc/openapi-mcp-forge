import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  auditAgentReadiness,
  buildZipUint8Array,
  generateMcpProject,
  parseOpenApiSpec,
} from "../src/compiler.mjs";

const SAMPLE_OPENAPI = {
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
            schema: { type: "integer" },
            description: "Maximum number of invoices to return.",
          },
        ],
        responses: {
          "200": {
            description: "Invoice list",
            content: { "application/json": { schema: { type: "object" } } },
          },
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
                  customerId: { type: "string", description: "Target customer identifier." },
                  amountCents: { type: "integer", description: "Total invoice amount in cents." },
                },
              },
            },
          },
        },
        responses: {
          "201": {
            description: "Created invoice",
            content: { "application/json": { schema: { type: "object" } } },
          },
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

test("parses OpenAPI 3.1, audits agent readiness, emits runnable MCP TS project, and builds valid ZIP", () => {
  const parsed = parseOpenApiSpec(JSON.stringify(SAMPLE_OPENAPI));
  assert.equal(parsed.slug, "ledgerpay-billing-api");
  assert.equal(parsed.operations.length, 3);
  assert.equal(parsed.auth.primary, "bearer");

  const audit = auditAgentReadiness(parsed);
  assert.ok(audit.score > 40 && audit.score < 100, `Unexpected score: ${audit.score}`);
  assert.equal(audit.checks.length, 5);
  assert.ok(audit.issues.length >= 1);

  const files = generateMcpProject(parsed);
  const pkg = JSON.parse(files["package.json"]);
  assert.equal(pkg.dependencies["@modelcontextprotocol/sdk"], "^1.12.0");
  assert.equal(pkg.dependencies.zod, "^3.24.2");
  JSON.parse(files["tsconfig.json"]);
  JSON.parse(files["claude_desktop_config.json"]);
  JSON.parse(files["cursor-mcp.json"]);

  const ts = files["src/index.ts"];
  assert.match(ts, /McpServer/);
  assert.match(ts, /StdioServerTransport/);
  assert.match(ts, /z\.enum\(\["draft", "open", "paid"\]\)/);
  assert.match(ts, /\[DESTRUCTIVE\]/);
  assert.match(ts, /encodeURIComponent/);

  const zipBytes = buildZipUint8Array(files);
  const tmpFile = path.join(os.tmpdir(), `mcp-forge-test-${Date.now()}.zip`);
  fs.writeFileSync(tmpFile, zipBytes);
  try {
    const out = execFileSync("unzip", ["-t", tmpFile], { encoding: "utf8" });
    assert.match(out, /No errors detected/);
    assert.match(out, /src\/index\.ts/);
    assert.match(out, /package\.json/);
  } finally {
    fs.unlinkSync(tmpFile);
  }
});
