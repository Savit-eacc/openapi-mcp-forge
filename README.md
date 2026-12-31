# OpenAPI-MCP-Forge v1.1

Compile any **OpenAPI 3.0 / 3.1** (or Swagger 2.0) **JSON or YAML** specification into a runnable **TypeScript Model Context Protocol (MCP) server** directly in the browser, with a deterministic **0-100 Agent-Readiness Audit**, endpoint subset selector, live LLM prompt-token estimate, MCP safety annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`), generated smoke test, and **1-click `.zip` export**. Zero backend, zero uploads, zero external JS dependencies.

- **Live App:** https://savit-eacc.github.io/openapi-mcp-forge/
- **License:** MIT

## What It Generates

- `package.json` (`@modelcontextprotocol/sdk` + `zod` + `npm test`)
- `tsconfig.json` (`NodeNext` ESM)
- `src/index.ts` (`McpServer`, `StdioServerTransport`, Zod-typed tool inputs, auth headers, and MCP tool annotations)
- `test/smoke.test.mjs` (verifies all expected tools and safety annotations)
- `claude_desktop_config.json` and `cursor-mcp.json`
- `README.md` with setup instructions and generated tool inventory

## Verify Locally

```bash
node --test
```

Validates JSON + YAML OpenAPI 3.1 parsing, audit scoring, Markdown report generation, token estimation, endpoint filtering, MCP safety annotations, and `unzip -t` integrity of the zero-dependency ZIP archive.
