#!/usr/bin/env node
// Imports new sent MailerLite campaigns as MDX files.
//
// Required env:
//   MAILERLITE_API_KEY    Read-scope token from MailerLite → Integrations → API
//
// Optional env (filters — set as GitHub repo Variables, not Secrets):
//   MAILERLITE_GROUP_ID    Only import campaigns sent to this group ID.
//   MAILERLITE_SEGMENT_ID  Only import campaigns sent to this segment ID.
//                          GROUP_ID and SEGMENT_ID compose as OR — set either
//                          or both. With neither set, all sent campaigns are
//                          eligible (= MailerLite firehose, dangerous).
//   IMPORT_SINCE           ISO date (e.g. "2026-05-11"). Skip campaigns
//                          delivered before this date. Independent of group/
//                          segment filters; always applied if set.
//
// Output:   src/content/newsletter/{NN}-{slug}.mdx
// Ledger:   .imported-campaigns.json (persistent dedup — survives MDX deletion)
//
// Exit codes:
//   0 — success (may be a no-op)
//   1 — config error (missing API key)
//   2 — API error

import { readdirSync, readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import TurndownService from 'turndown';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const CONTENT_DIR = join(ROOT, 'src/content/newsletter');
const LEDGER_PATH = join(ROOT, '.imported-campaigns.json');

const API_KEY = process.env.MAILERLITE_API_KEY;
const API_BASE = 'https://connect.mailerlite.com/api';

const GROUP_ID = (process.env.MAILERLITE_GROUP_ID || '').trim();
const SEGMENT_ID = (process.env.MAILERLITE_SEGMENT_ID || '').trim();
const IMPORT_SINCE = process.env.IMPORT_SINCE
  ? new Date(process.env.IMPORT_SINCE)
  : null;

if (!API_KEY) {
  console.error('[import] MAILERLITE_API_KEY is not set.');
  process.exit(1);
}
if (IMPORT_SINCE && Number.isNaN(IMPORT_SINCE.valueOf())) {
  console.error(`[import] IMPORT_SINCE is not a valid date: "${process.env.IMPORT_SINCE}"`);
  process.exit(1);
}

if (!existsSync(CONTENT_DIR)) mkdirSync(CONTENT_DIR, { recursive: true });

// ── 1. Persistent ledger ────────────────────────────────────────────
// Why both ledger + frontmatter? Ledger remembers IDs even after the MDX is
// deleted (e.g. cleaning up a bad import). Frontmatter is for human-readable
// traceability. The two are merged on read; ledger is rewritten on every run.
function readLedger() {
  if (!existsSync(LEDGER_PATH)) return {};
  try { return JSON.parse(readFileSync(LEDGER_PATH, 'utf8')); }
  catch { return {}; }
}
function writeLedger(ledger) {
  writeFileSync(LEDGER_PATH, JSON.stringify(ledger, null, 2) + '\n', 'utf8');
}

function scanExisting() {
  const ledger = readLedger();
  const ids = new Set(Object.keys(ledger));
  let maxIssue = 0;
  const files = existsSync(CONTENT_DIR)
    ? readdirSync(CONTENT_DIR).filter((f) => f.endsWith('.mdx') || f.endsWith('.md'))
    : [];
  for (const f of files) {
    const raw = readFileSync(join(CONTENT_DIR, f), 'utf8');
    const m = raw.match(/^---\s*\n([\s\S]*?)\n---/);
    if (!m) continue;
    const fm = m[1];
    const idMatch = fm.match(/^mailerliteId:\s*['"]?(.+?)['"]?\s*$/m);
    if (idMatch) ids.add(idMatch[1]);
    const numMatch = fm.match(/^issueNumber:\s*(\d+)\s*$/m);
    if (numMatch) maxIssue = Math.max(maxIssue, parseInt(numMatch[1], 10));
  }
  return { ids, maxIssue, ledger };
}

// ── 2. Fetch campaigns ──────────────────────────────────────────────
async function fetchSentCampaigns() {
  const url = `${API_BASE}/campaigns?filter[status]=sent&limit=25`;
  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${API_KEY}`,
      Accept: 'application/json',
    },
  });
  if (!res.ok) {
    console.error(`[import] MailerLite API error: ${res.status} ${res.statusText}`);
    console.error(await res.text());
    process.exit(2);
  }
  const json = await res.json();
  return json.data || [];
}

async function fetchCampaignDetail(id) {
  const res = await fetch(`${API_BASE}/campaigns/${id}`, {
    headers: { Authorization: `Bearer ${API_KEY}`, Accept: 'application/json' },
  });
  if (!res.ok) return null;
  const json = await res.json();
  return json.data || null;
}

// ── 3. HTML → Markdown ──────────────────────────────────────────────
const turndown = new TurndownService({
  headingStyle: 'atx',
  codeBlockStyle: 'fenced',
  bulletListMarker: '-',
  emDelimiter: '_',
});

turndown.addRule('mailerlite-tracking-pixel', {
  filter: (node) =>
    node.nodeName === 'IMG' &&
    /mailerlite|track|pixel|open\?/i.test(node.getAttribute('src') || ''),
  replacement: () => '',
});

turndown.addRule('mailerlite-click-redirect', {
  filter: (node) => {
    if (node.nodeName !== 'A') return false;
    const href = node.getAttribute('href') || '';
    return /email\.mailerlite\.com\/c\//i.test(href);
  },
  replacement: (content) => content,
});

function stripUnsubscribeFooter(html) {
  return html
    .replace(/<table[^>]*class="[^"]*ml-footer[^"]*"[\s\S]*?<\/table>/gi, '')
    .replace(/<div[^>]*class="[^"]*(?:ml-footer|footer-unsubscribe)[^"]*"[\s\S]*?<\/div>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '');
}

function htmlToMdBody(html) {
  let md = turndown.turndown(stripUnsubscribeFooter(html));

  // Cut everything from the standard MailerLite footer onward.
  md = md.replace(/You received this email because[\s\S]*$/i, '');
  md = md.replace(/\[Unsubscribe\][\s\S]*$/i, '');

  // Strip MailerLite template vars: {$name}, {$unsubscribe}, {$preferences}, {$email}, …
  // These break the MDX build (parsed as JSX expressions).
  md = md.replace(/\{\$[a-zA-Z0-9_]+\}/g, '');

  // Drop links left empty after var stripping: [text](), [text]( ), [](anything).
  md = md.replace(/\[([^\]]*)\]\(\s*\)/g, '$1');
  md = md.replace(/\[\s*\]\([^)]*\)/g, '');
  // Drop residual "| " separators left between unsubscribe/preferences links.
  md = md.replace(/^\s*\|\s*$/gm, '');

  // Defensive: escape any remaining { } so MDX never tries to JSX-eval them.
  md = md.replace(/\{/g, '\\{').replace(/\}/g, '\\}');

  // Cleanup whitespace.
  md = md.replace(/\n{3,}/g, '\n\n');
  md = md.replace(/[​‌‍﻿]/g, '').replace(/ /g, ' ');
  return md.trim();
}

// ── 4. Slug + filename ──────────────────────────────────────────────
function slugify(s) {
  return (s || 'issue')
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 60);
}

function pad(n) {
  return String(n).padStart(2, '0');
}

// ── 5. Frontmatter + write ──────────────────────────────────────────
function escapeQuotes(s) {
  return (s || '').replace(/"/g, '\\"');
}

function buildMdx(campaign, issueNumber) {
  const subject = campaign.subject || campaign.name || `Issue ${pad(issueNumber)}`;
  const title = subject;
  const bodyText = (campaign.preheader || subject).slice(0, 200);
  const sentAt = campaign.delivery_schedule?.delivered_at
    || campaign.delivered_at
    || campaign.finished_at
    || campaign.updated_at
    || new Date().toISOString();

  const html = campaign.emails?.[0]?.content || campaign.html || '';
  const body = htmlToMdBody(html);

  const frontmatter = [
    '---',
    `title: "${escapeQuotes(title)}"`,
    `description: "${escapeQuotes(bodyText)}"`,
    `date: ${new Date(sentAt).toISOString()}`,
    `issueNumber: ${issueNumber}`,
    `mailerliteId: "${campaign.id}"`,
    'draft: false',
    '---',
    '',
  ].join('\n');

  return frontmatter + body + '\n';
}

function writeIssue(campaign, issueNumber) {
  const subject = campaign.subject || campaign.name || `issue-${issueNumber}`;
  const filename = `${pad(issueNumber)}-${slugify(subject)}.mdx`;
  const filepath = join(CONTENT_DIR, filename);
  const mdx = buildMdx(campaign, issueNumber);
  writeFileSync(filepath, mdx, 'utf8');
  return filename;
}

// ── 6. Filters ──────────────────────────────────────────────────────
// Normalize any "list of groups/segments" shape MailerLite returns into
// an array of stringified IDs.
function normalizeIds(arr) {
  return (arr || [])
    .map((x) => (typeof x === 'object' ? x.id : x))
    .filter(Boolean)
    .map(String);
}

function campaignGroups(c) {
  return normalizeIds(
    c.groups
      || c.recipients?.groups
      || c.recipients?.included_groups
      || []
  );
}

function campaignSegments(c) {
  return normalizeIds(
    c.segments
      || c.recipients?.segments
      || c.recipients?.included_segments
      || []
  );
}

function deliveredAt(c) {
  const t = c.delivery_schedule?.delivered_at
    || c.delivered_at
    || c.finished_at
    || c.updated_at
    || 0;
  return new Date(t);
}

// GROUP_ID and SEGMENT_ID compose as OR: a campaign passes if it matches
// EITHER filter. This lets you funnel from multiple sources (e.g. a one-off
// group send plus a segment-targeted blast) into the same archive.
function passesRecipientFilter(c) {
  if (!GROUP_ID && !SEGMENT_ID) return true;
  if (GROUP_ID && campaignGroups(c).includes(GROUP_ID)) return true;
  if (SEGMENT_ID && campaignSegments(c).includes(SEGMENT_ID)) return true;
  return false;
}

function passesFilters(c) {
  if (!passesRecipientFilter(c)) return false;
  if (IMPORT_SINCE && deliveredAt(c) < IMPORT_SINCE) return false;
  return true;
}

// ── 7. Main ─────────────────────────────────────────────────────────
async function main() {
  const { ids: imported, maxIssue, ledger } = scanExisting();
  console.log(`[import] ${imported.size} previously imported, max issue #${maxIssue}.`);
  if (GROUP_ID) console.log(`[import] filtering by MAILERLITE_GROUP_ID=${GROUP_ID}`);
  if (SEGMENT_ID) console.log(`[import] filtering by MAILERLITE_SEGMENT_ID=${SEGMENT_ID}`);
  if (IMPORT_SINCE) console.log(`[import] filtering by IMPORT_SINCE=${IMPORT_SINCE.toISOString()}`);

  const list = await fetchSentCampaigns();
  console.log(`[import] fetched ${list.length} sent campaigns from MailerLite`);

  const newest = list
    .filter((c) => !imported.has(String(c.id)))
    .filter(passesFilters)
    .sort((a, b) => deliveredAt(a).valueOf() - deliveredAt(b).valueOf());

  if (newest.length === 0) {
    console.log('[import] No new sent campaigns matching filters.');
    return;
  }

  let next = maxIssue + 1;
  for (const c of newest) {
    const detail = (await fetchCampaignDetail(c.id)) || c;
    const file = writeIssue(detail, next);
    ledger[String(c.id)] = {
      issueNumber: next,
      file,
      importedAt: new Date().toISOString(),
      deliveredAt: deliveredAt(c).toISOString(),
    };
    console.log(`[import] wrote ${file} (issue #${pad(next)}, mailerliteId=${c.id})`);
    next++;
  }
  writeLedger(ledger);
  console.log(`[import] done — ${newest.length} new issue(s).`);
}

main().catch((err) => {
  console.error('[import] fatal:', err);
  process.exit(2);
});
