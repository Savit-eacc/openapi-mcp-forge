# OpenAPI-MCP-Forge v2.0

Zero-dependency browser-native compiler that converts any **OpenAPI 3.0/3.1 JSON or YAML** specification (including nested `$ref`, `allOf`, and `oneOf`) into a production **dual-transport TypeScript MCP server** (`stdio` + `Streamable HTTP`) with interactive JSON-RPC dry-run simulation and 11-file `.zip` export.

- **Live App:** https://savit-eacc.github.io/openapi-mcp-forge/
- **Repository:** https://github.com/Savit-eacc/openapi-mcp-forge

## What v2.0 Generates (11 Production Files)

- `src/index.ts`: Dual-transport MCP server (`StdioServerTransport` + `StreamableHTTPServerTransport`), strict recursive Zod schemas, Bearer/OAuth2/Basic/API-key auth (header or query), `AbortSignal.timeout`, exponential retry backoff on `429/502/503/504`, modern tool annotations, and LLM-recoverable `isError: true` guards.
- `package.json`, `tsconfig.json`, `test/smoke.test.mjs`
- `Dockerfile` (multi-stage `node:22-alpine`), `.env.example`, `.github/workflows/ci.yml`
- `claude_desktop_config.json`, `.cursor/mcp.json`, `.vscode/mcp.json`, `README.md`

## Run Tests Locally

```bash
node --test
```

All `5 / 5` automated tests verify JSON/YAML parsing, recursive `$ref`/`allOf`/`oneOf`, cycle safety, dual-transport emission, interactive dry-run validation, and `unzip -t` archive integrity.

## License

MIT
