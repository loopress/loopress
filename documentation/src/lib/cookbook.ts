import type { CollectionEntry } from "astro:content";

// Keep in sync with the "Cookbook" sidebar section in astro.config.mjs.
const categoryLabels: Record<string, string> = {
	"documents-and-files": "Documents & Files",
	"content-and-data": "Content & Data",
	"search-and-data-services": "Search & Data Services",
	"auth-and-security": "Auth & Security",
	"third-party-integrations": "Third-Party Integrations",
	"site-as-code": "Site as Code",
};

/** The recipes of the cookbook index, grouped by category in sidebar order. */
export function groupRecipes(recipes: CollectionEntry<"docs">[]) {
	const byCategory = new Map<string, CollectionEntry<"docs">[]>();
	for (const recipe of recipes) {
		const category = recipe.id.split("/")[1] ?? "";
		if (!byCategory.has(category)) byCategory.set(category, []);
		byCategory.get(category)!.push(recipe);
	}

	return Object.keys(categoryLabels)
		.filter((category) => byCategory.has(category))
		.map((category) => ({
			label: categoryLabels[category],
			recipes: byCategory
				.get(category)!
				.sort((a, b) => a.data.title.localeCompare(b.data.title))
				.map((r) => ({ href: `/${r.id}/`, title: r.data.title, description: r.data.description })),
		}));
}
