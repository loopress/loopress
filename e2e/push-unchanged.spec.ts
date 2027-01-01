import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, output, test } from "./helpers/environment.js";
import { restDelete, restGet } from "./helpers/rest.js";

// A push right after a push changes nothing on the site: every item the site already holds as it
// is in the files is left alone, and no rollback snapshot is stored, so `rollback` still goes back
// to the state before the last real change.

type WpPage = { id: number; modified_gmt: string; slug: string };

let name: string;
let slug: string;

test.beforeEach(() => {
	const stamp = Date.now();
	name = `e2e_unchanged_${stamp}`;
	slug = `e2e-unchanged-${stamp}`;
});

test.afterEach(async ({ request, requestUtils, wp }) => {
	await restDelete(request, wp, `loopress/v1/options/${name}`);
	const pages = await requestUtils.rest<WpPage[]>({
		path: "/wp/v2/pages",
		params: { slug, status: "any" },
	});
	for (const page of pages) {
		await requestUtils.rest({ method: "DELETE", path: `/wp/v2/pages/${page.id}`, params: { force: true } });
	}
});

function writeOption(projectDir: string, value: unknown): void {
	mkdirSync(join(projectDir, "options"), { recursive: true });
	writeFileSync(
		join(projectDir, "options", `${name}.json`),
		`${JSON.stringify({ autoload: "off", name, value }, null, 2)}\n`,
	);
}

function writePage(projectDir: string, html: string): void {
	mkdirSync(join(projectDir, "pages"), { recursive: true });
	writeFileSync(join(projectDir, "pages", `${slug}.html`), html);
}

function snapshotCount(projectDir: string, resource: string): number {
	const dir = join(projectDir, ".loopress", "snapshots", resource);
	if (!existsSync(dir)) return 0;
	return readdirSync(dir, { recursive: true }).filter((file) => String(file).endsWith(".json")).length;
}

test("a second option push writes nothing and keeps rollback's target", async ({ projectDir, request, runCli, wp }) => {
	writeOption(projectDir, "A");
	const first = await runCli(["option", "push", "--overwrite"]);
	expect(first.exitCode, output(first)).toBe(0);

	writeOption(projectDir, "B");
	const second = await runCli(["option", "push"]);
	expect(second.exitCode, output(second)).toBe(0);
	const snapshots = snapshotCount(projectDir, "option");

	const third = await runCli(["option", "push"]);
	expect(third.exitCode, output(third)).toBe(0);
	expect(third.stdout).toContain("options: 1 unchanged");
	expect(third.stdout).toContain("All options already up to date.");
	expect(output(third)).not.toContain(`Pushed: ${name}`);
	expect(snapshotCount(projectDir, "option")).toBe(snapshots);

	// The last real push (A to B) is still the one rollback undoes.
	const rollback = await runCli(["option", "rollback", "--yes"]);
	expect(rollback.exitCode, output(rollback)).toBe(0);
	const remote = await restGet(request, wp, `loopress/v1/options/${name}`);
	expect(await remote.json()).toMatchObject({ name, value: "A" });
});

test("a second page push leaves the page untouched, and lps push says everything is in sync", async ({
	projectDir,
	requestUtils,
	runCli,
}) => {
	writePage(projectDir, "<!-- status: publish -->\n<p>unchanged</p>\n");
	writeOption(projectDir, "same");
	expect((await runCli(["page", "push", "--overwrite"])).exitCode).toBe(0);
	expect((await runCli(["option", "push", "--overwrite"])).exitCode).toBe(0);

	const read = async (): Promise<WpPage> => {
		const [page] = await requestUtils.rest<WpPage[]>({
			path: "/wp/v2/pages",
			params: { slug },
		});
		// A managed page cannot be read with `context=edit`: its editing is blocked.
		expect(page).toBeDefined();
		return page;
	};
	const before = await read();

	const again = await runCli(["page", "push"]);
	expect(again.exitCode, output(again)).toBe(0);
	expect(again.stdout).toContain("pages: 1 unchanged");
	expect(await read()).toEqual(before);

	const push = await runCli(["push", "--only", "page,option"]);
	expect(push.exitCode, output(push)).toBe(0);
	expect(push.stdout).toContain("Nothing to push, everything is in sync.");
	expect(await read()).toEqual(before);
});

// `home` is sent on every push, for the front-page setting: the page itself must stay as it is, or
// each push moves its modified date (a sitemap's lastmod).
test("a second push of the home page restores the front-page setting without rewriting the page", async ({
	projectDir,
	requestUtils,
	runCli,
}) => {
	slug = "home";
	// `default` is stored by WordPress but read back as no template.
	writePage(projectDir, "<!--\ntemplate: default\nstatus: publish\n-->\n<p>home</p>\n");
	const first = await runCli(["page", "push", "--overwrite"]);
	expect(first.exitCode, output(first)).toBe(0);

	const read = async (): Promise<WpPage> => {
		const [page] = await requestUtils.rest<WpPage[]>({ path: "/wp/v2/pages", params: { slug } });
		expect(page).toBeDefined();
		return page;
	};
	const before = await read();
	await requestUtils.updateSiteSettings({ show_on_front: "posts", page_on_front: 0 });
	// modified_gmt counts in seconds.
	await new Promise((resolve) => {
		setTimeout(resolve, 1100);
	});

	const again = await runCli(["page", "push"]);
	expect(again.exitCode, output(again)).toBe(0);
	expect(await requestUtils.getSiteSettings()).toMatchObject({ show_on_front: "page", page_on_front: before.id });
	expect((await read()).modified_gmt).toBe(before.modified_gmt);
});

function hookSource(className: string, value: string): string {
	return `<?php\n\ndeclare(strict_types=1);\n\nfinal class ${className}\n{\n    public const VALUE = '${value}';\n}\n`;
}

test("a hook push sends only the changed file, and a no-op push keeps rollback's target", async ({
	projectDir,
	request,
	runCli,
	wp,
}) => {
	const stamp = Date.now();
	const hooksDir = join(projectDir, "hooks");
	mkdirSync(hooksDir, { recursive: true });
	const changing = `e2e-unchanged-a-${stamp}`;
	const steady = `e2e-unchanged-b-${stamp}`;
	writeFileSync(join(hooksDir, `${changing}.php`), hookSource(`E2eUnchangedA${stamp}`, "A"));
	writeFileSync(join(hooksDir, `${steady}.php`), hookSource(`E2eUnchangedB${stamp}`, "same"));
	const readHooks = async (): Promise<Array<{ content: string; filename: string }>> =>
		(await restGet(request, wp, "loopress/v1/hook-files")).json();

	try {
		expect((await runCli(["hook", "push", "--overwrite"])).exitCode).toBe(0);

		writeFileSync(join(hooksDir, `${changing}.php`), hookSource(`E2eUnchangedA${stamp}`, "B"));
		const second = await runCli(["hook", "push", "--json"]);
		expect(second.exitCode, output(second)).toBe(0);
		expect(JSON.parse(second.stdout)).toMatchObject({ pushed: [changing] });
		const snapshots = snapshotCount(projectDir, "hook");

		const third = await runCli(["hook", "push"]);
		expect(third.exitCode, output(third)).toBe(0);
		expect(third.stdout).toContain("hooks: 2 unchanged");
		expect(third.stdout).toContain("All hooks already up to date.");
		expect(snapshotCount(projectDir, "hook")).toBe(snapshots);

		const rollback = await runCli(["hook", "rollback", "--yes"]);
		expect(rollback.exitCode, output(rollback)).toBe(0);
		const hooks = await readHooks();
		expect(hooks.find((hook) => hook.filename === changing)?.content).toContain("'A'");
	} finally {
		for (const filename of [changing, steady]) {
			const response = await restDelete(request, wp, `loopress/v1/hook-files?filename=${encodeURIComponent(filename)}`);
			// Soft: one failed deletion must not leave the other hook on the shared site.
			expect.soft([200, 404]).toContain(response.status());
		}
	}
});

test("a second app push neither uploads nor commits", async ({ projectDir, request, runCli, wp }) => {
	const app = `e2e-unchanged-${Date.now()}`;
	const dist = join(projectDir, "apps", app, "dist", "assets");
	mkdirSync(dist, { recursive: true });
	writeFileSync(join(projectDir, "apps", app, "loopress.app.json"), "{}\n");
	writeFileSync(join(dist, "index-abc.js"), "export const v = 1");
	writeFileSync(
		join(projectDir, "apps", app, "dist", "index.html"),
		'<!doctype html><html><head><script type="module" src="/assets/index-abc.js"></script></head><body></body></html>\n',
	);

	try {
		const first = await runCli(["app", "push", app, "--no-build"]);
		expect(first.exitCode, output(first)).toBe(0);
		const snapshots = snapshotCount(projectDir, "app");
		const before = await (await restGet(request, wp, "loopress/v1/apps")).json();

		const second = await runCli(["app", "push", app, "--no-build"]);
		expect(second.exitCode, output(second)).toBe(0);
		expect(second.stdout).toContain("All apps already up to date.");
		expect(snapshotCount(projectDir, "app")).toBe(snapshots);
		// deployedAt is only rewritten by a commit.
		expect(await (await restGet(request, wp, "loopress/v1/apps")).json()).toEqual(before);
	} finally {
		await restDelete(request, wp, `loopress/v1/apps/${app}`);
	}
});

test("a dry run after a push says nothing is to push, and names only the step that would write", async ({ projectDir, runCli }) => {
	writeOption(projectDir, "A");
	writePage(projectDir, "<!-- status: draft -->\n<p>same</p>\n");
	const only = ["push", "--only", "option,page", "--overwrite"];
	const first = await runCli([...only, "--yes"]);
	expect(first.exitCode, output(first)).toBe(0);

	const clean = await runCli([...only, "--dry-run"]);
	expect(clean.exitCode, output(clean)).toBe(0);
	expect(clean.stdout).toContain("✓ options: nothing to push");
	expect(clean.stdout).toContain("Nothing to push, every selected resource is in sync, the others are skipped.");
	expect(clean.stdout).not.toContain("would push");

	writeOption(projectDir, "B");
	const changed = await runCli([...only, "--dry-run"]);
	expect(changed.exitCode, output(changed)).toBe(0);
	expect(changed.stdout).toContain("✓ options would push");
	expect(changed.stdout).toContain("✓ pages: nothing to push");
	expect(changed.stdout).toContain("Would push: options. The other selected resources are in sync, the rest are skipped.");
});

// A push always writes `home`, which restores the front-page setting: the file comparison does not
// see that setting, so the dry run has to.
test("a dry run says the pages would push when home is no longer the front page", async ({ projectDir, requestUtils, runCli }) => {
	mkdirSync(join(projectDir, "pages"), { recursive: true });
	writeFileSync(join(projectDir, "pages", "home.html"), "<!-- status: publish -->\n<p>home</p>\n");
	const settings = await requestUtils.rest<{ page_on_front: number; show_on_front: string }>({ path: "/wp/v2/settings" });
	const dryRun = ["push", "--only", "page", "--overwrite", "--dry-run"];
	try {
		const first = await runCli(["page", "push", "--overwrite"]);
		expect(first.exitCode, output(first)).toBe(0);

		const clean = await runCli(dryRun);
		expect(clean.exitCode, output(clean)).toBe(0);
		expect(clean.stdout).toContain("✓ pages: nothing to push");

		await requestUtils.rest({ method: "POST", path: "/wp/v2/settings", data: { show_on_front: "posts" } });
		const drifted = await runCli(dryRun);
		expect(drifted.exitCode, output(drifted)).toBe(0);
		expect(drifted.stdout).toContain("Would make home the site front page");
		expect(drifted.stdout).toContain("✓ pages would push");
	} finally {
		await requestUtils.rest({
			method: "POST",
			path: "/wp/v2/settings",
			data: { page_on_front: settings.page_on_front, show_on_front: settings.show_on_front },
		});
		const pages = await requestUtils.rest<WpPage[]>({ path: "/wp/v2/pages", params: { slug: "home", status: "any" } });
		for (const page of pages) {
			await requestUtils.rest({ method: "DELETE", path: `/wp/v2/pages/${page.id}`, params: { force: true } });
		}
	}
});
