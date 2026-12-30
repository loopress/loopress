// Build assertion: llms-small.txt stays small, llms.txt links every documentation set, and every
// page has a clean Markdown version next to its HTML.
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { mapProse } from "../src/lib/prose.mjs";

const max = 120 * 1024;
const size = statSync("dist/llms-small.txt").size;
if (size > max) {
	console.error(`llms-small.txt is ${size} bytes, above ${max}`);
	process.exit(1);
}
const index = readFileSync("dist/llms.txt", "utf8");
for (const set of ["core-concepts", "cli-reference", "resource-guides", "ci-and-wordpress-plugin", "cookbook", "blog"]) {
	if (!index.includes(`/_llms-txt/${set}.txt`) || !existsSync(`dist/_llms-txt/${set}.txt`)) {
		console.error(`llms.txt does not link the ${set} set`);
		process.exit(1);
	}
}

// Every page but the 404 and the thin blog listings (tags, authors, pagination) has its .md.
const noMarkdown = /^(404|blog\/(tags|authors)\/.+|blog\/\d+)$/;
const pages = readdirSync("dist", { recursive: true })
	.filter((file) => file.endsWith("/index.html"))
	.map((file) => file.slice(0, -"/index.html".length))
	.filter((page) => !noMarkdown.test(page));
const errors = [];
for (const page of pages) {
	const file = `dist/${page}.md`;
	if (!existsSync(file)) {
		errors.push(`${file} is missing`);
		continue;
	}
	const markdown = readFileSync(file, "utf8");
	// Title and canonical URL alone is an empty page.
	if (!markdown.split(/^Canonical URL: .*$/m)[1]?.trim()) errors.push(`${file} is empty`);
	mapProse(markdown, (prose) => {
		const found = /^import\s(?:[^\n"']*\sfrom\s|\s*["']).*$/m.exec(prose) ?? /<!--|(?<!\\)<\/?[a-z][^\n<>]*>/i.exec(prose);
		if (found) errors.push(`${file} holds an import line or a tag: ${found[0]}`);
		return prose;
	});
}
if (pages.length === 0 || errors.length > 0) {
	console.error(errors.join("\n") || "no page found in dist");
	process.exit(1);
}
console.log(`${pages.length} Markdown pages checked`);
