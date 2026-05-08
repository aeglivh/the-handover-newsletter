import rss from '@astrojs/rss';
import type { APIContext } from 'astro';
import { getPublishedIssues, formatIssueNumber, formatMonth } from '../lib/newsletter';

export async function GET(context: APIContext) {
  const issues = await getPublishedIssues();
  return rss({
    title: 'The Handover',
    description:
      'A monthly letter on web design, client work, and what gets handed off in between.',
    site: context.site ?? 'https://the-handover-newsletter.vercel.app',
    items: issues.map((issue) => ({
      title: `Issue ${formatIssueNumber(issue.data.issueNumber)} (${formatMonth(issue.data.date)}) — ${issue.data.title}`,
      description: issue.data.description,
      pubDate: issue.data.date,
      link: `/${issue.id}/`,
      author: issue.data.author,
    })),
    customData: '<language>en-us</language>',
  });
}
