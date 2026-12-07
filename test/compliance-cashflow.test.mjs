import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  LEGAL_BOUNDARY,
  ZATCA_GENESIS_PIH_BASE64,
  buildAndPreflightXRechnung,
  buildZatcaPhase2Preflight,
  decodeZatcaTlvBase64,
  sanitize16DigitNpwp,
  parseMarketplaceSettlementCsv,
  splitMarketplaceOrderToCoretaxXml
} from '../packages/core-engine/index.mjs';

import { FREE_TRIAL_MAX_ITEMS, runApifyPpeBatch } from '../shells/01-apify-ppe-actor/src/main.mjs';
import workerGateway, {
  FOUNDER_BASE_WALLET,
  BASE_MAINNET_CAIP2,
  BASE_USDC_CONTRACT
} from '../shells/02-x402-mcp-worker/src/worker.mjs';
import {
  scoreConfluencePageAiReadiness,
  sanitizeStaleDocs
} from '../shells/03-forge-confluence/src/index.mjs';
import { auditHtmlForBrokenCtas } from '../shells/04-sniper-outreach/hk-broken-cta-hunter.mjs';
import { createWorkbenchServer } from '../server.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test('Legal Safety Boundary: engine is strictly frozen as stateless non-ASP developer workbench', () => {
  assert.equal(Object.isFrozen(LEGAL_BOUNDARY), true);
  assert.equal(LEGAL_BOUNDARY.licensedAsp, false);
  assert.equal(LEGAL_BOUNDARY.privateKeyCustody, false);
  assert.equal(LEGAL_BOUNDARY.governmentApiSubmission, false);
});

test('Core 1 (Germany XRechnung 3.0 / EN 16931): generates compliant UBL 2.1 XML & catches BR-DE/BR-CO violations', () => {
  const validOut = buildAndPreflightXRechnung({
    invoiceNumber: 'XR-2026-101',
    issueDate: '2026-12-07',
    buyerReference: '04011000-12345-03',
    sellerName: 'Precision Tools GmbH',
    sellerVatId: 'DE123456789',
    sellerIban: 'DE89 3704 0044 0532 0130 00',
    sellerContactPhone: '+49-30-123456',
    sellerContactEmail: 'rechnung@precision.de',
    buyerName: 'Maschinenbau Nord AG',
    vatRatePercent: 19,
    taxAmount: 190.0,
    payableAmount: 1190.0,
    lines: [{ id: '1', name: 'CNC Spindle Calibration', qty: 2, unitPrice: 500, lineNet: 1000 }]
  });

  assert.equal(validOut.ok, true);
  assert.match(validOut.xml, /urn:xeinkauf\.de:kosit:xrechnung_3\.0/);
  assert.match(validOut.xml, /<cbc:BuyerReference>04011000-12345-03<\/cbc:BuyerReference>/);
  assert.match(validOut.xml, /<cbc:PayableAmount currencyID="EUR">1190\.00<\/cbc:PayableAmount>/);

  const badOut = buildAndPreflightXRechnung({
    invoiceNumber: 'XR-BAD',
    issueDate: '2026-12-07',
    buyerReference: '',
    sellerName: 'Test GmbH',
    buyerName: 'Buyer AG',
    sellerVatId: '123456789', // missing ISO prefix
    sellerIban: 'INVALID',
    vatRatePercent: 19,
    taxAmount: 999.99, // wrong VAT math
    lines: [{ qty: 1, unitPrice: 100, lineNet: 100 }]
  });

  assert.equal(badOut.ok, false);
  assert.ok(badOut.errors.some((e) => e.includes('BR-DE-15')));
  assert.ok(badOut.errors.some((e) => e.includes('BR-CO-09')));
  assert.ok(badOut.errors.some((e) => e.includes('BR-DE-23-a')));
  assert.ok(badOut.errors.some((e) => e.includes('BR-CO-14')));
});

test('Core 2 (Saudi ZATCA Phase 2): chains SHA-256 PIH across invoices & round-trip decodes TLV Base64 QR', () => {
  const rejected = buildZatcaPhase2Preflight({
    sellerName: 'Riyadh Tech LLC',
    vatRegistrationNumber: '123456789012345', // does not start/end with 3
    issueTimestampIso: '2026-12-07T18:00:00Z',
    invoiceUuid: '8e6000cf-1a98-4174-b3e7-b5d5954bc10d',
    totalWithVat: 115,
    vatTotal: 15
  });
  assert.equal(rejected.ok, false);
  assert.ok(rejected.errors.some((e) => e.includes('BR-KSA-40')));

  const inv1 = buildZatcaPhase2Preflight({
    invoiceNumber: 'KSA-001',
    invoiceUuid: '8e6000cf-1a98-4174-b3e7-b5d5954bc10d',
    sellerName: 'Al-Noor Trading Co.',
    vatRegistrationNumber: '310122393500003',
    issueTimestampIso: '2026-12-07T18:00:00Z',
    totalWithVat: 1150,
    vatTotal: 150
  });
  assert.equal(inv1.ok, true);
  assert.equal(inv1.previousInvoiceHashUsed, ZATCA_GENESIS_PIH_BASE64);

  const inv2 = buildZatcaPhase2Preflight({
    invoiceNumber: 'KSA-002',
    invoiceUuid: '9f7111df-2b09-4285-a4f8-c6e6065cd21e',
    sellerName: 'Al-Noor Trading Co.',
    vatRegistrationNumber: '310122393500003',
    issueTimestampIso: '2026-12-07T18:05:00Z',
    previousInvoiceHashBase64: inv1.currentInvoiceHashBase64,
    totalWithVat: 230,
    vatTotal: 30
  });
  assert.equal(inv2.ok, true);
  assert.equal(inv2.previousInvoiceHashUsed, inv1.currentInvoiceHashBase64);
  assert.notEqual(inv2.currentInvoiceHashBase64, inv1.currentInvoiceHashBase64);

  const decodedQr = decodeZatcaTlvBase64(inv2.qrTlvBase64);
  assert.equal(decodedQr.ok, true);
  assert.equal(decodedQr.fields.length, 6);
  assert.equal(decodedQr.fields[0].valueUtf8, 'Al-Noor Trading Co.');
  assert.equal(decodedQr.fields[1].valueUtf8, '310122393500003');
  assert.equal(decodedQr.fields[3].valueUtf8, '230.00');
  assert.equal(decodedQr.fields[4].valueUtf8, '30.00');
  assert.equal(decodedQr.fields[5].valueUtf8, inv2.currentInvoiceHashBase64);
});

test('Core 3 (Indonesia Coretax DJP): protects 16-digit NPWP leading zeros, blocks Excel E+15 corruption & splits Shopee CSV', () => {
  const corrupted = sanitize16DigitNpwp('1.23457E+15');
  assert.equal(corrupted.valid, false);
  assert.match(corrupted.reason, /SCIENTIFIC_CORRUPTION/);

  const padded = sanitize16DigitNpwp('12.345.678.9-012.345'); // legacy 15-digit formatted NPWP
  assert.equal(padded.valid, true);
  assert.equal(padded.npwp16, '0123456789012345');
  assert.equal(padded.autoPaddedFrom15, true);

  const sampleCsv = [
    'platform,order_id,order_date,buyer_npwp,buyer_name,sku_name,item_gross_idr,seller_voucher_idr,platform_fee_idr',
    'SHOPEE_ID,SP-901,2026-12-07,0011223344556677,PT Maju Jaya,Bluetooth Thermal Printer,1250000,50000,65000',
    'TIKTOK_ID,TT-902,2026-12-07,,Budi Santoso,Thermal Label Roll,120000,0,8000'
  ].join('\n');

  const orders = parseMarketplaceSettlementCsv(sampleCsv);
  assert.equal(orders.length, 2);

  const xmlOut = splitMarketplaceOrderToCoretaxXml({
    sellerNpwp: '0123456789012345',
    sellerBranchCode: '000000',
    orders
  });

  assert.equal(xmlOut.ok, true);
  assert.equal(xmlOut.count, 2);
  assert.equal(xmlOut.sellerIdtku22, '0123456789012345000000');
  // Order 1 DPP = 1,250,000 - 50,000 = 1,200,000 (platform fee 65,000 NOT illegally netted!); OtherTaxBase = 1,200,000 * 11/12 = 1,100,000; PPN = 132,000
  assert.match(xmlOut.xml, /<TIN>0123456789012345<\/TIN>/);
  assert.match(xmlOut.xml, /<BuyerTin>0011223344556677<\/BuyerTin>/);
  assert.match(xmlOut.xml, /<TaxBase>1200000<\/TaxBase>/);
  assert.match(xmlOut.xml, /<OtherTaxBase>1100000<\/OtherTaxBase>/);
  assert.match(xmlOut.xml, /<VAT>132000<\/VAT>/);
  assert.equal(xmlOut.warnings.length, 2);
});

test('Shell 1 (Apify PPE Actor): enforces 5-item unpaid cap, blocks unpaid residential proxy & charges only valid records', async () => {
  const eightOrders = Array.from({ length: 8 }, (_, idx) => ({
    platform: 'SHOPEE_ID',
    orderId: `ORD-${idx + 1}`,
    orderDate: '2026-12-07',
    skuName: `Item ${idx + 1}`,
    itemGrossIdr: 120000
  }));

  // 1. Block residential proxy on unpaid run
  await assert.rejects(
    () =>
      runApifyPpeBatch(
        {
          mode: 'ID_CORETAX',
          sellerNpwp: '0123456789012345',
          records: eightOrders,
          proxyConfiguration: { useApifyProxy: true, apifyProxyGroups: ['RESIDENTIAL'] }
        },
        {},
        { APIFY_USER_IS_PAYING: '0' }
      ),
    /FREE_TIER_PROXY_BLOCKED/
  );

  // 2. Hard-cap unpaid run at 5 items with 0 charges
  const freeRun = await runApifyPpeBatch(
    { mode: 'ID_CORETAX', sellerNpwp: '0123456789012345', records: eightOrders },
    { charge: async () => ({}) },
    { APIFY_USER_IS_PAYING: '0' }
  );
  assert.equal(freeRun.truncatedForTrial, true);
  assert.equal(freeRun.processedCount, FREE_TRIAL_MAX_ITEMS);
  assert.equal(freeRun.chargedEvents, 0);

  // 3. Paying user with 1 invalid row + budget cap hit on 3rd valid charge
  let chargeCalls = 0;
  const mixedRecords = [
    { orderId: 'OK-1', orderDate: '2026-12-07', itemGrossIdr: 120000 },
    { orderId: 'BAD-ROW', orderDate: 'INVALID-DATE', itemGrossIdr: -50 }, // invalid -> must NOT call charge()!
    { orderId: 'OK-2', orderDate: '2026-12-07', itemGrossIdr: 240000 },
    { orderId: 'OK-3-CAP', orderDate: '2026-12-07', itemGrossIdr: 360000 },
    { orderId: 'SKIPPED-AFTER-CAP', orderDate: '2026-12-07', itemGrossIdr: 480000 }
  ];

  const paidRun = await runApifyPpeBatch(
    { mode: 'ID_CORETAX', sellerNpwp: '0123456789012345', records: mixedRecords },
    {
      charge: async () => {
        chargeCalls++;
        return { eventChargeLimitReached: chargeCalls >= 3 };
      }
    },
    { APIFY_USER_IS_PAYING: '1' }
  );

  assert.equal(paidRun.validCount, 3);
  assert.equal(paidRun.failedCount, 1);
  assert.equal(paidRun.chargedEvents, 3);
  assert.equal(paidRun.stoppedByBudgetCap, true);
  assert.equal(paidRun.processedCount, 4); // Stopped immediately when 3rd valid record hit budget cap
});

test('Shell 2 (x402 Base USDC + MCP Worker): free tools/list, HTTP 402 wallet challenge, settle-before-200 & replay block', async () => {
  // 1. Free MCP tools/list discovery
  const listReq = new Request('https://gateway.example.workers.dev/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
  });
  const listResp = await workerGateway.fetch(listReq, {});
  assert.equal(listResp.status, 200);
  const listJson = await listResp.json();
  assert.equal(listJson.result.tools.length, 4);

  // 2. Unpaid MCP tools/call -> HTTP 402 pointing to founder Base wallet 0x2e707610da4574b0c1B48Aab66393738e1935d10
  const unpaidCallReq = new Request('https://gateway.example.workers.dev/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'convert_id_coretax_marketplace',
        arguments: {
          sellerNpwp: '0123456789012345',
          orders: [{ orderId: 'SP-1', orderDate: '2026-12-07', itemGrossIdr: 120000 }]
        }
      }
    })
  });
  const resp402 = await workerGateway.fetch(unpaidCallReq, {});
  assert.equal(resp402.status, 402);
  assert.equal(resp402.headers.get('X-Compliance-Disclaimer'), 'FOR_SCHEMA_PREFLIGHT_ONLY_NOT_TAX_ADVICE');
  const headerDecoded = JSON.parse(Buffer.from(resp402.headers.get('PAYMENT-REQUIRED'), 'base64').toString('utf8'));
  assert.equal(headerDecoded.accepts[0].payTo, FOUNDER_BASE_WALLET);
  assert.equal(headerDecoded.accepts[0].network, BASE_MAINNET_CAIP2);
  assert.equal(headerDecoded.accepts[0].asset, BASE_USDC_CONTRACT);

  // 3. Paid x402 Base USDC call -> verify -> engine -> settle -> 200 OK + replay protection
  const callOrder = [];
  const mockEnv = {
    facilitatorFetch: async (url) => {
      if (url.endsWith('/verify')) {
        callOrder.push('VERIFY');
        return new Response(JSON.stringify({ valid: true, payer: '0xAgent' }), { status: 200 });
      }
      if (url.endsWith('/settle')) {
        callOrder.push('SETTLE');
        return new Response(JSON.stringify({ settled: true, txHash: '0xbase_tx_123' }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    }
  };

  const makeSignedReq = () =>
    new Request('https://gateway.example.workers.dev/api/v1/convert', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'PAYMENT-SIGNATURE': 'eip3009-sig-unique-001'
      },
      body: JSON.stringify({
        mode: 'ID_CORETAX',
        payload: {
          sellerNpwp: '0123456789012345',
          orders: [{ orderId: 'SP-1', orderDate: '2026-12-07', itemGrossIdr: 120000 }]
        }
      })
    });

  const paidResp = await workerGateway.fetch(makeSignedReq(), mockEnv);
  assert.equal(paidResp.status, 200);
  assert.deepEqual(callOrder, ['VERIFY', 'SETTLE']);
  assert.ok(paidResp.headers.get('PAYMENT-RESPONSE'));
  const paidJson = await paidResp.json();
  assert.equal(paidJson.ok, true);
  assert.equal(paidJson.paidVia, 'X402_BASE_USDC');

  // Replay with same signature must be rejected with 402
  const replayResp = await workerGateway.fetch(makeSignedReq(), mockEnv);
  assert.equal(replayResp.status, 402);
  const replayJson = await replayResp.json();
  assert.match(replayJson.error, /REPLAY_DETECTED/);
});

test('Shell 3 (Atlassian Forge Sanitizer): manifest has zero external egress & cursor batch sanitizer labels stale pages', async () => {
  const manifestPath = path.join(__dirname, '..', 'shells', '03-forge-confluence', 'manifest.yml');
  const manifestText = await fs.readFile(manifestPath, 'utf8');
  assert.match(manifestText, /licensing:\s*\n\s*enabled:\s*true/);
  assert.equal(/^\s*external:/m.test(manifestText), false, 'manifest.yml must declare zero external egress permissions');

  const nowMs = Date.parse('2026-12-07T00:00:00Z');
  const samplePages = [
    {
      id: '101',
      title: '2023 Legacy Refund Policy (DEPRECATED)',
      ownerId: 'acc-1',
      version: { createdAt: '2024-01-10T00:00:00Z' },
      body: { storage: { value: '<p>OUTDATED SOP - do not use</p>' } }
    },
    {
      id: '102',
      title: '2026 Production Runbook',
      ownerId: 'acc-2',
      version: { createdAt: '2026-11-25T00:00:00Z' },
      body: { storage: { value: '<p>Active verified engineering handbook.</p>' } }
    }
  ];

  const store = new Map();
  const labelCalls = [];
  const mockForgeAdapter = {
    storageGet: async (k) => store.get(k),
    storageSet: async (k, v) => store.set(k, v),
    requestConfluence: async (urlPath, opts) => {
      if (opts?.method === 'POST' && urlPath.includes('/label')) {
        labelCalls.push({ urlPath, body: JSON.parse(opts.body) });
        return { ok: true, status: 200, json: async () => ({}) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          results: samplePages,
          _links: { next: '/wiki/api/v2/pages?limit=25&cursor=NEXT_PAGE_TOKEN' }
        })
      };
    }
  };

  const scanRes = await sanitizeStaleDocs({ nowMs }, { license: { isActive: true } }, mockForgeAdapter);
  assert.equal(scanRes.ok, true);
  assert.equal(scanRes.scannedCount, 2);
  assert.equal(scanRes.flaggedForAiExclusion, 1);
  assert.equal(labelCalls.length, 1);
  assert.match(labelCalls[0].urlPath, /101\/label/);
  assert.equal(store.get('scan_cursor'), 'NEXT_PAGE_TOKEN');

  const freshScore = scoreConfluencePageAiReadiness(samplePages[1], nowMs);
  assert.equal(freshScore.shouldExcludeFromAi, false);
});

test('Shell 4 (HK Broken-CTA Auditor) & Local Workbench HTTP Server smoke test', async () => {
  const brokenHtml = `
    <html><head><title>HK Clinic</title></head>
    <body>
      <a href="#">立即預約診症</a>
      <a href="https://wa.me/8521234">WhatsApp 查詢</a>
    </body></html>
  `;
  const audit = auditHtmlForBrokenCtas('http://clinic.example.hk', brokenHtml, 'http://clinic.example.hk');
  assert.equal(audit.hasRevenueLeak, true);
  assert.ok(audit.defects.some((d) => d.code === 'HTTP_NO_SSL_WARNING'));
  assert.ok(audit.defects.some((d) => d.code === 'MISSING_MOBILE_VIEWPORT'));
  assert.ok(audit.defects.some((d) => d.code === 'DEAD_EMPTY_BOOKING_BUTTON'));
  assert.ok(audit.defects.some((d) => d.code === 'BROKEN_WHATSAPP_DEEP_LINK'));

  // Smoke-test Node Workbench Server on ephemeral port
  const srv = createWorkbenchServer();
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address();
  try {
    const homeResp = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(homeResp.status, 200);
    const homeHtml = await homeResp.text();
    assert.match(homeHtml, /Global Mandatory E-Invoice/);

    const healthResp = await fetch(`http://127.0.0.1:${port}/healthz`);
    assert.equal(healthResp.status, 200);
    const healthJson = await healthResp.json();
    assert.equal(healthJson.payToBaseWallet, FOUNDER_BASE_WALLET);
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
});
