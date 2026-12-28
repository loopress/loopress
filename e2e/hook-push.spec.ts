import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, output, test, unwrap } from "./helpers/environment.js";
import { restDelete, restGet, restPut } from "./helpers/rest.js";

// Same regression as route-sync.spec.ts's own syntax-check test: HookFilesController's
// push_file() must reject a file with a valid `declare(strict_types=1);` line but otherwise
// broken PHP, not accept it and let it 404/no-op silently once HookLoader tries to require it
// at boot.
test("rejects a hook file with invalid PHP syntax instead of silently accepting it", async ({
	projectDir,
	runCli,
}) => {
	const hooksDir = join(projectDir, "hooks");
	mkdirSync(hooksDir, { recursive: true });
	writeFileSync(
		join(hooksDir, "broken.php"),
		[
			"<?php",
			"",
			"declare(strict_types=1);",
			"",
			"use Loopress\\Hooks\\Attribute\\Action;",
			"",
			"final class Broken",
			"{",
			"    #[Action('init')]",
			"    public function run(): void",
			"    {",
			"        $x = 1", // missing semicolon: genuine syntax error
			"    }",
			"}",
			"",
		].join("\n"),
	);

	const pushResult = await runCli(["hook", "push"]);
	expect(pushResult.exitCode).not.toBe(0);
	expect(unwrap(pushResult.stderr)).toContain("syntax");

	const listResult = await runCli(["hook", "list"]);
	expect(listResult.exitCode).toBe(0);
	expect(listResult.stdout).not.toContain("broken");
});

// #335: an attribute only decorates what follows it, so a call placed right after one on the
// same line is still top-level code that runs on every request, and the push must refuse it.
test("rejects a hook file with a call right after an attribute", async ({
	projectDir,
	runCli,
}) => {
	const hooksDir = join(projectDir, "hooks");
	mkdirSync(hooksDir, { recursive: true });
	writeFileSync(
		join(hooksDir, "attributed.php"),
		[
			"<?php",
			"",
			"declare(strict_types=1);",
			"",
			"#[SomeAttribute('x')] error_log('runs at load time');",
			"",
			"final class Attributed",
			"{",
			"}",
			"",
		].join("\n"),
	);

	const pushResult = await runCli(["hook", "push"]);
	expect(pushResult.exitCode).not.toBe(0);
	expect(unwrap(pushResult.stderr)).toContain(
		"attributed.php: code outside the class (error_log) would run at load time",
	);
});

// A function next to the class is a global declaration: a name WordPress or a plugin already
// declares is a "Cannot redeclare" fatal on every request, which the CLI could not undo. The
// push must be refused and the site must keep answering.
test("rejects a hook file declaring a function outside its class and the front page stays up", async ({
	projectDir,
	runCli,
	wp,
}) => {
	const hooksDir = join(projectDir, "hooks");
	mkdirSync(hooksDir, { recursive: true });
	writeFileSync(
		join(hooksDir, "redeclare.php"),
		[
			"<?php",
			"",
			"declare(strict_types=1);",
			"",
			"function wp_insert_post() {}",
			"",
			"final class Redeclare",
			"{",
			"}",
			"",
		].join("\n"),
	);

	const pushResult = await runCli(["hook", "push"]);
	expect(pushResult.exitCode).not.toBe(0);
	expect(unwrap(pushResult.stderr)).toContain(
		"redeclare.php: a function outside the class: make it a method",
	);

	const front = await fetch(wp.url);
	expect(front.status).toBe(200);
});

// #236: `hook push` stages and atomically swaps the whole batch in one directory rename(), so a
// sibling file rejected for one reason (bad syntax) now blocks the entire push, including an
// otherwise-valid file, rather than the old per-file-PUT isolation where only the bad file was
// skipped. Nothing is left live on WordPress from a rejected batch.
test("rejects the whole batch, including an otherwise-valid file, when a sibling file in the same push is rejected", async ({
	projectDir,
	runCli,
}) => {
	const hooksDir = join(projectDir, "hooks");
	mkdirSync(hooksDir, { recursive: true });
	writeFileSync(
		join(hooksDir, "broken.php"),
		"<?php\n\ndeclare(strict_types=1);\n\nfinal class Broken\n{\n    public function run(): void\n    {\n        $x = 1\n    }\n}\n",
	);
	// Named distinctly from route-sync.spec.ts's own "Good" class: unlike an api/ file
	// (only ever require()d while handling a REST request), a hooks/ file is require()d on
	// every single request once pushed (see HookLoader), so its class name is effectively
	// reserved site-wide, including against unrelated api/ e2e fixtures sharing this same
	// disposable WordPress instance.
	writeFileSync(
		join(hooksDir, "good.php"),
		"<?php\n\ndeclare(strict_types=1);\n\nuse Loopress\\Hooks\\Attribute\\Action;\n\nfinal class HookPushGood\n{\n    #[Action('init')]\n    public function run(): void\n    {\n    }\n}\n",
	);

	const pushResult = await runCli(["hook", "push"]);
	expect(pushResult.exitCode).not.toBe(0);

	const listResult = await runCli(["hook", "list"]);
	expect(listResult.exitCode).toBe(0);
	expect(listResult.stdout).not.toContain("good");
});

// The happy path: a valid hook file, once pushed, is actually require()d at boot and its
// callback runs (HookLoader), the site does not fatal from that require, and `hook pull`
// brings the file back byte-for-byte. Unique class/slug per run: a hooks/ file is loaded on
// every request, so a reused class name collides with the previous run's still-warm copy.
test("pushes a valid hook that runs on the site, then pulls it back identically", async ({
	projectDir,
	request,
	runCli,
	wp,
}) => {
	const stamp = Date.now();
	const slug = `e2e-hook-${stamp}`;
	const hooksDir = join(projectDir, "hooks");
	const source = [
		"<?php",
		"",
		"declare(strict_types=1);",
		"",
		"use Loopress\\Hooks\\Attribute\\Action;",
		"",
		`final class E2eHook${stamp}`,
		"{",
		"    #[Action('rest_api_init')]",
		"    public function run(): void",
		"    {",
		`        register_rest_route('e2e-hook/v1', '/ping-${stamp}', [`,
		"            'methods' => 'GET',",
		"            'permission_callback' => '__return_true',",
		`            'callback' => static fn () => ['ran' => true, 'slug' => '${slug}'],`,
		"        ]);",
		"    }",
		"}",
		"",
	].join("\n");
	mkdirSync(hooksDir, { recursive: true });
	writeFileSync(join(hooksDir, `${slug}.php`), source);

	const pushResult = await runCli(["hook", "push"]);
	expect(pushResult.exitCode, pushResult.stderr).toBe(0);

	const listResult = await runCli(["hook", "list"]);
	expect(listResult.exitCode).toBe(0);
	expect(listResult.stdout).toContain(slug);

	// The route only exists if the hook file was require()d at boot and its rest_api_init
	// callback actually ran; a 200 here also means that boot-time require did not fatal.
	const response = await request.get(`${wp.url}/wp-json/e2e-hook/v1/ping-${stamp}`);
	expect(response.status()).toBe(200);
	expect(await response.json()).toEqual({ ran: true, slug });

	rmSync(join(hooksDir, `${slug}.php`));
	const pullResult = await runCli(["hook", "pull"]);
	expect(pullResult.exitCode, pullResult.stderr).toBe(0);
	expect(readFileSync(join(hooksDir, `${slug}.php`), "utf8")).toBe(source);
});

// The plugin adds an ABSPATH guard to every file it writes and strips it on the way back. The
// same text inside the developer's own string must survive the pull, or the file no longer parses.
test("pulls back a hook whose own string holds the guard text, byte for byte", async ({ projectDir, runCli }) => {
	const stamp = Date.now();
	const slug = `e2e-guard-text-${stamp}`;
	const hooksDir = join(projectDir, "hooks");
	const source = [
		"<?php",
		"",
		"declare(strict_types=1);",
		"",
		"use Loopress\\Hooks\\Attribute\\Action;",
		"",
		`final class E2eGuardText${stamp}`,
		"{",
		"    public const SNIPPET = <<<'PHP'",
		"if (!defined('ABSPATH')) {",
		"    exit;",
		"}",
		"PHP;",
		"",
		"    #[Action('init')]",
		"    public function run(): void",
		"    {",
		"    }",
		"}",
		"",
	].join("\n");
	mkdirSync(hooksDir, { recursive: true });
	writeFileSync(join(hooksDir, `${slug}.php`), source);

	const pushResult = await runCli(["hook", "push"]);
	expect(pushResult.exitCode, pushResult.stderr).toBe(0);

	rmSync(join(hooksDir, `${slug}.php`));
	const pullResult = await runCli(["hook", "pull"]);
	expect(pullResult.exitCode, pullResult.stderr).toBe(0);
	expect(readFileSync(join(hooksDir, `${slug}.php`), "utf8")).toBe(source);
});

test("warns about a security hook without onError: 'throw', on a dry run and on a push, and not with it", async ({
	projectDir,
	runCli,
}) => {
	const hooksDir = join(projectDir, "hooks");
	mkdirSync(hooksDir, { recursive: true });
	const hook = (name: string, attribute: string) =>
		writeFileSync(
			join(hooksDir, `${name}.php`),
			[
				"<?php",
				"",
				"declare(strict_types=1);",
				"",
				"use Loopress\\Hooks\\Attribute\\Filter;",
				"",
				`final class ${name === "caps" ? "Caps" : "Strict"}`,
				"{",
				`    ${attribute}`,
				"    public function caps(array $caps): array",
				"    {",
				"        return $caps;",
				"    }",
				"}",
				"",
			].join("\n"),
		);
	hook("caps", "#[Filter('user_has_cap')]");
	hook("strict", "#[Filter('user_has_cap', onError: 'throw')]");

	const warning = "caps() is on the security hook 'user_has_cap'";

	const dryRun = await runCli(["hook", "push", "--dry-run"]);
	expect(dryRun.exitCode).toBe(0);
	expect(unwrap(dryRun.stderr)).toContain(warning);
	expect(unwrap(dryRun.stderr)).not.toContain("hooks/strict.php");

	const push = await runCli(["hook", "push"]);
	expect(push.exitCode).toBe(0);
	expect(unwrap(push.stderr)).toContain(warning);
	expect(unwrap(push.stderr)).not.toContain("hooks/strict.php");
});

// PHP accepts #[Action] without its `use` line as an attribute of an unknown class: the file is
// valid, the push goes through, and the hook never runs.
test("warns about a hook that imports no Loopress attribute, on validate, a dry run and a push", async ({
	projectDir,
	runCli,
}) => {
	mkdirSync(join(projectDir, "hooks"), { recursive: true });
	writeFileSync(
		join(projectDir, "hooks", "idle.php"),
		"<?php\n\ndeclare(strict_types=1);\n\nfinal class IdleHook\n{\n    #[Action('init')]\n    public function run(): void\n    {\n    }\n}\n",
	);
	const warning = "hooks/idle.php: #[Action] is not imported";

	const validate = await runCli(["validate"]);
	expect(validate.exitCode, output(validate)).toBe(0);
	expect(output(validate)).toContain("#[Action] is not imported");

	const dryRun = await runCli(["hook", "push", "--dry-run"]);
	expect(dryRun.exitCode).toBe(0);
	expect(unwrap(dryRun.stderr)).toContain(warning);

	const push = await runCli(["hook", "push"]);
	expect(push.exitCode).toBe(0);
	expect(unwrap(push.stderr)).toContain(warning);
	expect((await runCli(["hook", "list"])).stdout).toContain("nothing registered");
});

// The CLI's parser can be behind PHP (here a `#` comment inside an attribute): it says so, and the
// site, which reads the file with PHP itself, decides.
test("pushes a hook file its own parser cannot read, with a warning", async ({
	projectDir,
	runCli,
}) => {
	mkdirSync(join(projectDir, "hooks"), { recursive: true });
	writeFileSync(
		join(projectDir, "hooks", "ahead.php"),
		"<?php\n\ndeclare(strict_types=1);\n\nuse Loopress\\Hooks\\Attribute\\Action;\n\nfinal class AheadHook\n{\n    #[Action('init'), # why\n    Note]\n    public function run(): void\n    {\n    }\n}\n",
	);
	const warning = "ahead.php could not be checked locally";

	const validate = await runCli(["validate"]);
	expect(validate.exitCode, output(validate)).toBe(0);
	expect(unwrap(output(validate))).toContain(warning);

	const push = await runCli(["hook", "push"]);
	expect(push.exitCode, output(push)).toBe(0);
	expect(unwrap(push.stderr)).toContain(warning);
	expect((await runCli(["hook", "list"])).stdout).toContain("ahead");
});

// A teammate's push from a checkout this one has not merged adds a hook. Hooks mirror the
// directory, so the next push from here would prune it: it must stop like it does for an
// edited hook, naming it, and only --overwrite prunes it.
test("refuses to prune a hook added on the site since this machine last pushed, --overwrite prunes it", async ({
	projectDir,
	request,
	runCli,
	wp,
}) => {
	const stamp = Date.now();
	const source = (className: string): string =>
		`<?php\n\ndeclare(strict_types=1);\n\nfinal class ${className}\n{\n    #[\\Loopress\\Hooks\\Attribute\\Action('init')]\n    public function noop(): void {}\n}\n`;
	const hooksDir = join(projectDir, "hooks");
	mkdirSync(hooksDir, { recursive: true });
	const mine = `e2e-prune-mine-${stamp}`;
	const teammate = `e2e-prune-teammate-${stamp}`;
	writeFileSync(join(hooksDir, `${mine}.php`), source(`E2ePruneMine${stamp}`));
	const onSite = async (): Promise<string[]> =>
		((await (await restGet(request, wp, "loopress/v1/hook-files")).json()) as Array<{ filename: string }>).map(
			(hook) => hook.filename,
		);

	try {
		expect((await runCli(["hook", "push", "--overwrite"])).exitCode).toBe(0);
		expect(
			(await restPut(request, wp, "loopress/v1/hook-files", { content: source(`E2ePruneTeammate${stamp}`), filename: teammate })).ok(),
		).toBe(true);

		const refused = await runCli(["hook", "push"]);
		expect(refused.exitCode, output(refused)).not.toBe(0);
		expect(output(refused)).toContain(`this push would overwrite: ${teammate}.`);
		expect(await onSite()).toContain(teammate);

		const forced = await runCli(["hook", "push", "--overwrite"]);
		expect(forced.exitCode, output(forced)).toBe(0);
		expect(forced.stdout).toContain(`Pruned: ${teammate}`);
		expect(await onSite()).not.toContain(teammate);
	} finally {
		for (const filename of [mine, teammate]) {
			const response = await restDelete(request, wp, `loopress/v1/hook-files?filename=${encodeURIComponent(filename)}`);
			expect([200, 404]).toContain(response.status());
		}
	}
});

// Renaming a hook file keeps its class: the batch prunes the old file and writes the new one.
// The loader required the old file when the push's request booted, which must not read as the
// class being declared by WordPress core or another plugin.
test("renames a hook file without renaming its class", async ({ projectDir, request, runCli, wp }) => {
	const stamp = Date.now();
	const hooksDir = join(projectDir, "hooks");
	mkdirSync(hooksDir, { recursive: true });
	const before = `e2e-rename-old-${stamp}`;
	const after = `e2e-rename-new-${stamp}`;
	const content = `<?php\n\ndeclare(strict_types=1);\n\nfinal class E2eRename${stamp}\n{\n    #[\\Loopress\\Hooks\\Attribute\\Action('init')]\n    public function noop(): void {}\n}\n`;
	writeFileSync(join(hooksDir, `${before}.php`), content);

	try {
		expect((await runCli(["hook", "push", "--overwrite"])).exitCode).toBe(0);
		rmSync(join(hooksDir, `${before}.php`));
		writeFileSync(join(hooksDir, `${after}.php`), content);

		const renamed = await runCli(["hook", "push"]);
		expect(renamed.exitCode, output(renamed)).toBe(0);
		expect(renamed.stdout).toContain(`Pruned: ${before}`);
		const onSite = ((await (await restGet(request, wp, "loopress/v1/hook-files")).json()) as Array<{ filename: string }>).map(
			(hook) => hook.filename,
		);
		expect(onSite).toContain(after);
		expect(onSite).not.toContain(before);
	} finally {
		for (const filename of [before, after]) {
			const response = await restDelete(request, wp, `loopress/v1/hook-files?filename=${encodeURIComponent(filename)}`);
			expect([200, 404]).toContain(response.status());
		}
	}
});

test("keeps every file a brace exclude glob names off the environment", async ({
	projectDir,
	runCli,
}) => {
	writeFileSync(
		join(projectDir, "loopress.json"),
		JSON.stringify({
			rootDir: ".",
			environments: { local: { exclude: ["hooks/held/{one,two}.php"] } },
		}),
	);
	const hooksDir = join(projectDir, "hooks", "held");
	mkdirSync(hooksDir, { recursive: true });
	for (const [file, className] of [["one", "HeldOne"], ["two", "HeldTwo"], ["sent", "HeldSent"]]) {
		writeFileSync(
			join(hooksDir, `${file}.php`),
			`<?php\n\ndeclare(strict_types=1);\n\nuse Loopress\\Hooks\\Attribute\\Action;\n\nclass ${className}\n{\n    #[Action('init')]\n    public function run(): void {}\n}\n`,
		);
	}

	const push = await runCli(["hook", "push"]);
	expect(push.exitCode, output(push)).toBe(0);

	const list = await runCli(["hook", "list"]);
	expect(list.stdout).toContain("held/sent");
	expect(list.stdout).not.toContain("held/one");
	expect(list.stdout).not.toContain("held/two");
});
