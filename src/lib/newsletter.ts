import { getCollection, type CollectionEntry } from 'astro:content';

export type Issue = CollectionEntry<'newsletter'>;

export async function getPublishedIssues(): Promise<Issue[]> {
  const issues = await getCollection('newsletter', ({ data }) => !data.draft);
  const filtered = import.meta.env.DEV
    ? issues
    : issues.filter((i) => i.data.date <= new Date());
  return filtered.sort(
    (a, b) => b.data.issueNumber - a.data.issueNumber,
  );
}

export function getAdjacentIssues(
  current: Issue,
  all: Issue[],
): { prev: Issue | null; next: Issue | null } {
  const sorted = [...all].sort(
    (a, b) => a.data.issueNumber - b.data.issueNumber,
  );
  const idx = sorted.findIndex((i) => i.id === current.id);
  return {
    prev: idx > 0 ? sorted[idx - 1] : null,
    next: idx >= 0 && idx < sorted.length - 1 ? sorted[idx + 1] : null,
  };
}

export function formatDate(date: Date): string {
  return new Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  }).format(date);
}

export function formatMonth(date: Date): string {
  return new Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    month: 'long',
  }).format(date);
}

export function formatIssueNumber(n: number): string {
  return n.toString().padStart(2, '0');
}

export function getReadingTime(issue: Issue): number {
  const text = issue.body ?? '';
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.round(words / 220));
}

export function getCoverImage(issue: Issue): string {
  return issue.data.ogImage || `/og/${issue.id}.png`;
}
