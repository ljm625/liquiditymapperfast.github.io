import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { StartGate, requestUrl } from '../src/server/v2/start.mts';

async function listen(server: http.Server): Promise<string> {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
async function stopServer(server: http.Server): Promise<void> {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
/** A request with headers a fetch may not send (an Origin of another site). */
function ask(base: string, pathname: string, method: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(`${base}${pathname}`, { method, headers }, res => {
      let body = '';
      res.on('data', chunk => { body += String(chunk); });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end(method === 'GET' ? undefined : '{}');
  });
}

test('the door for AI apps waits at the start\'s gate with the data plane, and health says from the start that it is open', async () => {
  const server = http.createServer((req, res) => { res.statusCode = 404; res.end(`legacy ${req.url}`); });
  const gate = new StartGate(server, { holdMs: 10_000, held: ['/mcp'], health: () => ({ ok: true, mcp: '/mcp' }) });
  const base = await listen(server);
  const refused: string[] = [];
  try {
    assert.deepEqual(JSON.parse((await ask(base, '/api/health', 'GET')).body), { ok: true, mcp: '/mcp' }, 'health at once, the door named');
    assert.deepEqual(await ask(base, '/elsewhere', 'GET'), { status: 404, body: 'legacy /elsewhere' }, 'the legacy routes at once');
    let answered = false;
    const door = ask(base, '/mcp', 'POST', { 'content-type': 'application/json' }).then(reply => { answered = true; return reply; });
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(answered, false, 'the door waits for the recordings, never the legacy 404');
    assert.equal(gate.waiting, 1);
    gate.ready({
      handle(req, res) {
        const path = requestUrl(req)?.pathname;
        if (path === '/mcp') { res.end('door'); return true; }
        if (path === '/api/health') { res.end('{"from":"the data plane"}'); return true; }
        return false;
      },
      upgrade() { /* no socket here */ },
      mcpRefused(path, reason) { refused.push(`${path}: ${reason}`); },
    });
    assert.deepEqual(await door, { status: 200, body: 'door' }, 'answered once they are read');
    assert.deepEqual(JSON.parse((await ask(base, '/api/health', 'GET')).body), { from: 'the data plane' }, 'then the data plane answers health');
    const other = await ask(base, '/mcp', 'POST', { origin: 'https://another.example', 'content-type': 'application/json' });
    assert.equal(other.status, 403, 'another site is refused at the door');
    assert.deepEqual(refused, ['/mcp: cross-origin request'], 'and the refusal is said where the door says it');
  } finally {
    gate.close();
    await stopServer(server);
  }
});

test('a gate with no door holds no other path, and the legacy route answers health', async () => {
  const server = http.createServer((req, res) => { res.statusCode = 404; res.end(`legacy ${req.url}`); });
  const gate = new StartGate(server, { holdMs: 10_000 });
  const base = await listen(server);
  try {
    assert.deepEqual(await ask(base, '/mcp', 'POST', { 'content-type': 'application/json' }), { status: 404, body: 'legacy /mcp' });
    assert.deepEqual(await ask(base, '/api/health', 'GET'), { status: 404, body: 'legacy /api/health' });
    assert.equal(gate.waiting, 0);
  } finally {
    gate.close();
    await stopServer(server);
  }
});
