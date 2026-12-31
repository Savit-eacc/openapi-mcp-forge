# OpenAPI-MCP-Forge

Compile any **OpenAPI 3.0 / 3.1** (or Swagger 2.0) JSON specification into a runnable **TypeScript Model Context Protocol (MCP) server** directly in the browser, with a deterministic **0-100 Agent-Readiness Audit** and **1-click `.zip` export**. Zero backend, zero uploads, zero external JS dependencies.

- **Live App:** https://savit-eacc.github.io/openapi-mcp-forge/
- **License:** MIT

## What It Generates

- `package.json` configured with `@modelcontextprotocol/sdk` and `zod`
- `tsconfig.json` (`NodeNext` ESM)
- `src/index.ts` with `McpServer`, `StdioServerTransport`, Zod-typed tool inputs, auth headers, and destructive-action markers (`[DESTRUCTIVE]`)
- `claude_desktop_config.json` and `cursor-mcp.json`
- `README.md` with exact setup instructions and generated tool inventory

## Deterministic 0-100 Agent-Readiness Audit

1. Explicit `operationId` coverage (20 pts)
2. Operation & parameter description quality (25 pts)
3. Authentication scheme clarity (20 pts)
4. 2xx response schema coverage (20 pts)
5. Destructive (`DELETE`) action documentation hygiene (15 pts)

## Verify Locally

```bash
node --test
```

Verifies OpenAPI parsing, audit scoring, valid generated JSON/TypeScript, and `unzip -t` integrity of the zero-dependency in-memory ZIP builder.
