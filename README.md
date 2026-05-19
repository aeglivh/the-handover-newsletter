# The Handover

A monthly newsletter site that publishes itself when a campaign is sent from MailerLite.

- **Stack**: Astro + MDX, deployed on Vercel
- **Look**: Swiss editorial dark — paper-cream type on warm off-black, orange highlight
- **Cadence**: monthly; an hourly GitHub Action polls MailerLite for new sent campaigns

## How auto-publish works

```
You hit "Send" in MailerLite
        ↓
Hourly cron in .github/workflows/import-newsletter.yml
        ↓
scripts/import-mailerlite.mjs   (fetch sent campaigns, skip already-imported)
        ↓
HTML → MDX (turndown + sanitizer)   →   src/content/newsletter/{NN}-{slug}.mdx
        ↓
git commit + push to main
        ↓
Vercel auto-deploy
        ↓
Issue is live at /{NN}-{slug}/
```

Each MDX carries `mailerliteId:` in frontmatter so a campaign is never imported twice.

## One-time setup

### 1. Push to GitHub

```bash
git init
git add .
git commit -m "Initial scaffold"
git remote add origin https://github.com/aeglivh/the-handover-newsletter.git
git push -u origin main
```

### 2. Generate a MailerLite API key

1. MailerLite dashboard → **Integrations** → **API**
2. Generate a token; **Read** scope is enough.

### 3. Add the API key as a GitHub secret

Repo **Settings** → **Secrets and variables** → **Actions** → **Secrets** tab → **New repository secret**

| Name                  | Value         |
| --------------------- | ------------- |
| `MAILERLITE_API_KEY`  | (paste token) |

### 3a. Create a MailerLite Group + add its ID as a GitHub variable (important)

Without this, the importer pulls **every** sent campaign from your MailerLite account — including lead-gen, customer onboarding sequences, and one-off blasts. You almost certainly want only Handover campaigns in the archive.

1. MailerLite → **Subscribers** → **Groups** → **Create group** → name it e.g. "The Handover Subscribers".
2. Open the group → look at the URL: `https://dashboard.mailerlite.com/subscribers/groups/{GROUP_ID}/...` — copy the numeric ID.
3. GitHub repo → **Settings** → **Secrets and variables** → **Actions** → **Variables** tab → **New repository variable**

| Name                     | Value                              |
| ------------------------ | ---------------------------------- |
| `MAILERLITE_GROUP_ID`    | (numeric group ID, if sending to a group)   |
| `MAILERLITE_SEGMENT_ID`  | (numeric segment ID, if sending to a segment) |
| `IMPORT_SINCE`           | (optional, e.g. `2026-05-11`)      |

Set whichever recipient type you actually use. They compose as **OR** — a campaign matches if it was sent to either the configured group or the configured segment. If you sometimes do both, set both.

From now on, **only campaigns sent to one of those recipients will be imported**. Lead-gen and onboarding emails sent to other groups/segments stay invisible to this repo.

### 4. Connect Vercel

1. New Project → import `aeglivh/the-handover-newsletter`
2. Framework preset: **Astro** (auto-detected)
3. Environment variables:
   - `SITE_URL` — your final domain (e.g. `https://the-handover.example`)
   - `SUBSCRIBE_URL` — MailerLite subscribe page or form URL (used by nav/footer/CTAs)
4. Deploy.

Vercel auto-deploys on every push to `main`, so the importer's commits ship the site automatically.

### 5. (Optional) Drop in self-hosted fonts

The site falls back to system fonts until you place these files at `public/fonts/`:

- `inter-variable-latin.woff2` — from [Inter releases](https://github.com/rsms/inter/releases) (rename `InterVariable.woff2`)
- `jetbrains-mono-variable-latin.woff2` — from [JetBrains Mono](https://www.jetbrains.com/lp/mono/) (rename `JetBrainsMono[wght].woff2`)

Self-hosted = GDPR-friendly (no Google Fonts requests).

## Local development

```bash
npm install
npm run dev          # http://localhost:4321
npm run build        # production build
npm run preview
```

## Content

Issues live at [src/content/newsletter/](src/content/newsletter/). Each MDX file:

```mdx
---
title: "The cost of saying yes"
description: "A short hook for the homepage card and OG meta."
date: 2026-05-31T09:00:00.000Z
issueNumber: 4
author: "Andrea Egli-Hehl"
mailerliteId: "12345"
draft: false
---

Body copy in Markdown. Headings (`##`, `###`), bold, italic, lists, blockquotes,
images, code — all styled by `src/layouts/IssueLayout.astro`.
```

Filenames are `{NN}-{slug}.mdx` and the slug becomes the URL: `/04-the-cost-of-saying-yes/`.

## Manual import (skip the cron)

```bash
MAILERLITE_API_KEY=ml_xxx npm run import
```

Writes any new sent campaigns into [src/content/newsletter/](src/content/newsletter/). Review the diff, commit, push.

## Project layout

```
src/
├── components/   SharedNav, SharedFooter, LenisScroll
├── content/
│   └── newsletter/   ← MDX issues live here
├── layouts/      BaseLayout, IssueLayout
├── lib/          newsletter.ts (sort, prev/next, formatters)
├── pages/
│   ├── index.astro     ← Substack-style archive
│   ├── [...slug].astro ← individual issue
│   └── rss.xml.ts
└── styles/       globals.css (dark palette)
scripts/
└── import-mailerlite.mjs
.github/workflows/
└── import-newsletter.yml
```

## Customizing the look

The dark palette lives in [src/styles/globals.css](src/styles/globals.css) as CSS variables (`--paper`, `--ink`, `--highlight`, etc.). Change them in one place; everything cascades.
