import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, output, test, unwrap } from "./helpers/environment.js";
import { restGet } from "./helpers/rest.js";
import { setPluginActive } from "./helpers/wp-admin.js";

// What only Code Snippets does: it refuses some locations, and turns off a snippet whose code it
// cannot run.
test.beforeAll(async ({ requestUtils }) => {
	await setPluginActive(requestUtils, "insert-headers-and-footers", false);
	await setPluginActive(requestUtils, "code-snippets", true);
});

// The other spec files rely on WPCode alone.
test.afterAll(async ({ requestUtils }) => {
	await setPluginActive(requestUtils, "code-snippets", false);
	await setPluginActive(requestUtils, "insert-headers-and-footers", true);
});

function writeSnippet(
	projectDir: string,
	file: string,
	code: string,
	meta: Record<string, unknown>,
): string {
	const dir = join(projectDir, "snippets");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, file), code);
	writeFileSync(
		join(dir, file.replace(/\.\w+$/, ".json")),
		JSON.stringify(meta),
	);
	return dir;
}

async function siteSnippet(
	request: Parameters<typeof restGet>[0],
	wp: Parameters<typeof restGet>[1],
	name: string,
) {
	const response = await restGet(request, wp, "loopress/v1/snippets");
	const snippets = (await response.json()) as Array<{
		active: boolean;
		code: string;
		location: string;
		name: string;
	}>;
	return snippets.filter((snippet) => snippet.name === name);
}

test("pushes a CSS snippet without a location, and the next pull changes no file", async ({
	projectDir,
	request,
	runCli,
	wp,
}) => {
	const name = `E2E css default ${Date.now()}`;
	const dir = writeSnippet(projectDir, "style.css", "body { color: red; }", {
		active: true,
		name,
	});

	const push = await runCli(["snippet", "push", "--overwrite"]);
	expect(push.exitCode, output(push)).toBe(0);
	expect(await siteSnippet(request, wp, name)).toMatchObject([
		{ active: true, location: "frontend" },
	]);

	const sidecar = readdirSync(dir).find((file) => file.endsWith(".json"));
	const pushed = readFileSync(join(dir, sidecar ?? ""), "utf8");
	expect((await runCli(["snippet", "pull", "--overwrite"])).exitCode).toBe(0);
	expect(readFileSync(join(dir, sidecar ?? ""), "utf8")).toBe(pushed);
});

test("fails a snippet the site refuses to activate, with the reason, and creates it once", async ({
	projectDir,
	request,
	runCli,
	wp,
}) => {
	const name = `E2E refused ${Date.now()}`;
	writeSnippet(projectDir, "refused.php", "<?php\n\nfunction strlen() {}\n", {
		active: true,
		name,
	});

	for (let attempt = 0; attempt < 2; attempt++) {
		const push = await runCli(["snippet", "push", "--overwrite"]);
		expect(push.exitCode).not.toBe(0);
		expect(unwrap(output(push))).toContain("refused to activate it");
		expect(unwrap(output(push))).toContain("Cannot redeclare function strlen");
	}

	expect(await siteSnippet(request, wp, name)).toMatchObject([
		{ active: false },
	]);
});

test("an edit to an active snippet that declares a function leaves it active", async ({
	projectDir,
	request,
	runCli,
	wp,
}) => {
	const stamp = Date.now();
	const name = `E2E function ${stamp}`;
	const code = (value: number) =>
		`<?php\n\nfunction e2e_fn_${stamp}() { return ${value}; }\n`;
	const dir = writeSnippet(projectDir, "fn.php", code(1), {
		active: true,
		name,
	});
	expect((await runCli(["snippet", "push", "--overwrite"])).exitCode).toBe(0);

	const file = readdirSync(dir).find((entry) => entry.endsWith(".php"));
	writeFileSync(join(dir, file ?? ""), code(2));
	const push = await runCli(["snippet", "push", "--overwrite"]);

	expect(push.exitCode, output(push)).toBe(0);
	const [snippet] = await siteSnippet(request, wp, name);
	expect(snippet).toMatchObject({ active: true });
	expect(snippet?.code).toContain("return 2");
});
