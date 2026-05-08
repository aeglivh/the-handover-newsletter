import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';

const newsletter = defineCollection({
  loader: glob({ pattern: '**/*.{md,mdx}', base: './src/content/newsletter' }),
  schema: z.object({
    title: z.string(),
    description: z.string(),
    date: z.coerce.date(),
    issueNumber: z.number().int().nonnegative(),
    author: z.string().default('Andrea Egli-Hehl'),
    pullQuote: z.string().optional(),
    ogImage: z.string().optional(),
    draft: z.boolean().default(false),
    mailerliteId: z.string().optional(),
  }),
});

export const collections = { newsletter };
