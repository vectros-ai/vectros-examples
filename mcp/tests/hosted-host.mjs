/**
 * A minimal host for the hosted entry point (`handleHostedMcpRequest`), run by 24-protocol-eras.spec.ts as a child
 * process. It serves one URL on 127.0.0.1 and answers each request with the credential, identity and tool filter it was
 * started with. It prints `listening <port> version <package version>` once ready.
 *
 * The package is loaded from, in order: VECTROS_MCP_HOSTED_MODULE (a path to its dist/index.mjs); the copy `npx -p`
 * installed (found through PATH, the published mode); the local build. In the published mode
 * (VECTROS_MCP_SMOKE_PACKAGE set) the local build is never used: a run that cannot find the installed copy fails.
 */
import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

function modulePath() {
  if (process.env.VECTROS_MCP_HOSTED_MODULE) return process.env.VECTROS_MCP_HOSTED_MODULE;
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir.endsWith(join('node_modules', '.bin'))) continue;
    const candidate = join(dirname(dir), '@vectros-ai', 'mcp-server', 'dist', 'index.mjs');
    if (existsSync(candidate)) return candidate;
  }
  if (process.env.VECTROS_MCP_SMOKE_PACKAGE) {
    throw new Error('hosted-host: published mode, but no installed @vectros-ai/mcp-server was found on PATH');
  }
  return fileURLToPath(new URL('../../../packages/mcp-server/dist/index.mjs', import.meta.url));
}

const entry = modulePath();
const { version } = JSON.parse(readFileSync(join(dirname(entry), '..', 'package.json'), 'utf8'));
const { handleHostedMcpRequest } = await import(pathToFileURL(entry).href);
const credential = process.env.VECTROS_API_KEY;
if (!credential) throw new Error('hosted-host: VECTROS_API_KEY not set');
// The spec that starts this host has already checked the URL (tests/api-base.ts); there is no default here either.
const apiBaseUrl = process.env.VECTROS_API_BASE_URL;
if (!apiBaseUrl) throw new Error('hosted-host: VECTROS_API_BASE_URL not set');
const identity = process.env.SMOKE_IDENTITY ? JSON.parse(process.env.SMOKE_IDENTITY) : undefined;
const tools = process.env.SMOKE_TOOLS ? process.env.SMOKE_TOOLS.split(',') : undefined;

// Only for a dry run of the spec against a local fake API; a run against the real API never sets it.
const allowLoopbackBaseUrl = process.env.SMOKE_ALLOW_LOOPBACK_BASE_URL === '1';

const server = createServer((req, res) => {
  handleHostedMcpRequest(req, res, { credential, apiBaseUrl, identity, tools, allowLoopbackBaseUrl }).catch((err) => {
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end(String(err));
  });
});
server.listen(0, '127.0.0.1', () => {
  process.stdout.write(`listening ${server.address().port} version ${version}\n`);
});
process.on('SIGTERM', () => server.close(() => process.exit(0)));
