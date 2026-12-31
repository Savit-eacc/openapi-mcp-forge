import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  auditAgentReadiness,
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

const SAMPLE_OPENAPI_YAML = `
openapi: "3.1.0"
# Sample YAML OpenAPI spec for MCP Forge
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

test("JSON OpenAPI 3.1: audit, MCP annotations, smoke test, markdown report, and valid ZIP", () => {
  const parsed = parseOpenApiSpec(JSON.stringify(SAMPLE_OPENAPI_JSON));
  assert.equal(parsed.slug, "ledgerpay-billing-api");
  assert.equal(parsed.operations.length, 3);

  const audit = auditAgentReadiness(parsed);
  assert.ok(audit.score > 40 && audit.score < 100);
  const md = generateAuditMarkdown(parsed, audit);
  assert.match(md, /Overall Score:/);

  const tok = estimateToolTokens(parsed.operations);
  assert.ok(tok.tokens > 50);

  // Filter subset to 2 endpoints
  const files = generateMcpProject(parsed, { selectedToolNames: ["listinvoices", "delete_invoices_id"] });
  const ts = files["src/index.ts"];
  assert.match(ts, /"listinvoices"/);
  assert.doesNotMatch(ts, /"createinvoice"/);
  assert.match(ts, /readOnlyHint: true/);
  assert.match(ts, /destructiveHint: true/);
  assert.ok(files["test/smoke.test.mjs"], "Missing smoke test file");

  const zipBytes = buildZipUint8Array(files);
  const tmpFile = path.join(os.tmpdir(), `mcp-forge-v11-${Date.now()}.zip`);
  fs.writeFileSync(tmpFile, zipBytes);
  try {
    const out = execFileSync("unzip", ["-t", tmpFile], { encoding: "utf8" });
    assert.match(out, /No errors detected/);
    assert.match(out, /test\/smoke\.test\.mjs/);
  } finally {
    fs.unlinkSync(tmpFile);
  }
});

test("YAML OpenAPI 3.1: parses nested maps, lists, enums, comments, and API key auth", () => {
  const parsed = parseOpenApiSpec(SAMPLE_OPENAPI_YAML);
  assert.equal(parsed.title, "DispatchFlow YAML API");
  assert.equal(parsed.auth.primary, "apiKey");
  assert.equal(parsed.auth.headerName, "X-API-Key");
  assert.equal(parsed.operations.length, 2);

  const listOp = parsed.operations.find((o) => o.toolName === "listjobs");
  assert.ok(listOp);
  assert.deepEqual(listOp.parameters[0].enumValues, ["queued", "active", "done"]);
  assert.equal(listOp.readOnly, true);

  const delOp = parsed.operations.find((o) => o.toolName === "canceljob");
  assert.ok(delOp);
  assert.equal(delOp.destructive, true);

  const audit = auditAgentReadiness(parsed);
  assert.ok(audit.score >= 90, `Expected high score for clean YAML spec, got ${audit.score}`);
});
