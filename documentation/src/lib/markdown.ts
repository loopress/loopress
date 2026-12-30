// Turns the source of a docs page into the plain Markdown served at `<page>.md`: no imports, no
// JSX, absolute links. Code blocks and inline code are never touched. A component that is not
// listed here stays in the output and fails scripts/check-llms.mjs.
import pkg from "../../../wordpress-plugin/package.json";
import { mapProse } from "./prose.mjs";

const attribute = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];

function pluginDownload(edition: string | undefined) {
	if (edition !== "full") return "[Loopress Light on WordPress.org](https://wordpress.org/plugins/loopress-light/)";
	const tag = `wordpress-plugin%40${pkg.version}`;
	return `[Download loopress-full.zip](https://github.com/loopress/loopress/releases/download/${tag}/loopress-full.zip)`;
}

function transformProse(prose: string, url: URL) {
	return (
		prose
			.replaceAll(/^(?:import|export)\s.*\n?/gm, "")
			.replaceAll(/<!--[\s\S]*?-->/g, "")
			.replaceAll(/<PluginDownload\b[^>]*>/g, (tag) => pluginDownload(attribute(tag, "edition")))
			.replaceAll(/<SetupVideo\s*\/>/g, `[Watch the setup video](${url.href})`)
			.replaceAll(/<video\b[\s\S]*?<\/video>/g, `[Watch the video](${url.href})`)
			.replaceAll(/<Image\b[^>]*>/g, (tag) => `Image: ${attribute(tag, "alt") ?? ""}`)
			.replaceAll(/<\/?code>/g, "`")
			// Wrappers and inline HTML: only their text is kept.
			.replaceAll(/^[ \t]*<\/?(?:figure|SideBySide)>[ \t]*\n?/gm, "")
			.replaceAll(/^[ \t]*<figcaption>(.*)<\/figcaption>/gm, "$1\n")
			.replaceAll(/<\/?kbd>|<a id="[^"]*"><\/a>\n?/g, "")
			.replaceAll(/\]\([#/][^\s)]*/g, (match) => `](${new URL(match.slice(2), url).href}`)
	);
}

export function toMarkdown(body: string, url: URL) {
	return mapProse(body, (prose) => transformProse(prose, url)).trim();
}
