// The Markdown version of every page, next to its HTML: /hooks/ is also at /hooks.md.
import type { APIRoute, GetStaticPaths } from "astro";
import { getCollection, type CollectionEntry } from "astro:content";
import { groupRecipes } from "../lib/cookbook";
import { toMarkdown } from "../lib/markdown";

type Page = { title: string; description?: string; edition?: "light" | "full"; body: string };

const editions = { light: "Loopress Light and Loopress Full", full: "Loopress Full" };

function link(site: URL, path: string, title: string, description?: string) {
	const suffix = description ? `: ${description}` : "";
	return `- [${title}](${new URL(path, site).href})${suffix}`;
}

const page = (entry: CollectionEntry<"docs">): Page => ({ ...entry.data, body: entry.body ?? "" });

export const getStaticPaths: GetStaticPaths = async () => {
	const docs = await getCollection("docs", (entry) => !entry.data.draft);
	const site = new URL(import.meta.env.SITE);

	// The bodies of the two listing pages are generated, so they are built here as lists of links.
	const recipes = groupRecipes(docs.filter((entry) => entry.id.startsWith("cookbook/")))
		.map(({ label, recipes }) => {
			const links = recipes.map((r) => link(site, r.href, r.title, r.description));
			return [`## ${label}`, "", ...links].join("\n");
		})
		.join("\n\n");
	const posts = docs
		.filter((entry) => entry.id.startsWith("blog/"))
		.sort((a, b) => Number(b.data.date) - Number(a.data.date))
		.map((entry) => link(site, `/${entry.id}/`, entry.data.title, entry.data.description))
		.join("\n");

	return [
		...docs.map((entry) => {
			const props = page(entry);
			if (entry.id === "cookbook") props.body += `\n\n${recipes}`;
			if (entry.data.youtubeId) {
				props.body = `[Watch the video](https://www.youtube.com/watch?v=${entry.data.youtubeId})\n\n${props.body}`;
			}
			return { params: { slug: entry.id }, props };
		}),
		{ params: { slug: "blog" }, props: { title: "Blog", body: posts } satisfies Page },
	];
};

export const GET: APIRoute<Page> = ({ props, params, site }) => {
	const url = new URL(`/${params.slug}/`, site);
	const head = [
		`# ${props.title}`,
		props.description && `> ${props.description}`,
		props.edition && `Edition: ${editions[props.edition]}`,
		`Canonical URL: ${url.href}`,
	];
	// eslint-disable-next-line n/no-unsupported-features/node-builtins -- Astro runs on Node 24
	return new Response([...head.filter(Boolean), toMarkdown(props.body, url)].join("\n\n") + "\n", {
		headers: { "Content-Type": "text/markdown; charset=utf-8" },
	});
};
