import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, output, test } from "./helpers/environment.js";
import { setPluginActive } from "./helpers/wp-admin.js";

// What a snippet push is for: the snippet runs on the site. WPCode runs snippets from a cache
// only its own editor rebuilt, so a pushed snippet did not run and a removed one kept running.
// One site, one provider at a time.
const providers = [
	{ plugin: "insert-headers-and-footers", other: "code-snippets" },
	{ plugin: "code-snippets", other: "insert-headers-and-footers" },
] as const;

test.describe.configure({ mode: "serial" });

// The first push renames the pair to `<id>-<slug>` and writes the id in the sidecar: later writes
// keep that pair, so the next pushes update the same snippet.
function basename(snippetsDir: string): string {
	return readdirSync(snippetsDir).find((file) => file.endsWith(".json"))?.slice(0, -5) ?? "runs";
}

function sidecarPath(snippetsDir: string): string {
	return join(snippetsDir, `${basename(snippetsDir)}.json`);
}

function writeRunsSnippet(
	snippetsDir: string,
	{ active, marker, name }: { active: boolean; marker: string; name: string },
): void {
	const base = basename(snippetsDir);
	const previous =
		base === "runs"
			? {}
			: (JSON.parse(readFileSync(sidecarPath(snippetsDir), "utf8")) as Record<string, unknown>);
	writeFileSync(
		join(snippetsDir, `${base}.php`),
		`<?php\n\nadd_action('wp_footer', function () { echo '<!-- ${marker} -->'; });\n`,
	);
	writeFileSync(
		join(snippetsDir, `${base}.json`),
		JSON.stringify({ ...previous, active, location: "everywhere", name, type: "php" }),
	);
}

for (const { plugin, other } of providers) {
	test(`a pushed snippet runs on the front end and stops once removed, with ${plugin}`, async ({
		projectDir,
		request,
		requestUtils,
		runCli,
		wp,
	}) => {
		await setPluginActive(requestUtils, other, false);
		await setPluginActive(requestUtils, plugin, true);

		const snippetsDir = join(projectDir, "snippets");
		rmSync(snippetsDir, { force: true, recursive: true });
		mkdirSync(snippetsDir, { recursive: true });
		// Records a clean starting point, like snippet-sync.spec.ts.
		await runCli(["snippet", "push", "--overwrite", "--no-prune"]);

		const marker = `e2e-snippet-runs-${plugin}-${Date.now()}`;
		const name = `E2E runs ${plugin} ${Date.now()}`;
		const writeSnippet = (active: boolean) => {
			writeRunsSnippet(snippetsDir, { active, marker, name });
		};
		// A failing page can lack the marker too: only a rendered page counts.
		const frontEnd = async () => {
			const response = await request.get(`${wp.url}/?nocache=${Date.now()}`);
			expect(response.status()).toBe(200);
			return response.text();
		};

		writeSnippet(true);
		const pushed = await runCli(["snippet", "push"]);
		expect(pushed.exitCode, output(pushed)).toBe(0);
		expect(await frontEnd()).toContain(marker);

		writeSnippet(false);
		const deactivated = await runCli(["snippet", "push"]);
		expect(deactivated.exitCode, output(deactivated)).toBe(0);
		expect(await frontEnd()).not.toContain(marker);

		writeSnippet(true);
		const reactivated = await runCli(["snippet", "push"]);
		expect(reactivated.exitCode, output(reactivated)).toBe(0);
		expect(await frontEnd()).toContain(marker);

		const { id } = JSON.parse(readFileSync(sidecarPath(snippetsDir), "utf8")) as { id?: number };
		expect(id).toBeDefined();
		const removed = await runCli(["snippet", "rm", String(id), "--yes"]);
		expect(removed.exitCode, output(removed)).toBe(0);
		expect(await frontEnd()).not.toContain(marker);
	});
}
