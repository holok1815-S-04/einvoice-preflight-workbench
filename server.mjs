import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import workerGateway from './shells/02-x402-mcp-worker/src/worker.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3995);

const env = {
  FOUNDER_BASE_WALLET: process.env.FOUNDER_BASE_WALLET || '0x2e707610da4574b0c1B48Aab66393738e1935d10',
  PRICE_ATOMIC_USDC: process.env.PRICE_ATOMIC_USDC || '10000',
  STATIC_PRO_KEY: process.env.STATIC_PRO_KEY || 'B2B-DEMO-PRO-2026'
};

export function createWorkbenchServer(customEnv = env) {
  return http.createServer(async (req, res) => {
    try {
      const host = req.headers.host || `127.0.0.1:${PORT}`;
      const fullUrl = new URL(req.url || '/', `http://${host}`);

      if (req.method === 'GET' && (fullUrl.pathname === '/' || fullUrl.pathname === '/index.html')) {
        const html = await fs.readFile(path.join(__dirname, 'public', 'index.html'), 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }

      const chunks = [];
      for await (const c of req) chunks.push(c);
      const rawBody = chunks.length > 0 ? Buffer.concat(chunks) : undefined;

      const webReq = new Request(fullUrl.toString(), {
        method: req.method,
        headers: req.headers,
        body: req.method === 'GET' || req.method === 'HEAD' ? undefined : rawBody
      });

      const webResp = await workerGateway.fetch(webReq, customEnv);
      const respHeaders = {};
      webResp.headers.forEach((v, k) => {
        respHeaders[k] = v;
      });
      const buf = Buffer.from(await webResp.arrayBuffer());
      res.writeHead(webResp.status, respHeaders);
      res.end(buf);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: err.message }));
    }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const srv = createWorkbenchServer();
  srv.listen(PORT, '127.0.0.1', () => {
    console.log(`[Compliance Cashflow Engine] Workbench + x402 MCP Gateway listening on http://127.0.0.1:${PORT}`);
  });
}
