import { defineCollection } from 'astro:content';
import { docsLoader } from '@astrojs/starlight/loaders';
import { docsSchema } from '@astrojs/starlight/schema';
import { blogSchema } from 'starlight-blog/schema';
import { z } from 'astro/zod';

export const collections = {
	docs: defineCollection({
		loader: docsLoader(),
		schema: docsSchema({
			extend: (context) =>
				blogSchema(context).extend({
					// The Loopress CLI and WordPress plugin versions current when a blog post was
					// published, shown next to the post's date. Optional: not every post demos a
					// specific version-dependent feature (drafts, pre-release posts).
					cliVersion: z.string().optional(),
					wordpressPluginVersion: z.string().optional(),
					// Which plugin edition provides the feature a page documents, rendered as a note at
					// the top of the page by MarkdownContent.astro. `light`: both editions (Loopress Light
					// and Loopress Full). `full`: Loopress Full only.
					edition: z.enum(['light', 'full']).optional(),
					// Documented but not released yet: renders a "Coming soon" note at the top of the page and
					// a "Soon" badge in the sidebar. Remove the line at the release.
					soon: z.boolean().optional(),
					// Cookbook recipes only: which Loopress mechanism the recipe is built on, drives
					// the closing CTA that MarkdownContent.astro appends automatically. `site`: a recipe
					// built from several Loopress resources (post types, taxonomies, routes...) rather
					// than one Composer package.
					kind: z.enum(['route', 'snippet', 'app', 'site']).optional(),
					// Cookbook recipes only: the matching video on the Loopress YouTube channel,
					// embedded above the recipe by MarkdownContent.astro.
					youtubeId: z.string().optional(),
				}),
		}),
	}),
};
