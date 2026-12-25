/**
 * Both MCP protocol eras on one URL, against the Vectros API, over HTTP rather than stdio. Two legs:
 *
 * - the `--http` CLI (`vectros-mcp-server-http`), which serves every tool and carries no connector identity;
 * - the hosted entry point (`handleHostedMcpRequest`, in tests/hosted-host.mjs), given a connector identity and a tool
 *   filter the way a hosted connector is.
 *
 * Each leg is driven by three clients: the v1 SDK client (2025-era `initialize`), a v2 client pinned to 2026-07-28 and
 * a v2 client in `auto` mode. Every client must make a real tool call through the API and see the same tools; on the
 * hosted leg every client must also see the same identity text and only the filtered tools.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createServer, connect } from 'node:net';
import { dirname, resolve } from 'node:path';
import { Client as V1Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport as V1Transport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Client as V2Client, StreamableHTTPClientTransport as V2Transport } from '@modelcontextprotocol/client';
import { apiBaseUrl } from './api-base.js';

const PUBLISHED_SPEC = process.env.VECTROS_MCP_SMOKE_PACKAGE;
const MODERN = '2026-07-28';
const WINDOWS = process.platform === 'win32';
/** The exact version a published run asked for (`@vectros-ai/mcp-server@1.2.3`), when it named one. */
const PUBLISHED_VERSION = PUBLISHED_SPEC?.match(/@(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/)?.[1];
/** Every server version seen, across both legs: one run tests one build. */
const versionsSeen = new Set<string>();

interface Seen {
  client: string;
  protocolVersion: string | undefined;
  version: string | undefined;
  title: string | undefined;
  instructions: string | undefined;
  tools: Array<{ name: string; description?: string; annotations?: unknown }>;
}

function requireEnv(): { apiKey: string; apiBaseUrl: string } {
  const apiKey = process.env.VECTROS_API_KEY;
  if (!apiKey) throw new Error('smoke: VECTROS_API_KEY not set');
  return { apiKey, apiBaseUrl: apiBaseUrl() };
}

async function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const s = createServer();
    s.once('error', fail);
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => done(port));
    });
  });
}

async function waitForPort(port: number, child: ChildProcess, timeoutMs = 120_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`the server exited (${child.exitCode}) before listening`);
    const up = await new Promise<boolean>((done) => {
      const sock = connect(port, '127.0.0.1');
      sock.once('connect', () => { sock.destroy(); done(true); });
      sock.once('error', () => done(false));
    });
    if (up) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`nothing listened on ${port} within ${timeoutMs} ms`);
}

/**
 * Run `node <script>`, or the published package's bin through npx; in published mode `-c` keeps the package on PATH.
 * `publishedCommand` runs in `cwd` and carries no quotes, so it passes through a Windows shell unchanged. On Windows npx
 * is a .cmd file and needs the shell; elsewhere the child leads its own process group, so stop() ends npx and the
 * server it started together.
 */
function launch(
  localScript: string,
  published: { command: string; cwd?: string },
  env: Record<string, string>,
  stdout: 'pipe' | 'ignore',
): ChildProcess {
  const options = { env: { ...process.env, ...env }, stdio: ['ignore', stdout, 'pipe'] as ['ignore', 'pipe' | 'ignore', 'pipe'] };
  let child: ChildProcess;
  if (!PUBLISHED_SPEC) child = spawn('node', [localScript], options);
  else if (WINDOWS) child = spawn(`npx -y -p "${PUBLISHED_SPEC}" -c "${published.command}"`, { ...options, cwd: published.cwd, shell: true });
  else child = spawn('npx', ['-y', '-p', PUBLISHED_SPEC, '-c', published.command], { ...options, cwd: published.cwd, detached: true });
  child.stderr?.resume();
  return child;
}

function signal(child: ChildProcess, sig: NodeJS.Signals): void {
  if (child.pid === undefined || child.exitCode !== null) return;
  try {
    if (WINDOWS) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F']);
    else if (PUBLISHED_SPEC) process.kill(-child.pid, sig);
    else child.kill(sig);
  } catch {
    // already gone
  }
}

async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return;
  await new Promise<void>((done) => {
    child.once('exit', () => done());
    signal(child, 'SIGTERM');
    setTimeout(() => signal(child, 'SIGKILL'), 5_000).unref();
  });
}

/** List the tools, read the identity and make one real tool call, from one client. */
async function observe(label: string, url: URL, kind: 'v1' | 'v2-pin' | 'v2-auto'): Promise<Seen> {
  if (kind === 'v1') {
    const transport = new V1Transport(url);
    const client = new V1Client({ name: 'mcp-smoke-v1', version: '0.0.0' }, { capabilities: {} });
    await client.connect(transport);
    try {
      const call = await client.callTool({ name: 'list_schemas', arguments: {} });
      assert.notEqual(call.isError, true, `${label}: list_schemas through the API`);
      return {
        client: kind, protocolVersion: transport.protocolVersion, version: client.getServerVersion()?.version,
        title: client.getServerVersion()?.title, instructions: client.getInstructions(),
        tools: (await client.listTools()).tools,
      };
    } finally {
      await client.close();
    }
  }
  const transport = new V2Transport(url);
  const client = new V2Client(
    { name: `mcp-smoke-${kind}`, version: '0.0.0' },
    { versionNegotiation: { mode: kind === 'v2-pin' ? { pin: MODERN } : 'auto' } },
  );
  await client.connect(transport);
  try {
    const call = await client.callTool({ name: 'list_schemas', arguments: {} });
    assert.notEqual(call.isError, true, `${label}: list_schemas through the API`);
    return {
      client: kind, protocolVersion: transport.protocolVersion, version: client.getServerVersion()?.version,
      title: client.getServerVersion()?.title, instructions: client.getInstructions(),
      tools: (await client.listTools()).tools,
    };
  } finally {
    await client.close();
  }
}

async function allThree(label: string, url: URL): Promise<Seen[]> {
  const seen = [await observe(label, url, 'v1'), await observe(label, url, 'v2-pin'), await observe(label, url, 'v2-auto')];
  // Only the client and the negotiated version are logged: never a key, a header or a body.
  for (const s of seen) console.log(`${label}: ${s.client} negotiated ${s.protocolVersion} with server ${s.version}`);
  const [v1, pin, auto] = seen;
  for (const s of seen) {
    assert.ok(s.version, `${label}: ${s.client} reads a server version`);
    versionsSeen.add(s.version);
  }
  assert.equal(versionsSeen.size, 1, `one build answers every client on both legs (${[...versionsSeen].join(', ')})`);
  if (PUBLISHED_VERSION) assert.equal(v1.version, PUBLISHED_VERSION, `${label}: the run tests the version it asked for`);
  assert.ok(v1.protocolVersion && v1.protocolVersion < MODERN, `${label}: the v1 client stays in the 2025 era (${v1.protocolVersion})`);
  assert.equal(pin.protocolVersion, MODERN, `${label}: the pinned client is answered at ${MODERN}`);
  assert.equal(auto.protocolVersion, MODERN, `${label}: auto mode finds the modern era`);
  const shape = (s: Seen) => ({
    title: s.title,
    instructions: s.instructions,
    tools: s.tools.map((t) => ({ name: t.name, description: t.description, annotations: t.annotations })).sort((a, b) => a.name.localeCompare(b.name)),
  });
  assert.deepEqual(shape(pin), shape(v1), `${label}: the pinned v2 client sees what the v1 client sees`);
  assert.deepEqual(shape(auto), shape(v1), `${label}: the auto v2 client sees what the v1 client sees`);
  return seen;
}

test('the --http CLI answers both eras with the same tools', async () => {
  const { apiKey, apiBaseUrl } = requireEnv();
  const port = await freePort();
  const child = launch(resolve(process.cwd(), '../../packages/mcp-server/dist/cli-http.js'), { command: 'vectros-mcp-server-http' }, {
    VECTROS_API_KEY: apiKey,
    VECTROS_API_BASE_URL: apiBaseUrl,
    VECTROS_MCP_HTTP_HOST: '127.0.0.1',
    VECTROS_MCP_HTTP_PORT: String(port),
  }, 'ignore');
  try {
    await waitForPort(port, child);
    const [v1] = await allThree('http', new URL(`http://127.0.0.1:${port}/mcp`));
    assert.equal(v1.tools.length, 27, 'every tool');
    assert.equal(v1.title, undefined, 'no connector identity on the CLI');
    assert.equal(v1.instructions, undefined);
  } finally {
    await stop(child);
  }
});

test('the hosted entry point carries the connector identity and the tool filter identically in both eras', async () => {
  const { apiKey, apiBaseUrl } = requireEnv();
  const filter = ['current_identity', 'list_schemas', 'record_query'];
  const host = resolve(process.cwd(), 'tests/hosted-host.mjs');
  const child = launch(host, { command: 'node hosted-host.mjs', cwd: dirname(host) }, {
    VECTROS_API_KEY: apiKey,
    VECTROS_API_BASE_URL: apiBaseUrl,
    SMOKE_IDENTITY: JSON.stringify({ connectorName: 'Smoke "eras"', contextName: 'Smoke context' }),
    SMOKE_TOOLS: filter.join(','),
  }, 'pipe');
  try {
    const started = await new Promise<{ port: number; version: string }>((done, fail) => {
      const timer = setTimeout(() => fail(new Error('the hosted host did not start within 120 s')), 120_000);
      let buf = '';
      child.stdout?.on('data', (chunk: Buffer) => {
        buf += chunk.toString();
        const m = buf.match(/listening (\d+) version (\S+)/);
        if (m) { clearTimeout(timer); done({ port: Number(m[1]), version: m[2] }); }
      });
      child.once('exit', (code) => { clearTimeout(timer); fail(new Error(`the hosted host exited (${code})`)); });
    });
    const [v1] = await allThree('hosted', new URL(`http://127.0.0.1:${started.port}/mcp`));
    assert.equal(v1.version, started.version, 'the host loaded the build that answers');
    assert.equal(v1.title, 'Smoke "eras"');
    assert.equal(
      v1.instructions,
      'Vectros connector "Smoke \\"eras\\"" for the context "Smoke context". Every tool reads data in that context only, as the signed-in user.',
    );
    assert.deepEqual(v1.tools.map((t) => t.name).sort(), filter);
    for (const t of v1.tools) {
      assert.ok(t.description?.endsWith(' (Vectros connector "Smoke \\"eras\\"", context "Smoke context")'), `${t.name} carries the identity`);
    }
  } finally {
    await stop(child);
  }
});
