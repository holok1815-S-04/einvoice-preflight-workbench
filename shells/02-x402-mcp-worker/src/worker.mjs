import { Buffer } from 'node:buffer';
import {
  buildAndPreflightXRechnung,
  buildZatcaPhase2Preflight,
  decodeZatcaTlvBase64,
  parseMarketplaceSettlementCsv,
  splitMarketplaceOrderToCoretaxXml,
  LEGAL_BOUNDARY
} from '../../../packages/core-engine/index.mjs';

export const FOUNDER_BASE_WALLET = '0x2e707610da4574b0c1B48Aab66393738e1935d10';
export const BASE_MAINNET_CAIP2 = 'eip155:8453';
export const BASE_USDC_CONTRACT = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
export const DEFAULT_PRICE_ATOMIC_USDC = '10000'; // 0.01 USDC (6 decimals)

const toBase64 = (str) => Buffer.from(str, 'utf8').toString('base64');

export const MCP_TOOLS = [
  {
    name: 'preflight_de_xrechnung',
    description:
      'Deterministic Germany/EU EN 16931 XRechnung 3.0 UBL 2.1 XML generator & KoSIT BR-DE preflight validator ($0.01 Base USDC via x402 or B2B API Key).',
    inputSchema: {
      type: 'object',
      properties: {
        invoice: { type: 'object', description: 'Invoice header, Seller VAT/IBAN, Buyer Leitweg-ID & lines' }
      },
      required: ['invoice']
    }
  },
  {
    name: 'preflight_sa_zatca_phase2',
    description:
      'Stateless Saudi ZATCA Phase 2 UBL 2.1 canonical skeleton, SHA-256 PIH chain hash & TLV Tags 1-6 Base64 QR builder (zero CSID private-key custody).',
    inputSchema: {
      type: 'object',
      properties: {
        payload: { type: 'object', description: 'Seller name, 15-digit 3...3 VAT reg, ISO timestamp, UUID, totals & PIH' }
      },
      required: ['payload']
    }
  },
  {
    name: 'convert_id_coretax_marketplace',
    description:
      'Indonesia DJP Coretax XML converter with 16-digit NPWP/NIK leading-zero protection, 22-digit NITKU & Shopee/TikTok Shop order splitter.',
    inputSchema: {
      type: 'object',
      properties: {
        sellerNpwp: { type: 'string', description: '16-digit (or legacy 15-digit) Seller NPWP as string' },
        sellerBranchCode: { type: 'string', default: '000000' },
        orders: { type: 'array', items: { type: 'object' } },
        csvText: { type: 'string', description: 'Optional raw Shopee/TikTok CSV settlement export' }
      },
      required: ['sellerNpwp']
    }
  },
  {
    name: 'decode_zatca_qr_tlv',
    description: 'Decode a Base64 ZATCA Fatoora QR code into TLV Tags 1..9 for instant auditing.',
    inputSchema: {
      type: 'object',
      properties: {
        qrBase64: { type: 'string' }
      },
      required: ['qrBase64']
    }
  }
];

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, PAYMENT-SIGNATURE, X-PAYMENT',
  'Access-Control-Expose-Headers': 'PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-Compliance-Disclaimer',
  'X-Compliance-Disclaimer': LEGAL_BOUNDARY.headerToken
};

function jsonResponse(obj, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...CORS_HEADERS,
      ...extraHeaders
    }
  });
}

export function buildX402ChallengeResponse(resourceUrl, env = {}) {
  const wallet = env.FOUNDER_BASE_WALLET || FOUNDER_BASE_WALLET;
  const priceAtomic = env.PRICE_ATOMIC_USDC || DEFAULT_PRICE_ATOMIC_USDC;

  const challenge = {
    x402Version: 2,
    error:
      'PAYMENT_REQUIRED: Supply Authorization: Bearer <B2B_API_KEY> or x402 PAYMENT-SIGNATURE header (0.01 USDC on Base).',
    resource: {
      url: resourceUrl,
      description: 'Deterministic E-Invoice XML Preflight & Converter (DE XRechnung / SA ZATCA / ID Coretax)',
      mimeType: 'application/json'
    },
    accepts: [
      {
        scheme: 'exact',
        network: BASE_MAINNET_CAIP2,
        amount: priceAtomic,
        asset: BASE_USDC_CONTRACT,
        payTo: wallet,
        maxTimeoutSeconds: 60,
        extra: { name: 'USD Coin', version: '2' }
      }
    ],
    legal: LEGAL_BOUNDARY
  };

  return jsonResponse(challenge, 402, {
    'PAYMENT-REQUIRED': toBase64(JSON.stringify(challenge))
  });
}

function dispatchEngineTool(toolName, args = {}) {
  if (toolName === 'preflight_de_xrechnung' || args.mode === 'DE_XRECHNUNG') {
    return buildAndPreflightXRechnung(args.invoice || args.payload || args);
  }
  if (toolName === 'preflight_sa_zatca_phase2' || args.mode === 'SA_ZATCA') {
    return buildZatcaPhase2Preflight(args.payload || args);
  }
  if (toolName === 'decode_zatca_qr_tlv' || args.mode === 'DECODE_ZATCA_QR') {
    return decodeZatcaTlvBase64(args.qrBase64 || args.payload?.qrBase64);
  }
  if (toolName === 'convert_id_coretax_marketplace' || args.mode === 'ID_CORETAX') {
    const src = args.payload || args;
    const orders =
      Array.isArray(src.orders) && src.orders.length > 0
        ? src.orders
        : src.csvText
          ? parseMarketplaceSettlementCsv(src.csvText)
          : [];
    return splitMarketplaceOrderToCoretaxXml({
      sellerNpwp: src.sellerNpwp,
      sellerBranchCode: src.sellerBranchCode || '000000',
      orders
    });
  }
  return { ok: false, error: `Unknown tool or mode: ${toolName || args.mode}` };
}

// Lightweight in-memory fallback stores when running locally without Cloudflare KV bindings
const localFreeTrialIpCounter = new Map();
const localUsedNonces = new Set();

export default {
  async fetch(request, env = {}) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);

    if (request.method === 'GET' && (url.pathname === '/healthz' || url.pathname === '/api/gateway-info')) {
      return jsonResponse({
        status: 'online',
        service: 'compliance-x402-mcp-gateway',
        payToBaseWallet: env.FOUNDER_BASE_WALLET || FOUNDER_BASE_WALLET,
        network: BASE_MAINNET_CAIP2,
        usdcContract: BASE_USDC_CONTRACT,
        pricePerCallUsdc: '0.01',
        mcpToolsCount: MCP_TOOLS.length,
        legal: LEGAL_BOUNDARY
      });
    }

    if (request.method !== 'POST') {
      return jsonResponse({ error: 'Use POST for MCP JSON-RPC 2.0 or /api/v1/convert' }, 405);
    }

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return jsonResponse({ error: 'Invalid JSON request body' }, 400);
    }

    // 1. Free MCP Discovery Layer: initialize & tools/list are always free for mcp.so / agentic.market indexing
    if (body.jsonrpc === '2.0' && body.method === 'initialize') {
      return jsonResponse({
        jsonrpc: '2.0',
        id: body.id ?? null,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: {
            name: 'compliance-einvoice-x402-mcp',
            version: '1.0.0'
          }
        }
      });
    }

    if (body.jsonrpc === '2.0' && body.method === 'tools/list') {
      return jsonResponse({
        jsonrpc: '2.0',
        id: body.id ?? null,
        result: { tools: MCP_TOOLS }
      });
    }

    // 2. Free Single-Invoice Cold-Start Demo Layer (/api/preflight-free: max 3 single-record checks per IP/hour)
    if (url.pathname === '/api/preflight-free') {
      const clientIp = request.headers.get('CF-Connecting-IP') || request.headers.get('X-Forwarded-For') || 'local';
      const hourBucket = `${clientIp}:${Math.floor(Date.now() / 3600000)}`;
      const used = localFreeTrialIpCounter.get(hourBucket) || 0;
      if (used >= 3) {
        return buildX402ChallengeResponse(request.url, env);
      }
      // Hard-cap free preview to 1 order row so batch conversion always requires payment
      if (Array.isArray(body?.payload?.orders) && body.payload.orders.length > 1) {
        return jsonResponse(
          {
            ok: false,
            requireUpgrade: true,
            error: 'FREE_PREVIEW_SINGLE_RECORD_ONLY: Batch CSV/order conversion requires B2B License Key or x402 Base USDC.'
          },
          402
        );
      }
      localFreeTrialIpCounter.set(hourBucket, used + 1);
      const out = dispatchEngineTool(null, body);
      return jsonResponse({ ...out, freePreviewRemaining: 3 - (used + 1) }, 200);
    }

    // 3. Dual Monetization Gate (Human B2B API Key OR AI Agent x402 Base USDC EIP-3009 Signature)
    const authHeader = request.headers.get('Authorization') || '';
    const paymentSig = request.headers.get('PAYMENT-SIGNATURE') || request.headers.get('X-PAYMENT') || '';

    let paidVia = null;
    let remainingApiQuota = null;

    // Rail A: Bearer B2B / MoR API Key
    if (authHeader.startsWith('Bearer ')) {
      const apiKey = authHeader.slice(7).trim();
      if (env.API_KEYS && typeof env.API_KEYS.get === 'function') {
        const quotaRaw = await env.API_KEYS.get(apiKey);
        if (quotaRaw !== null && Number(quotaRaw) > 0) {
          remainingApiQuota = Number(quotaRaw) - 1;
          await env.API_KEYS.put(apiKey, String(remainingApiQuota));
          paidVia = 'B2B_API_KEY';
        }
      } else if (env.STATIC_PRO_KEY && apiKey === env.STATIC_PRO_KEY) {
        paidVia = 'B2B_API_KEY';
      }
    }

    // Rail B: x402 Base USDC Micropayment (Replay protection + Facilitator /verify -> compute -> /settle)
    let verifiedFacilitatorObj = null;
    const fetcher = env.facilitatorFetch || globalThis.fetch;

    if (!paidVia && paymentSig) {
      const nonceKey = `nonce:${paymentSig}`;
      const alreadyUsed =
        env.USED_NONCES && typeof env.USED_NONCES.get === 'function'
          ? await env.USED_NONCES.get(nonceKey)
          : localUsedNonces.has(nonceKey);

      if (alreadyUsed) {
        return jsonResponse({ ok: false, error: 'X402_REPLAY_DETECTED: Payment signature already consumed' }, 402);
      }

      const facilitatorBase = env.FACILITATOR_URL || 'https://x402.org/facilitator';
      const verifyResp = await fetcher(`${facilitatorBase}/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          paymentSignature: paymentSig,
          payTo: env.FOUNDER_BASE_WALLET || FOUNDER_BASE_WALLET,
          amount: env.PRICE_ATOMIC_USDC || DEFAULT_PRICE_ATOMIC_USDC,
          network: BASE_MAINNET_CAIP2,
          asset: BASE_USDC_CONTRACT
        })
      });

      if (verifyResp && verifyResp.ok) {
        verifiedFacilitatorObj = await verifyResp.json();
        if (env.USED_NONCES && typeof env.USED_NONCES.put === 'function') {
          await env.USED_NONCES.put(nonceKey, '1', { expirationTtl: 86400 });
        } else {
          localUsedNonces.add(nonceKey);
        }
        paidVia = 'X402_BASE_USDC';
      }
    }

    if (!paidVia) {
      return buildX402ChallengeResponse(request.url, env);
    }

    // 4. Execute Deterministic Core Engine
    let engineResult;
    if (body.jsonrpc === '2.0' && body.method === 'tools/call') {
      engineResult = dispatchEngineTool(body.params?.name, body.params?.arguments || {});
    } else {
      engineResult = dispatchEngineTool(null, body);
    }

    // 5. Iron Rule: Settle x402 on-chain BEFORE delivering 200 payload!
    const extraHeaders = {};
    if (paidVia === 'X402_BASE_USDC') {
      const facilitatorBase = env.FACILITATOR_URL || 'https://x402.org/facilitator';
      const settleResp = await fetcher(`${facilitatorBase}/settle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          paymentSignature: paymentSig,
          verification: verifiedFacilitatorObj,
          payTo: env.FOUNDER_BASE_WALLET || FOUNDER_BASE_WALLET
        })
      });
      if (!settleResp || !settleResp.ok) {
        return jsonResponse({ ok: false, error: 'X402_ONCHAIN_SETTLEMENT_FAILED' }, 402);
      }
      const receipt = await settleResp.json();
      extraHeaders['PAYMENT-RESPONSE'] = toBase64(JSON.stringify(receipt));
    }

    if (body.jsonrpc === '2.0') {
      return jsonResponse(
        {
          jsonrpc: '2.0',
          id: body.id ?? null,
          result: {
            content: [{ type: 'text', text: JSON.stringify({ ...engineResult, paidVia, remainingApiQuota }) }],
            isError: !engineResult.ok
          }
        },
        200,
        extraHeaders
      );
    }

    return jsonResponse({ ...engineResult, paidVia, remainingApiQuota }, 200, extraHeaders);
  }
};
