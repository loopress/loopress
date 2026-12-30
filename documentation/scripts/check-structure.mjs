// Build assertion: every resource page follows the template of README.md ("Writing a page"),
// so the pages cannot diverge again. Only `##` headings are checked, outside code fences.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const docsDir = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "content", "docs");

const PAGES = [
	"acf.md",
	"apps/index.md",
	"block-patterns.md",
	"composer/index.md",
	"custom-post-types.md",
	"dynamic-blocks.md",
	"forms.md",
	"hooks.md",
	"menus.md",
	"options.md",
	"pages.md",
	"plugins.md",
	"post-meta.md",
	"roles.md",
	"routes/index.mdx",
	"snippets.md",
	"taxonomies.md",
	"themes.md",
];

// The exceptions, all of them here.
// Nothing shows in wp-admin: these pages say so in a line of Behavior.
const NOT_IN_ADMIN = ["options.md", "plugins.md"];
// One page for several resources: a section per resource stands for File format.
const OWN_SECTIONS = {
	"themes.md": ["Versions", "Global Styles", "Templates and parts", "Theme CSS"],
};

// `## When to use ...` is the only optional section, only right after the intro.
function expected(page) {
	return [
		"Quick example",
		...(OWN_SECTIONS[page] ?? ["File format"]),
		"Behavior",
		"Commands",
		...(NOT_IN_ADMIN.includes(page) ? [] : ["In wp-admin"]),
		"Related",
	];
}

function headings(page) {
	const found = [];
	let fence = null; // the opening marker, "```" or "~~~~"
	for (const line of readFileSync(join(docsDir, page), "utf8").split("\n")) {
		const text = line.trimStart();
		const marker = text.match(/^(?:`{3,}|~{3,})/)?.[0];
		if (fence) {
			// Closed only by the same character, at least as long, with nothing after it.
			if (marker?.startsWith(fence) && !text.slice(marker.length).trim()) fence = null;
		} else if (marker) fence = marker;
		else if (line.startsWith("## ")) found.push(line.slice(3).trim());
	}
	return found;
}

const errors = [];
for (const page of PAGES) {
	const found = headings(page);
	if (found[0]?.startsWith("When to use ")) found.shift();
	const want = expected(page);
	if (found.join("\n") !== want.join("\n")) {
		errors.push(`${page}\n  expected: ${want.join(" | ")}\n  found:    ${found.join(" | ")}`);
	}
}

if (errors.length > 0) {
	console.error(`Resource pages off the template (documentation/README.md):\n${errors.join("\n")}`);
	process.exit(1);
}
console.log(`Structure: ${PAGES.length} resource pages follow the template.`);
