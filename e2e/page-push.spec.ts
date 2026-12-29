import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, output, test, unwrap } from "./helpers/environment.js";
import { restGet } from "./helpers/rest.js";

type WpPage = { id: number; slug: string };

// Unique slug per run: pushed pages can't be edited in wp-admin and stay on the shared
// instance until the afterEach below deletes them.
let slug: string;

// The tests share one site: what an earlier test changed there leaves the resource drifted since
// its last push, which a fresh checkout's push refuses to overwrite. An empty push records a clean
// starting point.
test.beforeEach(async ({ runCli }) => {
	await runCli(["page", "push", "--overwrite"]);
});

test.beforeEach(() => {
	slug = `e2e-page-${Date.now()}`;
});

// wp/v2 DELETE only checks delete_post, which PageFilters leaves open on purpose.
test.afterEach(async ({ requestUtils }) => {
	const pages = await requestUtils.rest<WpPage[]>({
		path: "/wp/v2/pages",
		params: { slug, status: "any" },
	});
	for (const page of pages) {
		await requestUtils.rest({ method: "DELETE", path: `/wp/v2/pages/${page.id}`, params: { force: true } });
	}
});

function writePage(projectDir: string, name: string, content: string): void {
	const pagesDir = join(projectDir, "pages");
	mkdirSync(pagesDir, { recursive: true });
	writeFileSync(join(pagesDir, `${name}.html`), content);
}

test("renders the pushed HTML inside the theme, without wpautop, and locks the page in wp-admin", async ({
	page,
	projectDir,
	requestUtils,
	runCli,
	wp,
}) => {
	// The blank line and bare line break are exactly what wpautop would turn into <p>/<br>.
	writePage(
		projectDir,
		slug,
		`<!--\ntitle: E2E ${slug}\nstatus: publish\n-->\n<section id="e2e-static">\nfirst line\nsecond line\n\n<span>after blank</span>\n</section>\n`,
	);

	const pushResult = await runCli(["page", "push"]);
	expect(pushResult.exitCode, pushResult.stderr).toBe(0);

	const [created] = await requestUtils.rest<WpPage[]>({ path: "/wp/v2/pages", params: { slug, status: "any" } });
	expect(created).toBeDefined();

	// Rendered inside the theme (its <body> classes are there), from the meta, untouched.
	await page.goto(`${wp.url}/${slug}/`);
	await expect(page.locator("body.page")).toBeVisible();
	const section = page.locator("#e2e-static");
	await expect(section).toContainText("after blank");
	expect(await section.locator("p, br").count()).toBe(0);

	// wp-admin > Pages: badge, no Edit link, Trash still offered. `s=` searches titles, hence
	// the slug in the title above.
	await page.goto(`${wp.url}/wp-admin/edit.php?post_type=page&s=${slug}`);
	const row = page.locator(`#post-${created.id}`);
	await expect(row).toContainText("Managed by Loopress");
	await expect(row.locator(".row-actions .edit")).toHaveCount(0);
	await expect(row.locator(".row-actions .trash")).toHaveCount(1);

	// Listed read-only in the Loopress page's Code tab, linking to the page.
	await page.goto(`${wp.url}/wp-admin/admin.php?page=loopress#code`);
	const pagesCard = page.locator(".components-card", { has: page.getByRole("heading", { name: "Pages", exact: true }) });
	await expect(pagesCard.getByRole("row", { name: new RegExp(slug) })).toContainText("Published");

	// The editor itself is refused.
	await page.goto(`${wp.url}/wp-admin/post.php?post=${created.id}&action=edit`);
	await expect(page.locator("body")).toContainText("not allowed to edit");

	// Declarative status: back to draft unpublishes on the next push.
	writePage(projectDir, slug, `<!-- status: draft -->\n<p>draft now</p>\n`);
	const draftPush = await runCli(["page", "push", slug]);
	expect(draftPush.exitCode, draftPush.stderr).toBe(0);
	const listResult = await runCli(["page", "list"]);
	expect(listResult.stdout).toMatch(new RegExp(`${slug}\\s+draft`));

	const diffResult = await runCli(["diff", "--only", "page"]);
	expect(diffResult.exitCode, diffResult.stdout).toBe(0);
});

test("without --overwrite and no terminal, refuses to take over a page Loopress didn't create, without touching it", async ({
	projectDir,
	requestUtils,
	runCli,
}) => {
	await requestUtils.rest({
		method: "POST",
		path: "/wp/v2/pages",
		data: { slug, status: "publish", title: "Hand made", content: "<p>keep me</p>" },
	});
	writePage(projectDir, slug, "<p>replacement</p>");

	const pushResult = await runCli(["page", "push"]);
	expect(pushResult.exitCode).not.toBe(0);
	expect(unwrap(pushResult.stderr)).toContain("not created by Loopress");
	expect(unwrap(pushResult.stderr)).toContain("Pass --overwrite");

	const [untouched] = await requestUtils.rest<Array<{ content: { raw: string } }>>({
		path: "/wp/v2/pages",
		params: { slug, context: "edit" },
	});
	expect(untouched.content.raw).toBe("<p>keep me</p>");
});

test("--overwrite takes over a page Loopress didn't create, keeping its ID", async ({ projectDir, requestUtils, runCli }) => {
	const handMade = await requestUtils.rest<WpPage>({
		method: "POST",
		path: "/wp/v2/pages",
		data: { slug, status: "publish", title: "Hand made", content: "<p>keep me</p>" },
	});
	writePage(projectDir, slug, "<!-- status: publish -->\n<p>replacement</p>");

	const pushResult = await runCli(["page", "push", "--overwrite"]);
	expect(pushResult.exitCode, pushResult.stderr).toBe(0);

	const listResult = await runCli(["page", "list"]);
	expect(listResult.stdout).toContain(slug);
	const [takenOver] = await requestUtils.rest<Array<WpPage & { content: { rendered: string } }>>({
		path: "/wp/v2/pages",
		params: { slug },
	});
	expect(takenOver.id).toBe(handMade.id);
	expect(takenOver.content.rendered).toContain("replacement");
});

// Rule 6: the file has no status, so the takeover puts a live page offline.
test("a takeover is named before it happens, and rollback gives the page back as it was", async ({ page, projectDir, requestUtils, runCli, wp }) => {
	const handMade = await requestUtils.rest<WpPage>({
		method: "POST",
		path: "/wp/v2/pages",
		data: { slug, status: "publish", title: "Hand made", content: '<p id="e2e-hand-made">keep me</p>' },
	});
	writePage(projectDir, slug, "<!-- title: Hand made -->\n<p>replacement</p>");
	const named = `take over ${slug} (published, will become draft)`;

	// oclif wraps its warnings.
	const unwrapped = (text: string) => unwrap(text).replaceAll(/\s+/g, " ");
	const dryRun = await runCli(["page", "push", "--overwrite", "--dry-run"]);
	expect(dryRun.exitCode, dryRun.stderr).toBe(0);
	expect(unwrapped(dryRun.stderr)).toContain(named);

	const push = await runCli(["page", "push", "--overwrite"]);
	expect(push.exitCode, push.stderr).toBe(0);
	expect(unwrapped(push.stderr)).toContain(named);

	const rollback = await runCli(["page", "rollback", "--yes"]);
	expect(rollback.exitCode, rollback.stderr).toBe(0);

	const response = await page.goto(`${wp.url}/${slug}/`);
	expect(response?.status()).toBe(200);
	await expect(page.locator("#e2e-hand-made")).toHaveText("keep me");
	const list = await runCli(["page", "list"]);
	expect(list.exitCode, list.stderr).toBe(0);
	expect(list.stdout).not.toContain(slug);
	// A page Loopress manages refuses this: it can be edited in wp-admin again.
	const edited = await requestUtils.rest<WpPage & { title: { raw: string } }>({
		method: "POST",
		path: `/wp/v2/pages/${handMade.id}`,
		data: { title: "Edited since" },
	});
	expect(edited.title.raw).toBe("Edited since");
});

test("refuses a non-.html file in pages/ before any network call", async ({ projectDir, runCli }) => {
	writePage(projectDir, slug, "<p>ok</p>");
	writeFileSync(join(projectDir, "pages", "evil.php"), "<?php");

	const pushResult = await runCli(["page", "push"]);
	expect(pushResult.exitCode).not.toBe(0);
	expect(unwrap(pushResult.stderr)).toContain("only .html files are allowed");

	const listResult = await runCli(["page", "list"]);
	expect(listResult.stdout).not.toContain(slug);
});

test("refuses a template the active theme does not offer without creating the page", async ({ projectDir, requestUtils, runCli }) => {
	writePage(projectDir, slug, "<!--\ntemplate: e2e-no-such-template\nstatus: publish\n-->\n<p>ok</p>");

	const pushResult = await runCli(["page", "push"]);
	expect(pushResult.exitCode).not.toBe(0);
	expect(unwrap(pushResult.stderr)).toContain('Page template "e2e-no-such-template" is not offered by the active theme');

	const live = await requestUtils.rest<WpPage[]>({ path: "/wp/v2/pages", params: { slug, status: "any" } });
	expect(live).toEqual([]);
});

test("refuses a page that is in the trash and asks to restore it, without creating a second one", async ({
	projectDir,
	requestUtils,
	runCli,
}) => {
	writePage(projectDir, slug, "<p>v1</p>");
	expect((await runCli(["page", "push"])).exitCode).toBe(0);
	const [created] = await requestUtils.rest<WpPage[]>({ path: "/wp/v2/pages", params: { slug, status: "any" } });
	await requestUtils.rest({ method: "DELETE", path: `/wp/v2/pages/${created.id}` });

	writePage(projectDir, slug, "<p>v2</p>");
	const refused = await runCli(["page", "push"]);
	expect(refused.exitCode).not.toBe(0);
	expect(output(refused)).toContain(`${slug} (deleted on the site)`);

	const pushResult = await runCli(["page", "push", "--overwrite"]);
	expect(pushResult.exitCode).not.toBe(0);
	expect(unwrap(pushResult.stderr)).toContain("is in the trash");

	const live = await requestUtils.rest<WpPage[]>({ path: "/wp/v2/pages", params: { slug, status: "any" } });
	expect(live).toEqual([]);

	// Trashed pages are out of the afterEach's slug lookup (WordPress renamed them), clean up here.
	await requestUtils.rest({ method: "DELETE", path: `/wp/v2/pages/${created.id}`, params: { force: true } });
});

// The plugin writes through wp_insert_post()/update_post_meta(), which both unslash their
// input: without wp_slash() every backslash in inline JS or a regex would silently vanish.
test("keeps backslashes in the pushed HTML and reports drift in page diff", async ({ page, projectDir, runCli, wp }) => {
	const html = `<script>window.e2eBackslash = "a\\\\b";</script>\n<p id="e2e-bs">done</p>\n`;
	writePage(projectDir, slug, `<!-- status: publish -->\n${html}`);
	expect((await runCli(["page", "push"])).exitCode).toBe(0);

	await page.goto(`${wp.url}/${slug}/`);
	await expect(page.locator("#e2e-bs")).toBeVisible();
	expect(await page.evaluate(() => (window as unknown as { e2eBackslash: string }).e2eBackslash)).toBe("a\\b");

	const inSync = await runCli(["page", "diff", "--json"]);
	expect(inSync.exitCode, inSync.stdout).toBe(0);

	writePage(projectDir, slug, `<!-- status: publish -->\n<p>changed</p>\n`);
	const drift = await runCli(["page", "diff", "--json"]);
	expect(drift.exitCode).toBe(1);
	expect(JSON.parse(drift.stdout).resources.page.changed.map((change: { id: string }) => change.id)).toEqual([slug]);
});

// Shortcodes run on the page HTML (the_content priority 0 is before do_shortcode). Many real
// shortcodes (tabs, accordions) run the_content on their own inner content; that nested run
// must get its own text back, not the whole page again, or rendering recurses until PHP dies.
test("runs shortcodes in the page, including one that nests the_content", async ({ page, projectDir, runCli, wp }) => {
	const stamp = Date.now();
	const hookSlug = `e2e-page-shortcode-${stamp}`;
	mkdirSync(join(projectDir, "hooks"), { recursive: true });
	writeFileSync(
		join(projectDir, "hooks", `${hookSlug}.php`),
		[
			"<?php",
			"",
			"declare(strict_types=1);",
			"",
			"use Loopress\\Hooks\\Attribute\\Action;",
			"",
			`final class E2ePageShortcode${stamp}`,
			"{",
			"    #[Action('init')]",
			"    public function register(): void",
			"    {",
			`        add_shortcode('e2e_wrap_${stamp}', static fn ($atts, $inner = '') => '<div class="e2e-wrap">' . apply_filters('the_content', (string) $inner) . '</div>');`,
			"    }",
			"}",
			"",
		].join("\n"),
	);
	expect((await runCli(["hook", "push", "--overwrite"])).exitCode).toBe(0);

	try {
		writePage(projectDir, slug, `<!-- status: publish -->\n[e2e_wrap_${stamp}]<span id="e2e-inner">inner</span>[/e2e_wrap_${stamp}]\n`);
		expect((await runCli(["page", "push"])).exitCode).toBe(0);

		const response = await page.goto(`${wp.url}/${slug}/`);
		expect(response?.status()).toBe(200);
		await expect(page.locator(".e2e-wrap #e2e-inner")).toHaveText("inner");
		expect(await page.locator(".e2e-wrap").count()).toBe(1);
	} finally {
		await runCli(["hook", "rm", hookSlug, "--yes"]);
	}
});

test("rollback restores the page the last push changed, its content, status and header", async ({ page, projectDir, runCli, wp }) => {
	writePage(projectDir, slug, `<!--\ntitle: E2E ${slug}\nstatus: publish\nhide-title: true\n-->\n<p id="e2e-rollback">version one</p>\n`);
	expect((await runCli(["page", "push", slug])).exitCode).toBe(0);

	writePage(projectDir, slug, `<!--\ntitle: E2E ${slug}\nstatus: draft\n-->\n<p id="e2e-rollback">version two</p>\n`);
	expect((await runCli(["page", "push", slug])).exitCode).toBe(0);

	const rollback = await runCli(["page", "rollback", "--yes"]);
	expect(rollback.exitCode, rollback.stderr).toBe(0);

	// Published again (a draft would 404), with the first version's content.
	await page.goto(`${wp.url}/${slug}/`);
	await expect(page.locator("#e2e-rollback")).toHaveText("version one");
	const list = JSON.parse((await runCli(["page", "list", "--json"])).stdout) as Array<{ slug: string; status: string }>;
	expect(list.find((entry) => entry.slug === slug)?.status).toBe("publish");
	// hide-title came back too: the page is in sync with a local file that sets it.
	writePage(projectDir, slug, `<!--\ntitle: E2E ${slug}\nstatus: publish\nhide-title: true\n-->\n<p id="e2e-rollback">version one</p>\n`);
	const diff = await runCli(["diff", "--only", "page"]);
	expect(diff.stdout).not.toContain(slug);
});

// The active theme is the real one here: a mocked theme is how a new page with a template got
// refused while updates passed.
test.describe("page template of a child theme", () => {
	const BLOCK_THEME = "twentytwentyfour";
	const CHILD_THEME = `${BLOCK_THEME}-loopress`;
	let previousActiveTheme: string;

	test.beforeAll(async ({ requestUtils }) => {
		const themes = await requestUtils.rest<Array<{ status: string; stylesheet: string }>>({ path: "/wp/v2/themes" });
		previousActiveTheme = themes.find((theme) => theme.status === "active")!.stylesheet;
	});

	test.afterEach(async ({ projectDir, requestUtils, runCli }) => {
		await requestUtils.activateTheme(BLOCK_THEME);
		rmSync(join(projectDir, "theme"), { force: true, recursive: true });
		mkdirSync(join(projectDir, "theme", "templates"), { recursive: true });
		writeFileSync(join(projectDir, "theme", "templates", ".gitkeep"), "");
		await runCli(["theme", "child", "push", "--yes"]);
		await requestUtils.activateTheme(previousActiveTheme);
	});

	test("creates a new page with a template the active theme offers, and refuses one nobody offers", async ({
		projectDir,
		request,
		requestUtils,
		runCli,
		wp,
	}) => {
		await requestUtils.activateTheme(BLOCK_THEME);
		const marker = `E2E landing ${Date.now()}`;
		mkdirSync(join(projectDir, "theme", "templates"), { recursive: true });
		writeFileSync(
			join(projectDir, "theme", "templates", "landing.html"),
			`<!-- wp:paragraph -->\n<p>${marker}</p>\n<!-- /wp:paragraph -->\n`,
		);
		const child = await runCli(["theme", "child", "push", "--yes"]);
		expect(child.exitCode, child.stderr).toBe(0);
		await requestUtils.activateTheme(CHILD_THEME);

		writePage(projectDir, slug, "<!--\ntemplate: landing\nstatus: publish\n-->\n<p>body</p>");
		const pushResult = await runCli(["page", "push"]);
		expect(pushResult.exitCode, unwrap(pushResult.stderr)).toBe(0);

		const rendered = await request.get(`${wp.url}/${slug}/`);
		expect(await rendered.text()).toContain(marker);

		const other = `${slug}-nope`;
		writePage(projectDir, other, "<!--\ntemplate: e2e-no-such-template\nstatus: publish\n-->\n<p>x</p>");
		const refused = await runCli(["page", "push"]);
		expect(refused.exitCode).not.toBe(0);
		expect(unwrap(refused.stderr)).toContain('Page template "e2e-no-such-template" is not offered');
		expect(unwrap(refused.stderr)).toContain("Available templates:");
		expect(unwrap(refused.stderr)).toContain("landing");
	});
});

// The dry run's preview already says `unchanged: <slug>` or `changed: <slug>`: it never adds a
// contradicting `Would push` line for the same page.
test("a dry run after a push lists each page once, never both unchanged and to push", async ({ projectDir, runCli }) => {
	writePage(projectDir, slug, `<main>${slug}</main>`);
	const push = await runCli(["page", "push"]);
	expect(push.exitCode, push.stdout + push.stderr).toBe(0);

	const dry = await runCli(["page", "push", "--dry-run"]);
	const text = dry.stdout + dry.stderr;
	expect(dry.exitCode, text).toBe(0);
	expect(text).toContain(`unchanged: ${slug}`);
	expect(text).not.toContain(`Would push: ${slug}`);
});

test("rm trashes the page and deletes its file, and rollback brings it back with the same ID", async ({ page, projectDir, requestUtils, runCli, wp }) => {
	writePage(projectDir, slug, `<!--\ntitle: E2E ${slug}\nstatus: publish\n-->\n<p id="e2e-rm">still here</p>\n`);
	expect((await runCli(["page", "push", slug])).exitCode).toBe(0);
	const [created] = await requestUtils.rest<WpPage[]>({ path: "/wp/v2/pages", params: { slug, status: "any" } });

	const removed = await runCli(["page", "rm", slug, "--yes"]);
	expect(removed.exitCode, removed.stderr).toBe(0);
	expect(existsSync(join(projectDir, "pages", `${slug}.html`))).toBe(false);

	const trashed = await requestUtils.rest<WpPage[]>({ path: "/wp/v2/pages", params: { status: "trash", include: String(created.id) } });
	expect(trashed).toHaveLength(1);
	const list = JSON.parse((await runCli(["page", "list", "--json"])).stdout) as Array<{ slug: string }>;
	expect(list.find((entry) => entry.slug === slug)).toBeUndefined();

	const again = await runCli(["page", "rm", slug, "--yes"]);
	expect(again.exitCode).not.toBe(0);
	expect(again.stderr).toContain("not managed by Loopress");

	const rollback = await runCli(["page", "rollback", "--yes"]);
	expect(rollback.exitCode, rollback.stderr).toBe(0);

	await page.goto(`${wp.url}/${slug}/`);
	await expect(page.locator("#e2e-rm")).toHaveText("still here");
	const [restored] = await requestUtils.rest<WpPage[]>({ path: "/wp/v2/pages", params: { slug, status: "any" } });
	expect(restored.id).toBe(created.id);
});

// post_content stays blank on a managed page, so a push blanks one that another plugin or WP-CLI
// wrote. The REST API and wp-admin are locked: a route writes it, like a plugin would.
test("a post_content written on the site shows in diff and stops the push, --overwrite blanks it and rollback brings it back", async ({
	projectDir,
	request,
	runCli,
	wp,
}) => {
	writePage(projectDir, slug, "<!-- status: publish -->\n<p>from git</p>\n");
	expect((await runCli(["page", "push"])).exitCode).toBe(0);

	const route = "e2e-page-content";
	mkdirSync(join(projectDir, "routes"), { recursive: true });
	writeFileSync(
		join(projectDir, "routes", `${route}.php`),
		[
			"<?php",
			"",
			"declare(strict_types=1);",
			"",
			"final class E2ePageContent",
			"{",
			"    public function get(WP_REST_Request $request): array",
			"    {",
			"        $page = get_page_by_path((string) $request->get_param('slug'));",
			"        if ($request->get_param('write') !== null) {",
			"            wp_update_post(['ID' => $page->ID, 'post_content' => 'typed elsewhere']);",
			"        }",
			"",
			"        return ['content' => get_post($page->ID)->post_content];",
			"    }",
			"}",
			"",
		].join("\n"),
	);
	const routePush = await runCli(["route", "push", "--no-prune", "--overwrite"]);
	expect(routePush.exitCode, output(routePush)).toBe(0);
	const content = async (query = "") => {
		const response = await restGet(request, wp, `loopress-api/v1/${route}?slug=${slug}${query}`);
		expect(response.ok(), await response.text()).toBe(true);
		return ((await response.json()) as { content: string }).content;
	};

	try {
		expect(await content("&write=1")).toBe("typed elsewhere");

		const diff = await runCli(["page", "diff"]);
		expect(diff.exitCode).toBe(1);
		expect(output(diff)).toContain("typed elsewhere");

		const refused = await runCli(["page", "push"]);
		expect(refused.exitCode).not.toBe(0);
		expect(output(refused)).toContain(`this push would overwrite: ${slug}.`);
		expect(await content()).toBe("typed elsewhere");

		const forced = await runCli(["page", "push", "--overwrite"]);
		expect(forced.exitCode, output(forced)).toBe(0);
		expect(await content()).toBe("");

		const rollback = await runCli(["page", "rollback", "--yes"]);
		expect(rollback.exitCode, output(rollback)).toBe(0);
		expect(await content()).toBe("typed elsewhere");
	} finally {
		await runCli(["route", "rm", route, "--yes"]);
	}
});
