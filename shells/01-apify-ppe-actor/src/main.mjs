import { pathToFileURL } from 'node:url';
import {
  buildAndPreflightXRechnung,
  buildZatcaPhase2Preflight,
  splitMarketplaceOrderToCoretaxXml,
  LEGAL_BOUNDARY
} from '../../../packages/core-engine/index.mjs';

export const FREE_TRIAL_MAX_ITEMS = 5;

/**
 * Deterministic Apify Pay-Per-Event (PPE) Runner with strict Red-Team anti-freeload guardrails:
 * 1. Free / non-paying trial users are hard-capped at FREE_TRIAL_MAX_ITEMS (5 records) and blocked
 *    from enabling residential proxy configurations.
 * 2. Actor.charge({ eventName: 'compliant-record-generated', count: 1 }) is ONLY called when
 *    result.ok === true (invalid/failed rows never charge the customer).
 * 3. Cleanly halts when customer maxTotalChargeUsd budget (eventChargeLimitReached) is hit.
 */
export async function runApifyPpeBatch(input = {}, actorSdk, env = process.env) {
  const {
    mode = 'ID_CORETAX',
    records = [],
    sellerNpwp = '',
    sellerBranchCode = '000000',
    proxyConfiguration = null
  } = input;

  const isPayingUser = env.APIFY_USER_IS_PAYING === '1';
  const safeRecords = Array.isArray(records) ? records : [];

  if (!isPayingUser && proxyConfiguration?.useApifyProxy && proxyConfiguration?.apifyProxyGroups?.includes('RESIDENTIAL')) {
    throw new Error(
      'FREE_TIER_PROXY_BLOCKED: Residential proxy groups are disabled on unpaid trial runs to prevent compute/proxy abuse.'
    );
  }

  const truncatedForTrial = !isPayingUser && safeRecords.length > FREE_TRIAL_MAX_ITEMS;
  const effectiveRecords = isPayingUser ? safeRecords : safeRecords.slice(0, FREE_TRIAL_MAX_ITEMS);

  let previousZatcaHash = input.initialPihBase64 || undefined;
  let validCount = 0;
  let failedCount = 0;
  let chargedEvents = 0;
  let stoppedByBudgetCap = false;
  const pushedItems = [];

  for (const item of effectiveRecords) {
    let result;
    if (mode === 'DE_XRECHNUNG') {
      result = buildAndPreflightXRechnung(item);
    } else if (mode === 'SA_ZATCA') {
      result = buildZatcaPhase2Preflight({
        ...item,
        previousInvoiceHashBase64: item.previousInvoiceHashBase64 || previousZatcaHash
      });
      if (result.ok) {
        previousZatcaHash = result.currentInvoiceHashBase64;
      }
    } else {
      result = splitMarketplaceOrderToCoretaxXml({
        sellerNpwp: item.sellerNpwp || sellerNpwp,
        sellerBranchCode: item.sellerBranchCode || sellerBranchCode,
        orders: [item]
      });
    }

    if (result.ok) {
      validCount++;
      if (isPayingUser && typeof actorSdk?.charge === 'function') {
        const chargeRes = await actorSdk.charge({
          eventName: 'compliant-record-generated',
          count: 1
        });
        chargedEvents++;
        if (chargeRes?.eventChargeLimitReached) {
          stoppedByBudgetCap = true;
          const cappedEntry = {
            ...result,
            billingNote: 'Stopped cleanly after reaching user maxTotalChargeUsd PPE budget cap.'
          };
          pushedItems.push(cappedEntry);
          if (typeof actorSdk?.pushData === 'function') await actorSdk.pushData(cappedEntry);
          break;
        }
      }
    } else {
      failedCount++;
    }

    pushedItems.push(result);
    if (typeof actorSdk?.pushData === 'function') {
      await actorSdk.pushData(result);
    }
  }

  return {
    mode,
    isPayingUser,
    submittedCount: safeRecords.length,
    processedCount: pushedItems.length,
    truncatedForTrial,
    freeTrialCap: FREE_TRIAL_MAX_ITEMS,
    validCount,
    failedCount,
    chargedEvents,
    stoppedByBudgetCap,
    legal: LEGAL_BOUNDARY,
    items: pushedItems
  };
}

// Auto-execute when launched inside Apify Cloud container
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { Actor } = await import('apify');
  await Actor.init();
  try {
    const input = (await Actor.getInput()) ?? {};
    const summary = await runApifyPpeBatch(input, Actor, process.env);
    console.log(
      `[Apify PPE] Completed mode=${summary.mode} valid=${summary.validCount} charged=${summary.chargedEvents} trialTruncated=${summary.truncatedForTrial}`
    );
  } finally {
    await Actor.exit();
  }
}
