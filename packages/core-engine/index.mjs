import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';

/**
 * Strict Legal & Regulatory Safety Boundary (Enforced per Red-Team Audit Ruling #2):
 * Pure stateless developer/seller format converter & schema preflight utility.
 * Never acts as a licensed tax-clearing ASP, never holds CSID private keys,
 * and never transmits filings to government tax endpoints.
 */
export const LEGAL_BOUNDARY = Object.freeze({
  mode: 'DEVELOPER_FORMAT_WORKBENCH_ONLY',
  licensedAsp: false,
  privateKeyCustody: false,
  governmentApiSubmission: false,
  headerToken: 'FOR_SCHEMA_PREFLIGHT_ONLY_NOT_TAX_ADVICE',
  disclaimer:
    'Stateless deterministic schema formatting & preflight utility only. Does NOT compute statutory tax advice, hold CSID private keys, or submit filings to tax authorities.'
});

export const escXml = (v = '') =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

export const money = (n) => {
  const num = Number(n);
  if (!Number.isFinite(num)) return '0.00';
  return (Math.round((num + Number.EPSILON) * 100) / 100).toFixed(2);
};

/* ============================================================================
 * 1. Germany / EU XRechnung 3.0 & ZUGFeRD 2.3 (EN 16931 UBL 2.1 / CII)
 *    Enforces mandatory KoSIT XRechnung & EN 16931 deterministic rules.
 * ========================================================================== */
export function buildAndPreflightXRechnung(inv = {}) {
  const errors = [];
  const warnings = [];

  if (!inv.invoiceNumber || !String(inv.invoiceNumber).trim()) {
    errors.push('BR-02: Missing Invoice number (BT-1)');
  }
  if (!inv.issueDate || !/^\d{4}-\d{2}-\d{2}$/.test(String(inv.issueDate))) {
    errors.push('BR-03: IssueDate (BT-2) must be ISO YYYY-MM-DD');
  }
  if (!inv.buyerReference || !String(inv.buyerReference).trim()) {
    errors.push('BR-DE-15: Missing BuyerReference / Leitweg-ID (BT-10)');
  }
  if (!inv.sellerName || !String(inv.sellerName).trim()) {
    errors.push('BR-06: Missing Seller name (BT-27)');
  }
  if (!inv.buyerName || !String(inv.buyerName).trim()) {
    errors.push('BR-07: Missing Buyer name (BT-44)');
  }
  if (!inv.sellerVatId || !/^[A-Z]{2}[A-Z0-9]{2,14}$/.test(String(inv.sellerVatId).trim())) {
    errors.push('BR-CO-09: Seller VAT ID (BT-31) must start with 2-letter ISO country code (e.g. DE123456789)');
  }
  const cleanIban = String(inv.sellerIban || '').replace(/\s+/g, '');
  if (!cleanIban || !/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(cleanIban)) {
    errors.push('BR-DE-23-a: Missing or malformed Seller SEPA IBAN (BT-84)');
  }
  if (!inv.sellerContactEmail || !inv.sellerContactPhone) {
    warnings.push('BR-DE-02: XRechnung strongly requires Seller Contact phone (BT-42) and email (BT-43) for public/B2B portals');
  }
  if (!Array.isArray(inv.lines) || inv.lines.length === 0) {
    errors.push('BR-16: An Invoice shall have at least one Invoice line (BG-25)');
  }

  let calcNet = 0;
  const normalizedLines = [];
  for (const [idx, l] of (inv.lines || []).entries()) {
    const qty = Number(l.qty);
    const unitPrice = Number(l.unitPrice);
    if (!Number.isFinite(qty) || qty <= 0) {
      errors.push(`BR-22 (Line ${idx + 1}): Quantity must be a positive number`);
      continue;
    }
    if (!Number.isFinite(unitPrice) || unitPrice < 0) {
      errors.push(`BR-26 (Line ${idx + 1}): Unit price must be non-negative`);
      continue;
    }
    const expectedLineNet = Number(money(qty * unitPrice));
    if (l.lineNet !== undefined && Math.abs(expectedLineNet - Number(l.lineNet)) > 0.01) {
      errors.push(
        `BR-CALC-LINE-${idx + 1}: Line extension mismatch. Expected ${money(expectedLineNet)}, provided ${l.lineNet}`
      );
    }
    calcNet = Number(money(calcNet + expectedLineNet));
    normalizedLines.push({
      id: l.id || String(idx + 1),
      name: l.name || `Item ${idx + 1}`,
      unitCode: l.unitCode || 'C62',
      qty,
      unitPrice,
      lineNet: expectedLineNet
    });
  }

  const vatRate = Number(inv.vatRatePercent ?? 19);
  const taxCategoryCode = vatRate === 0 ? (inv.reverseCharge ? 'AE' : 'Z') : 'S';
  const expectedTax = Number(money(calcNet * (vatRate / 100)));

  if (inv.taxAmount !== undefined && Math.abs(expectedTax - Number(inv.taxAmount)) > 0.01) {
    errors.push(
      `BR-CO-14: Tax total mismatch. Deterministic=${money(expectedTax)}, Provided=${inv.taxAmount}`
    );
  }

  const expectedGross = Number(money(calcNet + expectedTax));
  if (inv.payableAmount !== undefined && Math.abs(expectedGross - Number(inv.payableAmount)) > 0.01) {
    errors.push(
      `BR-CO-15: Payable gross total mismatch. Deterministic=${money(expectedGross)}, Provided=${inv.payableAmount}`
    );
  }

  if (errors.length > 0) {
    return {
      ok: false,
      standard: 'DE_EN16931_XRECHNUNG_3.0',
      errors,
      warnings,
      legal: LEGAL_BOUNDARY
    };
  }

  const currency = inv.currency || 'EUR';
  const linesXml = normalizedLines
    .map(
      (line) => `  <cac:InvoiceLine>
    <cbc:ID>${escXml(line.id)}</cbc:ID>
    <cbc:InvoicedQuantity unitCode="${escXml(line.unitCode)}">${line.qty}</cbc:InvoicedQuantity>
    <cbc:LineExtensionAmount currencyID="${escXml(currency)}">${money(line.lineNet)}</cbc:LineExtensionAmount>
    <cac:Item>
      <cbc:Name>${escXml(line.name)}</cbc:Name>
      <cac:ClassifiedTaxCategory>
        <cbc:ID>${taxCategoryCode}</cbc:ID>
        <cbc:Percent>${money(vatRate)}</cbc:Percent>
        <cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme>
      </cac:ClassifiedTaxCategory>
    </cac:Item>
    <cac:Price>
      <cbc:PriceAmount currencyID="${escXml(currency)}">${money(line.unitPrice)}</cbc:PriceAmount>
    </cac:Price>
  </cac:InvoiceLine>`
    )
    .join('\n');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"
         xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"
         xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
  <cbc:CustomizationID>urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0</cbc:CustomizationID>
  <cbc:ProfileID>urn:fdc:peppol.eu:2017:poacc:billing:01:1.0</cbc:ProfileID>
  <cbc:ID>${escXml(inv.invoiceNumber)}</cbc:ID>
  <cbc:IssueDate>${escXml(inv.issueDate)}</cbc:IssueDate>
  <cbc:InvoiceTypeCode>380</cbc:InvoiceTypeCode>
  <cbc:DocumentCurrencyCode>${escXml(currency)}</cbc:DocumentCurrencyCode>
  <cbc:BuyerReference>${escXml(inv.buyerReference)}</cbc:BuyerReference>
  <cac:AccountingSupplierParty>
    <cac:Party>
      <cac:PartyName><cbc:Name>${escXml(inv.sellerName)}</cbc:Name></cac:PartyName>
      <cac:PostalAddress>
        <cbc:CityName>${escXml(inv.sellerCity || 'Berlin')}</cbc:CityName>
        <cbc:PostalZone>${escXml(inv.sellerPostCode || '10115')}</cbc:PostalZone>
        <cac:Country><cbc:IdentificationCode>${escXml(inv.sellerCountry || 'DE')}</cbc:IdentificationCode></cac:Country>
      </cac:PostalAddress>
      <cac:PartyTaxScheme>
        <cbc:CompanyID>${escXml(inv.sellerVatId)}</cbc:CompanyID>
        <cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme>
      </cac:PartyTaxScheme>
      <cac:Contact>
        <cbc:Name>${escXml(inv.sellerContactName || inv.sellerName)}</cbc:Name>
        <cbc:Telephone>${escXml(inv.sellerContactPhone || '+49-30-000000')}</cbc:Telephone>
        <cbc:ElectronicMail>${escXml(inv.sellerContactEmail || 'billing@example.de')}</cbc:ElectronicMail>
      </cac:Contact>
    </cac:Party>
  </cac:AccountingSupplierParty>
  <cac:AccountingCustomerParty>
    <cac:Party>
      <cac:PartyName><cbc:Name>${escXml(inv.buyerName)}</cbc:Name></cac:PartyName>
      <cac:PostalAddress>
        <cbc:CityName>${escXml(inv.buyerCity || 'Muenchen')}</cbc:CityName>
        <cbc:PostalZone>${escXml(inv.buyerPostCode || '80331')}</cbc:PostalZone>
        <cac:Country><cbc:IdentificationCode>${escXml(inv.buyerCountry || 'DE')}</cbc:IdentificationCode></cac:Country>
      </cac:PostalAddress>
    </cac:Party>
  </cac:AccountingCustomerParty>
  <cac:PaymentMeans>
    <cbc:PaymentMeansCode>58</cbc:PaymentMeansCode>
    <cac:PayeeFinancialAccount><cbc:ID>${escXml(cleanIban)}</cbc:ID></cac:PayeeFinancialAccount>
  </cac:PaymentMeans>
  <cac:TaxTotal>
    <cbc:TaxAmount currencyID="${escXml(currency)}">${money(expectedTax)}</cbc:TaxAmount>
    <cac:TaxSubtotal>
      <cbc:TaxableAmount currencyID="${escXml(currency)}">${money(calcNet)}</cbc:TaxableAmount>
      <cbc:TaxAmount currencyID="${escXml(currency)}">${money(expectedTax)}</cbc:TaxAmount>
      <cac:TaxCategory>
        <cbc:ID>${taxCategoryCode}</cbc:ID>
        <cbc:Percent>${money(vatRate)}</cbc:Percent>
        <cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme>
      </cac:TaxCategory>
    </cac:TaxSubtotal>
  </cac:TaxTotal>
  <cac:LegalMonetaryTotal>
    <cbc:LineExtensionAmount currencyID="${escXml(currency)}">${money(calcNet)}</cbc:LineExtensionAmount>
    <cbc:TaxExclusiveAmount currencyID="${escXml(currency)}">${money(calcNet)}</cbc:TaxExclusiveAmount>
    <cbc:TaxInclusiveAmount currencyID="${escXml(currency)}">${money(expectedGross)}</cbc:TaxInclusiveAmount>
    <cbc:PayableAmount currencyID="${escXml(currency)}">${money(expectedGross)}</cbc:PayableAmount>
  </cac:LegalMonetaryTotal>
${linesXml}
</Invoice>`;

  return {
    ok: true,
    standard: 'DE_EN16931_XRECHNUNG_3.0',
    summary: {
      invoiceNumber: inv.invoiceNumber,
      netAmount: money(calcNet),
      taxAmount: money(expectedTax),
      grossAmount: money(expectedGross),
      currency,
      taxCategoryCode
    },
    warnings,
    xml,
    legal: LEGAL_BOUNDARY
  };
}

/* ============================================================================
 * 2. Saudi Arabia ZATCA Fatoora Phase 2 (UBL 2.1 + TLV Base64 QR + SHA-256 PIH)
 *    Stateless zero-private-key custody: builds canonical XML, SHA-256 chain
 *    hash, and Tags 1..6 (plus optional client-signed Tags 7..8) TLV QR.
 * ========================================================================== */
export const ZATCA_GENESIS_PIH_BASE64 =
  'NWZlY2ViNjZmZmM4NmYzOGQ5NTI3ODZjNmQ2OTZjNzljMmRiYzIzOWRkNGU5MWI0NjcyOWQ3M2EyN2ZiNTdlOQ==';

export const ZATCA_TLV_TAG_NAMES = Object.freeze({
  1: 'SellerName',
  2: 'VatRegistrationNumber',
  3: 'InvoiceTimestampIso',
  4: 'InvoiceTotalWithVat',
  5: 'VatTotal',
  6: 'XmlSha256HashBase64',
  7: 'EcdsaDigitalSignature',
  8: 'EcdsaPublicKey',
  9: 'CertificateSignatureStamp'
});

export function encodeTlvField(tagNumber, rawValue) {
  const valBuf = Buffer.isBuffer(rawValue) ? rawValue : Buffer.from(String(rawValue), 'utf8');
  if (valBuf.length > 255) {
    throw new Error(`ZATCA TLV Tag ${tagNumber} length (${valBuf.length} bytes) exceeds 1-byte TLV limit (255)`);
  }
  return Buffer.concat([Buffer.from([tagNumber, valBuf.length]), valBuf]);
}

export function decodeZatcaTlvBase64(qrBase64) {
  const buf = Buffer.from(String(qrBase64 || '').trim(), 'base64');
  if (buf.length < 3) {
    return { ok: false, error: 'TLV payload too short or invalid Base64' };
  }
  const fields = [];
  let offset = 0;
  while (offset < buf.length) {
    if (offset + 2 > buf.length) {
      return { ok: false, error: `Truncated TLV header at byte offset ${offset}` };
    }
    const tag = buf[offset];
    const len = buf[offset + 1];
    if (offset + 2 + len > buf.length) {
      return { ok: false, error: `Truncated TLV value for Tag ${tag}: expected ${len} bytes` };
    }
    const slice = buf.subarray(offset + 2, offset + 2 + len);
    fields.push({
      tag,
      name: ZATCA_TLV_TAG_NAMES[tag] || `Tag_${tag}`,
      byteLength: len,
      valueUtf8: tag <= 6 ? slice.toString('utf8') : slice.toString('base64')
    });
    offset += 2 + len;
  }
  return { ok: true, fields, legal: LEGAL_BOUNDARY };
}

export function buildZatcaPhase2Preflight(payload = {}) {
  const errors = [];
  const sellerName = String(payload.sellerName || '').trim();
  const vatReg = String(payload.vatRegistrationNumber || '').trim();
  const issueTs = String(payload.issueTimestampIso || '').trim();
  const invoiceUuid = String(payload.invoiceUuid || '').trim();
  const pih = String(payload.previousInvoiceHashBase64 || ZATCA_GENESIS_PIH_BASE64).trim();

  if (!sellerName) {
    errors.push('BR-KSA-01: Missing Seller Name (Tag 1)');
  }
  if (!/^3\d{13}3$/.test(vatReg)) {
    errors.push('BR-KSA-40: Saudi VAT Registration Number (Tag 2) must be 15 digits starting and ending with 3');
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(Z|[+-]\d{2}:\d{2})$/.test(issueTs)) {
    errors.push('BR-KSA-25: Issue timestamp (Tag 3) must be strict ISO-8601 (e.g. 2026-12-07T18:30:00Z)');
  }
  if (!invoiceUuid || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(invoiceUuid)) {
    errors.push('BR-KSA-03: Missing or invalid RFC-4122 Invoice UUID');
  }

  const totalWithVat = Number(payload.totalWithVat);
  const vatTotal = Number(payload.vatTotal);
  if (!Number.isFinite(totalWithVat) || totalWithVat < 0 || !Number.isFinite(vatTotal) || vatTotal < 0) {
    errors.push('BR-KSA-DEC: totalWithVat and vatTotal must be valid non-negative numbers');
  } else if (vatTotal > totalWithVat) {
    errors.push('BR-KSA-MATH: vatTotal cannot exceed totalWithVat');
  }

  if (errors.length > 0) {
    return { ok: false, standard: 'SA_ZATCA_PHASE2_UBL21', errors, legal: LEGAL_BOUNDARY };
  }

  const issueDate = issueTs.slice(0, 10);
  const issueTime = issueTs.slice(11, 19);
  const netExclusive = money(totalWithVat - vatTotal);
  const currency = payload.currency || 'SAR';

  const unsignedCanonicalXml = `<?xml version="1.0" encoding="UTF-8"?>
<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"
         xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"
         xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
  <cbc:ProfileID>reporting:1.0</cbc:ProfileID>
  <cbc:ID>${escXml(payload.invoiceNumber || 'INV-KSA-001')}</cbc:ID>
  <cbc:UUID>${escXml(invoiceUuid)}</cbc:UUID>
  <cbc:IssueDate>${escXml(issueDate)}</cbc:IssueDate>
  <cbc:IssueTime>${escXml(issueTime)}</cbc:IssueTime>
  <cbc:InvoiceTypeCode name="0200000">388</cbc:InvoiceTypeCode>
  <cbc:DocumentCurrencyCode>${escXml(currency)}</cbc:DocumentCurrencyCode>
  <cbc:TaxCurrencyCode>SAR</cbc:TaxCurrencyCode>
  <cac:AdditionalDocumentReference>
    <cbc:ID>ICV</cbc:ID>
    <cbc:UUID>${Number(payload.invoiceCounterValue || 1)}</cbc:UUID>
  </cac:AdditionalDocumentReference>
  <cac:AdditionalDocumentReference>
    <cbc:ID>PIH</cbc:ID>
    <cac:Attachment>
      <cbc:EmbeddedDocumentBinaryObject mimeCode="text/plain">${escXml(pih)}</cbc:EmbeddedDocumentBinaryObject>
    </cac:Attachment>
  </cac:AdditionalDocumentReference>
  <cac:AccountingSupplierParty>
    <cac:Party>
      <cac:PartyTaxScheme>
        <cbc:CompanyID>${escXml(vatReg)}</cbc:CompanyID>
        <cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme>
      </cac:PartyTaxScheme>
      <cac:PartyLegalEntity><cbc:RegistrationName>${escXml(sellerName)}</cbc:RegistrationName></cac:PartyLegalEntity>
    </cac:Party>
  </cac:AccountingSupplierParty>
  <cac:TaxTotal>
    <cbc:TaxAmount currencyID="${escXml(currency)}">${money(vatTotal)}</cbc:TaxAmount>
  </cac:TaxTotal>
  <cac:LegalMonetaryTotal>
    <cbc:TaxExclusiveAmount currencyID="${escXml(currency)}">${netExclusive}</cbc:TaxExclusiveAmount>
    <cbc:TaxInclusiveAmount currencyID="${escXml(currency)}">${money(totalWithVat)}</cbc:TaxInclusiveAmount>
    <cbc:PayableAmount currencyID="${escXml(currency)}">${money(totalWithVat)}</cbc:PayableAmount>
  </cac:LegalMonetaryTotal>
</Invoice>`;

  const currentInvoiceHashBase64 = createHash('sha256').update(unsignedCanonicalXml, 'utf8').digest('base64');

  const tlvParts = [
    encodeTlvField(1, sellerName),
    encodeTlvField(2, vatReg),
    encodeTlvField(3, issueTs),
    encodeTlvField(4, money(totalWithVat)),
    encodeTlvField(5, money(vatTotal)),
    encodeTlvField(6, currentInvoiceHashBase64)
  ];
  if (payload.clientSideEcdsaSignature) {
    tlvParts.push(encodeTlvField(7, payload.clientSideEcdsaSignature));
  }
  if (payload.clientSidePublicKeyBuf) {
    tlvParts.push(encodeTlvField(8, payload.clientSidePublicKeyBuf));
  }

  const qrTlvBase64 = Buffer.concat(tlvParts).toString('base64');

  return {
    ok: true,
    standard: 'SA_ZATCA_PHASE2_UBL21',
    previousInvoiceHashUsed: pih,
    currentInvoiceHashBase64,
    qrTlvBase64,
    unsignedCanonicalXml,
    clientSideSigningNotice:
      'Zero-Key-Custody Mode: Sign currentInvoiceHashBase64 locally with your ZATCA CSID secp256k1 private key to populate Tags 7-9 without exposing keys externally.',
    legal: LEGAL_BOUNDARY
  };
}

/* ============================================================================
 * 3. Indonesia Coretax DJP XML (16-Digit NPWP/NIK Leading-Zero Protection +
 *    22-Digit NITKU + Shopee / TikTok Shop / Tokopedia Settlement Splitter)
 * ========================================================================== */
export function sanitize16DigitNpwp(rawTaxId) {
  const rawStr = String(rawTaxId ?? '').trim();
  if (!rawStr) {
    return { valid: false, reason: 'CORETAX_NPWP_EMPTY: Tax ID is empty' };
  }
  if (/\d+(\.\d+)?e\+\d+/i.test(rawStr)) {
    return {
      valid: false,
      reason:
        'CORETAX_EXCEL_SCIENTIFIC_CORRUPTION: Excel converted 16-digit NPWP/NIK into scientific notation (E+15) and destroyed trailing digits. Re-export CSV as plain text.'
    };
  }
  const digitsOnly = rawStr.replace(/[\s.-]/g, '');
  if (!/^\d+$/.test(digitsOnly)) {
    return { valid: false, reason: `CORETAX_NPWP_NON_DIGIT: Unexpected characters in "${rawStr}"` };
  }
  if (digitsOnly.length === 15) {
    return {
      valid: true,
      npwp16: '0' + digitsOnly,
      autoPaddedFrom15: true,
      note: 'Legacy 15-digit NPWP auto-prefixed with leading 0 per DJP Coretax 16-digit migration format'
    };
  }
  if (digitsOnly.length !== 16) {
    return {
      valid: false,
      reason: `CORETAX_NPWP_LEN_ERR: Expected 16 digits (or legacy 15 digits), got ${digitsOnly.length}`
    };
  }
  return { valid: true, npwp16: digitsOnly, autoPaddedFrom15: false };
}

export function parseMarketplaceSettlementCsv(csvText = '') {
  const lines = String(csvText)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return [];

  const headers = lines[0].split(',').map((h) => h.trim().toLowerCase());
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
    const rec = {};
    headers.forEach((h, idx) => {
      rec[h] = cols[idx] ?? '';
    });
    rows.push({
      platform: rec.platform || 'SHOPEE_ID',
      orderId: rec.order_id || rec.orderid || `ORD-${i}`,
      orderDate: rec.order_date || rec.date || '2026-12-07',
      buyerNpwp: rec.buyer_npwp || rec.npwp || '',
      buyerNik: rec.buyer_nik || rec.nik || '',
      buyerName: rec.buyer_name || 'Retail Marketplace Buyer',
      skuName: rec.sku_name || rec.item_name || 'Marketplace Merchandise',
      itemGrossIdr: Number(rec.item_gross_idr || rec.gross_idr || 0),
      sellerVoucherIdr: Number(rec.seller_voucher_idr || rec.seller_discount_idr || 0),
      platformFeeIdr: Number(rec.platform_fee_idr || rec.admin_fee_idr || 0)
    });
  }
  return rows;
}

export function splitMarketplaceOrderToCoretaxXml({
  sellerNpwp,
  sellerBranchCode = '000000',
  orders = []
} = {}) {
  const sellerCheck = sanitize16DigitNpwp(sellerNpwp);
  if (!sellerCheck.valid) {
    return { ok: false, standard: 'ID_DJP_CORETAX_XML', errors: [sellerCheck.reason], legal: LEGAL_BOUNDARY };
  }
  if (!/^\d{6}$/.test(String(sellerBranchCode))) {
    return {
      ok: false,
      standard: 'ID_DJP_CORETAX_XML',
      errors: ['CORETAX_NITKU_BRANCH_ERR: sellerBranchCode must be exact 6 digits (e.g. 000000 for HQ)'],
      legal: LEGAL_BOUNDARY
    };
  }
  if (!Array.isArray(orders) || orders.length === 0) {
    return {
      ok: false,
      standard: 'ID_DJP_CORETAX_XML',
      errors: ['CORETAX_EMPTY_ORDERS: Provide at least one marketplace order row'],
      legal: LEGAL_BOUNDARY
    };
  }

  const errors = [];
  const warnings = [];
  const xmlItems = [];
  let totalTaxBaseIdr = 0;
  let totalVatIdr = 0;

  const sellerIdtku22 = `${sellerCheck.npwp16}${sellerBranchCode}`;

  for (const [i, ord] of orders.entries()) {
    if (!ord.orderDate || !/^\d{4}-\d{2}-\d{2}$/.test(String(ord.orderDate))) {
      errors.push(`Row ${i + 1} (${ord.orderId || 'unknown'}): orderDate must be YYYY-MM-DD`);
      continue;
    }

    let buyerTin = '0000000000000000';
    let buyerIdOpt = 'TIN';
    let buyerOtherId = '-';

    if (ord.buyerNpwp && String(ord.buyerNpwp).trim()) {
      const bCheck = sanitize16DigitNpwp(ord.buyerNpwp);
      if (!bCheck.valid) {
        errors.push(`Row ${i + 1} (${ord.orderId}): Buyer NPWP - ${bCheck.reason}`);
        continue;
      }
      buyerTin = bCheck.npwp16;
    } else if (ord.buyerNik && String(ord.buyerNik).trim()) {
      const nikCheck = sanitize16DigitNpwp(ord.buyerNik);
      if (!nikCheck.valid) {
        errors.push(`Row ${i + 1} (${ord.orderId}): Buyer NIK - ${nikCheck.reason}`);
        continue;
      }
      buyerIdOpt = 'National ID';
      buyerOtherId = nikCheck.npwp16;
    }

    const gross = Number(ord.itemGrossIdr);
    const sellerVoucher = Number(ord.sellerVoucherIdr || 0);
    const platformFee = Number(ord.platformFeeIdr || 0);

    if (!Number.isFinite(gross) || gross <= 0 || sellerVoucher < 0 || sellerVoucher > gross) {
      errors.push(`Row ${i + 1} (${ord.orderId}): Invalid itemGrossIdr (${ord.itemGrossIdr}) or sellerVoucherIdr`);
      continue;
    }

    if (platformFee > 0) {
      warnings.push(
        `Row ${i + 1} (${ord.orderId}): Platform commission (${platformFee} IDR) excluded from revenue deduction; keep full selling price (${gross - sellerVoucher} IDR) as DPP and record platform fee separately as deductible expense.`
      );
    }

    // PMK 131/2024: Non-luxury goods TrxCode 04 uses DPP Nilai Lain = 11/12 * selling price, VATRate = 12%
    const taxableDpp = Math.round(gross - sellerVoucher);
    const dppNilaiLain = Math.round((taxableDpp * 11) / 12);
    const ppnAmount = Math.round(dppNilaiLain * 0.12);

    totalTaxBaseIdr += taxableDpp;
    totalVatIdr += ppnAmount;

    xmlItems.push(`    <TaxInvoice>
      <TaxInvoiceDate>${escXml(ord.orderDate)}</TaxInvoiceDate>
      <TaxInvoiceOpt>Normal</TaxInvoiceOpt>
      <TrxCode>04</TrxCode>
      <AddInfo/>
      <CustomDoc/>
      <RefDesc>${escXml(ord.platform || 'MARKETPLACE')}-${escXml(ord.orderId)}</RefDesc>
      <FacilityStamp/>
      <SellerIDTKU>${sellerIdtku22}</SellerIDTKU>
      <BuyerTin>${buyerTin}</BuyerTin>
      <BuyerDocument>${buyerIdOpt}</BuyerDocument>
      <BuyerCountry>IDN</BuyerCountry>
      <BuyerDocumentNumber>${escXml(buyerOtherId)}</BuyerDocumentNumber>
      <BuyerName>${escXml(ord.buyerName || 'Marketplace Buyer')}</BuyerName>
      <BuyerAdress>${escXml(ord.buyerAddress || 'Indonesia')}</BuyerAdress>
      <BuyerEmail>${escXml(ord.buyerEmail || '')}</BuyerEmail>
      <BuyerIDTKU>${buyerTin === '0000000000000000' ? '0000000000000000000000' : `${buyerTin}000000`}</BuyerIDTKU>
      <ListOfGoodService>
        <GoodService>
          <Opt>A</Opt>
          <Code>${escXml(ord.hsCode || '000000')}</Code>
          <Name>${escXml(ord.skuName || 'Merchandise')}</Name>
          <Unit>UM.0018</Unit>
          <Price>${taxableDpp}</Price>
          <Qty>1</Qty>
          <TotalDiscount>0</TotalDiscount>
          <TaxBase>${taxableDpp}</TaxBase>
          <OtherTaxBase>${dppNilaiLain}</OtherTaxBase>
          <VATRate>12</VATRate>
          <VAT>${ppnAmount}</VAT>
          <STLGRate>0</STLGRate>
          <STLG>0</STLG>
        </GoodService>
      </ListOfGoodService>
    </TaxInvoice>`);
  }

  if (errors.length > 0) {
    return { ok: false, standard: 'ID_DJP_CORETAX_XML', errors, warnings, legal: LEGAL_BOUNDARY };
  }

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<TaxInvoiceBulk xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <TIN>${sellerCheck.npwp16}</TIN>
  <ListOfTaxInvoice>
${xmlItems.join('\n')}
  </ListOfTaxInvoice>
</TaxInvoiceBulk>`;

  return {
    ok: true,
    standard: 'ID_DJP_CORETAX_XML',
    sellerNpwp16: sellerCheck.npwp16,
    sellerIdtku22,
    autoPaddedSellerNpwp: sellerCheck.autoPaddedFrom15,
    count: xmlItems.length,
    totals: {
      totalTaxBaseIdr,
      totalVatIdr
    },
    warnings,
    xml,
    legal: LEGAL_BOUNDARY
  };
}
