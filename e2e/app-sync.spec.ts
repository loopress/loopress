import {Buffer} from "node:buffer";
import {existsSync, mkdirSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {join} from "node:path";

import {expect, test} from "./helpers/environment.js";

function authHeader(wp: {appPassword: string; username: string}): string {
	return `Basic ${Buffer.from(`${wp.username}:${wp.appPassword}`).toString("base64")}`;
}

// A minimal built SPA: index.html referencing one content-hashed module script and one
// stylesheet, plus the two asset files. Enough to exercise the whole push -> commit ->
// shortcode -> pull round trip without a real bundler.
function scaffoldApp(projectDir: string, name: string, jsBody: string): void {
	const dist = join(projectDir, "apps", name, "dist", "assets");
	mkdirSync(dist, {recursive: true});
	writeFileSync(join(projectDir, "apps", name, "loopress.app.json"), "{}\n");
	writeFileSync(join(dist, "index-abc.js"), jsBody);
	writeFileSync(join(dist, "index-abc.css"), "body{margin:0}");
	writeFileSync(
		join(projectDir, "apps", name, "dist", "index.html"),
		'<!doctype html><html><head>' +
			'<link rel="stylesheet" href="/assets/index-abc.css">' +
			'<script type="module" src="/assets/index-abc.js"></script>' +
			"</head><body></body></html>\n",
	);
}

test("pushes a built app, serves it through the shortcode, then pulls it back", async ({
	page,
	projectDir,
	request,
	runCli,
	wp,
}) => {
	const name = `e2e-search-${Date.now()}`;
	scaffoldApp(projectDir, name, "export const v = 1");

	const pushResult = await runCli(["app", "push", name]);
	expect(pushResult.exitCode, pushResult.stderr).toBe(0);

	// The app is now listed by the CLI and by the plugin's REST endpoint.
	const listResult = await runCli(["app", "list"]);
	expect(listResult.exitCode).toBe(0);
	expect(listResult.stdout).toContain(name);

	const apiList = await request.get(`${wp.url}/wp-json/loopress/v1/apps`, {
		headers: {Authorization: authHeader(wp)},
	});
	expect(apiList.ok()).toBe(true);
	const apps = (await apiList.json()) as Array<{committed: boolean; name: string}>;
	expect(apps.find((app) => app.name === name)?.committed).toBe(true);

	// The built asset is served straight off wp-content.
	const asset = await request.get(`${wp.url}/wp-content/loopress/apps/${name}/assets/index-abc.js`);
	expect(asset.ok()).toBe(true);
	expect(await asset.text()).toContain("export const v = 1");

	// A published page with the shortcode renders the SPA mount point and enqueues the
	// content-hashed module entry straight off wp-content.
	const createPage = await request.post(`${wp.url}/wp-json/wp/v2/pages`, {
		data: {content: `[loopress_app name="${name}"]`, status: "publish", title: `app-e2e-${name}`},
		headers: {Authorization: authHeader(wp)},
	});
	expect(createPage.ok(), await createPage.text()).toBe(true);
	const {id: pageId, link} = (await createPage.json()) as {id: number; link: string};

	await page.goto(link);
	await expect(page.locator(`#loopress-app-${name}`)).toBeAttached();
	await expect(
		page.locator(`script[src*="/wp-content/loopress/apps/${name}/assets/index-abc.js"]`),
	).toBeAttached();

	await request.delete(`${wp.url}/wp-json/wp/v2/pages/${pageId}?force=true`, {
		headers: {Authorization: authHeader(wp)},
	});

	// Pull into a clean directory and check the round trip.
	rmSync(join(projectDir, "apps", name), {force: true, recursive: true});
	const pullResult = await runCli(["app", "pull"]);
	expect(pullResult.exitCode, pullResult.stderr).toBe(0);
	expect(readFileSync(join(projectDir, "apps", name, "dist", "assets", "index-abc.js"), "utf8")).toContain(
		"export const v = 1",
	);

	// Remove it from the site.
	const removeResult = await runCli(["app", "remove", name, "--yes"]);
	expect(removeResult.exitCode, removeResult.stderr).toBe(0);

	const listAfter = await runCli(["app", "list"]);
	expect(listAfter.stdout).not.toContain(name);
});

test("re-pushing only uploads the files whose content changed", async ({projectDir, runCli}) => {
	const name = `e2e-incr-${Date.now()}`;
	scaffoldApp(projectDir, name, "export const v = 1");

	expect((await runCli(["app", "push", name])).exitCode).toBe(0);

	// Change only the JS entry; the CSS and index.html are byte-identical.
	writeFileSync(join(projectDir, "apps", name, "dist", "assets", "index-abc.js"), "export const v = 2");

	const second = await runCli(["app", "push", name, "--json"]);
	expect(second.exitCode, second.stderr).toBe(0);
	const payload = JSON.parse(second.stdout) as {pushed: Array<{name: string; uploaded: number}>};
	expect(payload.pushed.find((app) => app.name === name)?.uploaded).toBe(1);

	await runCli(["app", "remove", name, "--yes"]);
});

test("rollback puts back the build of the previous push: a file it changed, one it removed, without the one it added", async ({
	projectDir,
	request,
	runCli,
	wp,
}) => {
	const name = `e2e-rollback-${Date.now()}`;
	const dist = join(projectDir, "apps", name, "dist", "assets");
	scaffoldApp(projectDir, name, "export const v = 1");
	writeFileSync(join(dist, "chunk-old.js"), "export const old = 1");
	expect((await runCli(["app", "push", name])).exitCode).toBe(0);

	const manifestOf = async () => {
		const response = await request.get(`${wp.url}/wp-json/loopress/v1/apps/${name}/manifest`, {
			headers: {Authorization: authHeader(wp)},
		});
		return (await response.json()) as {buildId: string; files: Array<{path: string}>};
	};

	const before = await manifestOf();

	writeFileSync(join(dist, "index-abc.js"), "export const v = 2");
	rmSync(join(dist, "chunk-old.js"));
	writeFileSync(join(dist, "chunk-new.js"), "export const added = 1");
	expect((await runCli(["app", "push", name])).exitCode).toBe(0);
	expect((await manifestOf()).buildId).not.toBe(before.buildId);

	const rollback = await runCli(["app", "rollback", "--yes"]);
	expect(rollback.exitCode, rollback.stderr).toBe(0);

	const after = await manifestOf();
	expect(after.buildId).toBe(before.buildId);
	expect(after.files.map((file) => file.path).toSorted((a, b) => a.localeCompare(b))).toEqual(before.files.map((file) => file.path).toSorted((a, b) => a.localeCompare(b)));
	const asset = await request.get(`${wp.url}/wp-content/loopress/apps/${name}/assets/index-abc.js`);
	expect(await asset.text()).toContain("export const v = 1");

	await runCli(["app", "remove", name, "--yes"]);
});

test("rollback restores a build pushed from another machine byte for byte, and removes an app the push created", async ({
	projectDir,
	request,
	runCli,
	wp,
}) => {
	const name = `e2e-rollback-site-${Date.now()}`;
	const created = `${name}-new`;
	const dist = join(projectDir, "apps", name, "dist", "assets");
	scaffoldApp(projectDir, name, "export const v = 1");
	writeFileSync(join(dist, "chunk-old.js"), "export const old = 1");
	expect((await runCli(["app", "push", name])).exitCode).toBe(0);

	const assetOf = async (app: string, path: string) => {
		const response = await request.get(`${wp.url}/wp-content/loopress/apps/${app}/assets/${path}`);
		expect(response.ok(), path).toBe(true);
		return response.text();
	};
	const v1 = {chunk: await assetOf(name, "chunk-old.js"), main: await assetOf(name, "index-abc.js")};
	expect(v1).toEqual({chunk: "export const old = 1", main: "export const v = 1"});

	// v2 pushed from another checkout: none of the snapshots of the v1 push are there.
	rmSync(join(projectDir, ".loopress", "snapshots"), {force: true, recursive: true});
	writeFileSync(join(dist, "index-abc.js"), "export const v = 2");
	rmSync(join(dist, "chunk-old.js"));
	scaffoldApp(projectDir, created, "export const created = 1");
	const push = await runCli(["app", "push"]);
	expect(push.exitCode, push.stderr).toBe(0);

	const dryRun = await runCli(["app", "rollback", "--dry-run"]);
	expect(dryRun.exitCode, dryRun.stderr).toBe(0);
	expect(dryRun.stdout).toContain(`Would remove what that push created: ${created}`);

	const rollback = await runCli(["app", "rollback", "--yes"]);
	expect(rollback.exitCode, rollback.stderr).toBe(0);

	expect(await assetOf(name, "index-abc.js")).toBe(v1.main);
	expect(await assetOf(name, "chunk-old.js")).toBe(v1.chunk);
	const apps = await request.get(`${wp.url}/wp-json/loopress/v1/apps`, {headers: {Authorization: authHeader(wp)}});
	expect(((await apps.json()) as Array<{name: string}>).map((app) => app.name)).not.toContain(created);

	await runCli(["app", "remove", name, "--yes"]);
});

test("lps diff reports an app whose file on the site is not the one of its build", async ({projectDir, request, runCli, wp}) => {
	const name = `e2e-edited-${Date.now()}`;
	scaffoldApp(projectDir, name, "export const v = 1");
	const pushed = await runCli(["app", "push", name]);
	expect(pushed.exitCode, pushed.stderr).toBe(0);

	// The bytes change, the committed build does not: a file edited on the server, a push cut halfway.
	const edit = await request.put(`${wp.url}/wp-json/loopress/v1/apps/${name}/assets`, {
		data: {content: Buffer.from("edited()").toString("base64"), encoding: "base64", path: "assets/index-abc.js"},
		headers: {Authorization: authHeader(wp)},
	});
	expect(edit.ok(), await edit.text()).toBe(true);

	const drift = await runCli(["diff", "--only", "app"]);
	expect(drift.exitCode, drift.stdout).toBe(1);
	expect(drift.stdout).toContain("intact: false");

	// A push puts the build back.
	const repaired = await runCli(["app", "push", name]);
	expect(repaired.exitCode, repaired.stderr).toBe(0);
	const inSync = await runCli(["diff", "--only", "app"]);
	expect(inSync.exitCode, inSync.stdout).toBe(0);

	await runCli(["app", "remove", name, "--yes"]);
});

test("lps push ships the apps, lps diff sees them, --skip app leaves them out", async ({projectDir, request, runCli, wp}) => {
	const name = `e2e-aggregate-${Date.now()}`;
	scaffoldApp(projectDir, name, "export const v = 1");
	const committed = async (): Promise<boolean | undefined> => {
		const apps = await request.get(`${wp.url}/wp-json/loopress/v1/apps`, {headers: {Authorization: authHeader(wp)}});
		return ((await apps.json()) as Array<{committed: boolean; name: string}>).find((app) => app.name === name)?.committed;
	};

	// Left out, the app stays off the site.
	const skipped = await runCli(["push", "--only", "app", "--skip", "app"]);
	expect(skipped.exitCode, skipped.stderr).toBe(0);
	expect(await committed()).toBeUndefined();

	const drift = await runCli(["diff", "--only", "app"]);
	expect(drift.exitCode).toBe(1);

	const push = await runCli(["push", "--only", "app"]);
	expect(push.exitCode, push.stderr).toBe(0);
	expect(push.stdout).toContain("✓ apps pushed");
	expect(await committed()).toBe(true);

	const inSync = await runCli(["diff", "--only", "app"]);
	expect(inSync.exitCode, inSync.stdout).toBe(0);

	await runCli(["app", "remove", name, "--yes"]);
});

test("an explicit entry survives a pull on another machine", async ({projectDir, runCli}) => {
	const name = `e2e-entry-${Date.now()}`;
	scaffoldApp(projectDir, name, "export const v = 1");
	const folder = join(projectDir, "apps", name);
	// Not what index.html declares: it also has a stylesheet.
	const entry = {scripts: ["assets/index-abc.js"], styles: []};
	writeFileSync(join(folder, "loopress.app.json"), JSON.stringify({entry}));
	const pushed = await runCli(["app", "push"]);
	expect(pushed.exitCode, pushed.stderr).toBe(0);

	rmSync(folder, {recursive: true});
	const pulled = await runCli(["app", "pull", "--overwrite"]);
	expect(pulled.exitCode, pulled.stderr).toBe(0);
	expect(JSON.parse(readFileSync(join(folder, "loopress.app.json"), "utf8"))).toMatchObject({entry});

	const inSync = await runCli(["diff", "--only", "app"]);
	expect(inSync.exitCode, inSync.stdout).toBe(0);

	await runCli(["app", "remove", name, "--yes"]);
});

test("an app whose folder is not its name is pulled into that folder, and its next push stays", async ({projectDir, runCli}) => {
	const name = `e2e-renamed-${Date.now()}`;
	const folder = join(projectDir, "apps", "folder");
	scaffoldApp(projectDir, "folder", "export const v = 1");
	writeFileSync(join(folder, "loopress.app.json"), JSON.stringify({name}));
	const pushed = await runCli(["app", "push"]);
	expect(pushed.exitCode, pushed.stderr).toBe(0);

	const pulled = await runCli(["app", "pull", "--overwrite"]);
	expect(pulled.exitCode, pulled.stderr).toBe(0);
	expect(pulled.stdout).not.toContain("not on the site yet");
	expect(existsSync(join(projectDir, "apps", name))).toBe(false);

	writeFileSync(join(folder, "dist", "assets", "index-abc.js"), "export const v = 2");
	const repushed = await runCli(["app", "push"]);
	expect(repushed.exitCode, repushed.stderr).toBe(0);
	const inSync = await runCli(["diff", "--only", "app"]);
	expect(inSync.exitCode, inSync.stdout).toBe(0);

	await runCli(["app", "remove", name, "--yes"]);
});

test("a pull leaves only the files of the site's build, so nothing is left to push", async ({projectDir, runCli}) => {
	const name = `e2e-stale-${Date.now()}`;
	scaffoldApp(projectDir, name, "export const v = 1");
	const stale = join(projectDir, "apps", name, "dist", "assets", "stale-def.js");
	const pushed = await runCli(["app", "push", name]);
	expect(pushed.exitCode, pushed.stderr).toBe(0);

	// What an earlier build leaves behind: its content-hashed files have other names.
	writeFileSync(stale, "export const v = 0");
	const pulled = await runCli(["app", "pull", "--overwrite"]);
	expect(pulled.exitCode, pulled.stderr).toBe(0);
	expect(existsSync(stale)).toBe(false);

	const preview = await runCli(["app", "push", name, "--dry-run"]);
	expect(preview.stdout + preview.stderr).toContain("up to date");

	await runCli(["app", "remove", name, "--yes"]);
});
