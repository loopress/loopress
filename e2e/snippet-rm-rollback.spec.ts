import { expect, output, test } from "./helpers/environment.js";
import { restGet, restPost } from "./helpers/rest.js";
import { setPluginActive } from "./helpers/wp-admin.js";

// Pin the site to WPCode only, like the other snippet specs.
test.beforeAll(async ({ requestUtils }) => {
	await setPluginActive(requestUtils, "code-snippets", false);
	await setPluginActive(requestUtils, "insert-headers-and-footers", true);
});

async function snippetNamed(
	request: Parameters<typeof restGet>[0],
	wp: Parameters<typeof restGet>[1],
	name: string,
) {
	const list = (await (await restGet(request, wp, "loopress/v1/snippets")).json()) as Array<{
		id: number;
		name: string;
	}>;
	return list.find((snippet) => snippet.name === name);
}

// `rm` saves a snapshot before deleting, so a snippet that exists only on the site (no file in
// the repo, the case a deletion would lose for good) comes back with `lps snippet rollback`.
test("snippet rollback puts back a snippet that snippet rm deleted, with no file in the repo", async ({
	request,
	runCli,
	wp,
}) => {
	const name = `E2E rm rollback ${Date.now()}`;
	const created = await restPost(request, wp, "loopress/v1/snippets", {
		active: false,
		code: "// e2e rm rollback",
		description: "Created on the site only",
		insertMethod: "auto",
		location: "everywhere",
		name,
		priority: 10,
		shortcodeAttributes: [],
		tags: [],
		type: "php",
	});
	expect(created.ok()).toBe(true);
	const { id } = (await created.json()) as { id: number };

	const removed = await runCli(["snippet", "rm", String(id), "--yes"]);
	expect(removed.exitCode).toBe(0);
	expect(output(removed)).toContain("Undo with `lps snippet rollback`.");
	expect(await snippetNamed(request, wp, name)).toBeUndefined();

	const rolledBack = await runCli(["snippet", "rollback", "--yes"]);
	expect(rolledBack.exitCode, output(rolledBack)).toBe(0);
	expect(await snippetNamed(request, wp, name)).toBeDefined();
});
