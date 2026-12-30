// Used by the Markdown pages and by the build check: both must leave code alone.
const fence = /^[ \t]*(`{3,}|~{3,})/;
const inlineCode = /``[^\n]+?``|`[^\n`]+`/g;

/**
 * Applies `transform` to everything in `markdown` but fenced code blocks and inline code.
 * @param {string} markdown
 * @param {(prose: string) => string} transform
 */
export function mapProse(markdown, transform) {
	/** @type {string[]} */
	const code = [];
	const hide = (/** @type {string} */ text) => `\0${code.push(text) - 1}\0`;
	const lines = [];
	let open = "";
	let block = [];
	for (const line of markdown.split("\n")) {
		const marker = fence.exec(line)?.[1];
		if (!open && !marker) {
			lines.push(line.replaceAll(inlineCode, hide));
			continue;
		}
		block.push(line);
		if (!open) {
			open = marker ?? "";
		} else if (marker?.startsWith(open) && line.trim() === marker) {
			lines.push(hide(block.join("\n")));
			open = "";
			block = [];
		}
	}
	lines.push(...block);
	return transform(lines.join("\n")).replaceAll(/\0(\d+)\0/g, (_, i) => code[Number(i)] ?? "");
}
