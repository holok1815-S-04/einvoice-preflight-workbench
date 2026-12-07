export const STALE_DAYS_THRESHOLD = 180;
export const LICENSED_BATCH_LIMIT = 25; // Prevents Forge 25s/55s execution timeout on large Confluence spaces
export const UNLICENSED_TRIAL_LIMIT = 5;

const CONFLICT_KEYWORDS_RE = /\b(DEPRECATED|DO NOT USE|OBSOLETE|OUTDATED SOP|OLD VERSION|DRAFT ONLY)\b/i;

/**
 * Pure deterministic Confluence page AI-Readiness / Rovo-Safety scorer.
 * Protects enterprise RAG / Atlassian Rovo from ingesting outdated or conflicting SOPs.
 */
export function scoreConfluencePageAiReadiness(page = {}, nowMs = Date.now(), staleDays = STALE_DAYS_THRESHOLD) {
  const issues = [];
  let score = 100;

  const createdAtStr = page.version?.createdAt || page.lastModified || '';
  const updatedMs = Date.parse(createdAtStr);
  const ageDays = Number.isNaN(updatedMs) ? null : Math.floor((nowMs - updatedMs) / 86400000);

  if (ageDays === null) {
    issues.push('MISSING_VERSION_TIMESTAMP');
    score -= 20;
  } else if (ageDays > staleDays) {
    issues.push(`STALE_CONTENT_${ageDays}D_EXCEEDS_${staleDays}D`);
    score -= 45;
  }

  const storageHtml = String(page.body?.storage?.value || '');
  if (CONFLICT_KEYWORDS_RE.test(storageHtml) || CONFLICT_KEYWORDS_RE.test(String(page.title || ''))) {
    issues.push('CONFLICTING_DEPRECATED_OR_DRAFT_MARKER_UNARCHIVED');
    score -= 40;
  }

  if (/href=["'](#|http:\/\/[^"']*internal[^"']*|)["']/i.test(storageHtml)) {
    issues.push('BROKEN_OR_EMPTY_INTERNAL_ANCHOR');
    score -= 15;
  }

  if (!page.ownerId && !page.authorId) {
    issues.push('MISSING_DOCUMENT_OWNER_METADATA');
    score -= 10;
  }

  const finalScore = Math.max(0, score);
  const shouldExcludeFromAi = finalScore < 65;

  return {
    pageId: String(page.id || ''),
    title: String(page.title || 'Untitled'),
    ageDays,
    aiReadinessScore: finalScore,
    shouldExcludeFromAi,
    recommendedLabel: shouldExcludeFromAi ? 'ai-exclude-stale' : 'ai-verified-fresh',
    issues
  };
}

/**
 * Cursor-paginated zero-egress Forge Scheduled Trigger & Manual Scan Handler.
 * Accepts an injected `forgeAdapter` for deterministic offline testing; defaults to `@forge/api` in cloud runtime.
 */
export async function sanitizeStaleDocs(event = {}, context = {}, forgeAdapter = null) {
  const adapter = forgeAdapter || (await loadDefaultForgeAdapter());
  const nowMs = event.nowMs || Date.now();

  const isLicensed =
    context?.license?.isActive === true ||
    (process.env.FORGE_ENV && process.env.FORGE_ENV !== 'PRODUCTION');

  const batchLimit = isLicensed ? LICENSED_BATCH_LIMIT : UNLICENSED_TRIAL_LIMIT;
  const cursor = (await adapter.storageGet('scan_cursor')) || '';

  const queryPath = cursor
    ? `/wiki/api/v2/pages?limit=${batchLimit}&cursor=${encodeURIComponent(cursor)}&body-format=storage`
    : `/wiki/api/v2/pages?limit=${batchLimit}&body-format=storage`;

  const pagesResp = await adapter.requestConfluence(queryPath, {
    method: 'GET',
    headers: { Accept: 'application/json' }
  });

  if (!pagesResp.ok) {
    return { ok: false, status: pagesResp.status, error: 'CONFLUENCE_INTERNAL_API_ERROR' };
  }

  const data = await pagesResp.json();
  const auditedPages = [];
  let flaggedCount = 0;

  for (const page of data.results || []) {
    const evaluation = scoreConfluencePageAiReadiness(page, nowMs);
    auditedPages.push(evaluation);

    if (evaluation.shouldExcludeFromAi && isLicensed) {
      await adapter.requestConfluence(`/wiki/rest/api/content/${encodeURIComponent(evaluation.pageId)}/label`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify([{ prefix: 'global', name: 'ai-exclude-stale' }])
      });
      flaggedCount++;
    } else if (evaluation.shouldExcludeFromAi) {
      flaggedCount++;
    }
  }

  const nextLink = String(data._links?.next || '');
  const cursorMatch = nextLink.match(/[?&]cursor=([^&]+)/);
  const nextCursor = cursorMatch ? decodeURIComponent(cursorMatch[1]) : '';

  await adapter.storageSet('scan_cursor', nextCursor);
  const summary = {
    scannedAtIso: new Date(nowMs).toISOString(),
    isLicensed,
    batchLimit,
    scannedCount: auditedPages.length,
    flaggedForAiExclusion: flaggedCount,
    labelsApplied: isLicensed ? flaggedCount : 0,
    nextCursor,
    auditedPages
  };
  await adapter.storageSet('last_audit_summary', summary);

  return { ok: true, ...summary };
}

export async function renderDashboardSummary(_event = {}, _context = {}, forgeAdapter = null) {
  const adapter = forgeAdapter || (await loadDefaultForgeAdapter());
  const summary = (await adapter.storageGet('last_audit_summary')) || {
    scannedCount: 0,
    flaggedForAiExclusion: 0,
    note: 'No scan executed yet.'
  };
  return { ok: true, badge: 'RUNS_ON_ATLASSIAN_ZERO_EGRESS', summary };
}

async function loadDefaultForgeAdapter() {
  const forgeMod = await import('@forge/api');
  const api = forgeMod.default;
  const { storage, assumeTrustedRoute } = forgeMod;
  return {
    storageGet: (k) => storage.get(k),
    storageSet: (k, v) => storage.set(k, v),
    requestConfluence: (rawPath, opts) => api.asApp().requestConfluence(assumeTrustedRoute(rawPath), opts)
  };
}
