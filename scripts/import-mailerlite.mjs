#!/usr/bin/env node
// Imports new sent MailerLite campaigns as MDX files.
//
// Auth:    process.env.MAILERLITE_API_KEY  (read scope is enough)
// Output:  src/content/newsletter/{NN}-{slug}.mdx
// Tracking: each MDX has `mailerliteId:` in frontmatter so we never re-import.
//
// Exit codes:
//   0 — success (may be a no-op if there are no new campaigns)
//   1 — config error (missing API key)
//   2 — API error
//
// Run:    npm run import
//
// In CI:  the GitHub Action commits any new files and triggers Vercel rebuild.

import { readdirSync, readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import TurndownService from 'turndown';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const CONTENT_DIR = join(ROOT, 'src/content/newsletter');

const API_KEY = process.env.MAILERLITE_API_KEY;
const API_BASE = 'https://connect.mailerlite.com/api';

if (!API_KEY) {
  console.error('[import] MAILERLITE_API_KEY is not set.');
  process.exit(1);
}

if (!existsSync(CONTENT_DIR)) mkdirSync(CONTENT_DIR, { recursive: true });

// ── 1. Scan existing issues ─────────────────────────────────────────
function scanExisting() {
  const files = existsSync(CONTENT_DIR)
    ? readdirSync(CONTENT_DIR).filter((f) => f.endsWith('.mdx') || f.endsWith('.md'))
    : [];
  const ids = new Set();
  let maxIssue = 0;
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
  return { ids, maxIssue };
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

// Strip MailerLite tracking pixels and click-redirect wrappers.
turndown.addRule('mailerlite-tracking-pixel', {
  filter: (node) =>
    node.nodeName === 'IMG' &&
    /mailerlite|track|pixel|open\?/i.test(node.getAttribute('src') || ''),
  replacement: () => '',
});

// MailerLite click-tracking links look like:
// https://email.mailerlite.com/c/.../{base64url-of-original}
// Best effort: if we recognize the redirect, leave the visible text only.
turndown.addRule('mailerlite-click-redirect', {
  filter: (node) => {
    if (node.nodeName !== 'A') return false;
    const href = node.getAttribute('href') || '';
    return /email\.mailerlite\.com\/c\//i.test(href);
  },
  replacement: (content) => content,
});

// Drop unsubscribe / preferences blocks (text-based heuristic).
function stripUnsubscribeFooter(html) {
  return html
    .replace(/<table[^>]*class="[^"]*ml-footer[^"]*"[\s\S]*?<\/table>/gi, '')
    .replace(/<div[^>]*class="[^"]*(?:ml-footer|footer-unsubscribe)[^"]*"[\s\S]*?<\/div>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '');
}

function htmlToMdBody(html) {
  const cleaned = stripUnsubscribeFooter(html);
  let md = turndown.turndown(cleaned);
  // Collapse 3+ blank lines.
  md = md.replace(/\n{3,}/g, '\n\n');
  // Remove zero-width / nbsp leftovers from email HTML.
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
  // Description: first 200 chars of body text, fallback to subject.
  const bodyText = (campaign.preheader || subject).slice(0, 200);
  const sentAt = campaign.delivery_schedule?.delivered_at
    || campaign.delivered_at
    || campaign.finished_at
    || campaign.updated_at
    || new Date().toISOString();

  const html = campaign.emails?.[0]?.content
    || campaign.html
    || '';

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

// ── 6. Main ─────────────────────────────────────────────────────────
async function main() {
  const { ids: imported, maxIssue } = scanExisting();
  console.log(`[import] ${imported.size} previously imported, max issue #${maxIssue}.`);

  const list = await fetchSentCampaigns();
  // API ordering varies — we sort oldest→newest so issue numbers increment chronologically.
  const newest = list
    .filter((c) => !imported.has(String(c.id)))
    .sort((a, b) => {
      const ad = new Date(a.delivered_at || a.finished_at || a.updated_at || 0).valueOf();
      const bd = new Date(b.delivered_at || b.finished_at || b.updated_at || 0).valueOf();
      return ad - bd;
    });

  if (newest.length === 0) {
    console.log('[import] No new sent campaigns.');
    return;
  }

  let next = maxIssue + 1;
  for (const c of newest) {
    // The list endpoint sometimes omits HTML — fetch detail to be safe.
    const detail = await fetchCampaignDetail(c.id) || c;
    const file = writeIssue(detail, next);
    console.log(`[import] wrote ${file} (issue #${pad(next)}, mailerliteId=${c.id})`);
    next++;
  }
  console.log(`[import] done — ${newest.length} new issue(s).`);
}

main().catch((err) => {
  console.error('[import] fatal:', err);
  process.exit(2);
});
