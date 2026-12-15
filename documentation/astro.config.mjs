// @ts-check
import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";
import starlightBlog from "starlight-blog";
import starlightSidebarTopics from "starlight-sidebar-topics";
import sitemap from "@astrojs/sitemap";
import indexnow from "astro-indexnow";
import { createRequire } from "node:module";
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import starlightLlmsTxt from 'starlight-llms-txt'
import starlightImageZoom from 'starlight-image-zoom'

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const require = createRequire(import.meta.url);

const logoBlack = require.resolve("@loopress/assets/loopress-logo-black.svg");
const logoWhite = require.resolve("@loopress/assets/loopress-logo-white.svg");

/**
 * A resource sidebar item with a Light or Full badge, read from the page's `edition` frontmatter.
 * @param {string} label
 * @param {string} slug
 */
function resource(label, slug) {
	const dir = join(__dirname, "src", "content", "docs");
	const file = [".md", ".mdx", "/index.md", "/index.mdx"].map((ext) => join(dir, slug + ext)).find((p) => existsSync(p));
	const edition = file ? /^edition:\s*(light|full)\s*$/m.exec(readFileSync(file, "utf8"))?.[1] : undefined;
	if (!edition) return { label, slug };
	return { label, slug, badge: edition === "full" ? { text: "Full", variant: "note" } : { text: "Light", variant: "success" } };
}

/**
 * A sidebar group: when every resource in it has the same edition, the badge moves to the group.
 * @param {string} label
 * @param {any[]} items
 */
function group(label, items) {
	/** @param {any[]} list @returns {any[]} */
	const leaves = (list) => list.flatMap((i) => (i.items ? leaves(i.items) : [i]));
	/** @param {any[]} list @returns {any[]} */
	const strip = (list) => list.map(({ badge, ...i }) => (i.items ? { ...i, items: strip(i.items) } : i));
	const badges = new Set(leaves(items).map((i) => i.badge?.text));
	if (badges.size !== 1 || !leaves(items)[0].badge) return { label, items };
	return { label, badge: leaves(items)[0].badge, items: strip(items) };
}

/** @returns {import('astro').AstroIntegration} */
function loopressFavicon() {
	return {
		name: "loopress-favicon",
		hooks: {
			"astro:config:setup": () => {
				mkdirSync(join(__dirname, "public"), { recursive: true });
				copyFileSync(logoBlack, join(__dirname, "public", "favicon.svg"));
			},
		},
	};
}

// https://astro.build/config
export default defineConfig({
	site: "https://docs.loopress.dev",
	integrations: [
		loopressFavicon(),
		starlight({
			title: "Loopress",
			favicon: "/favicon.svg",
			logo: {
				light: logoBlack,
				dark: logoWhite,
				alt: "Loopress",
			},
			components: {
				Head: "./src/components/Head.astro",
				SiteTitle: "./src/components/SiteTitle.astro",
				MarkdownContent: "./src/components/MarkdownContent.astro",
			},
			plugins: [
				starlightLlmsTxt({
					description:
						"Loopress puts the configuration and code of a WordPress site (hooks, REST routes, ACF, options, menus, themes, plugins) in Git: pull, diff, push and roll back with the lps CLI, on the site you already have.",
					details:
<<<<<<< Updated upstream
						"Site: https://loopress.dev/. Sections of these docs: Start, Understand (concepts, safety, leaving Loopress), How-to (rollback, promote, CI), Resources (one guide per resource: hooks, routes, acf, options, menus, themes, plugins, ...), Reference (CLI, loopress.json, WordPress plugin), Cookbook (recipes) and Blog.",
=======
						"Site: https://loopress.dev/. Sections of these docs: Getting started, Concepts and Workflow (the core loop), CLI reference, resource guides (hooks, routes, acf, options, menus, themes, plugins, ...), CI, WordPress plugin, Cookbook (recipes) and Blog.",
>>>>>>> Stashed changes
					customSets: [
						{
							label: "Core concepts",
							description: "getting started, concepts, workflow and project layout",
							paths: ["getting-started", "existing-site", "concepts", "workflow", "promote", "loopress-json", "rollback", "safety", "which-one"],
						},
						{
							label: "CLI reference",
							description: "the lps commands and the MCP server",
							paths: ["cli/**"],
						},
						{
							label: "Resource guides",
							description: "one guide per WordPress resource (hooks, routes, acf, options, menus, ...)",
							paths: [
								"account",
								"acf",
								"routes/**",
								"apps/**",
								"application-passwords",
								"block-patterns",
								"composer/**",
								"custom-post-types",
								"dynamic-blocks",
								"editor-setup",
								"forms",
								"hooks",
								"menus",
								"options",
								"pages",
								"plugins",
								"post-meta",
								"roles",
								"snippets",
								"taxonomies",
										"themes",
							],
						},
						{
							label: "CI and WordPress plugin",
							description: "setup-ci and the Loopress plugin",
							paths: ["ci/**", "wordpress-plugin/**"],
						},
						{
							label: "Cookbook",
							description: "recipes built with Loopress resources",
							paths: ["cookbook/**"],
						},
						{
							label: "Blog",
							description: "articles on managing WordPress as code",
							paths: ["blog/**"],
						},
					],
					// llms-small.txt keeps the core loop and the CLI reference only
					exclude: [
						"account",
						"acf",
						"routes/**",
						"apps/**",
						"application-passwords",
						"block-patterns",
						"blog/**",
						"ci/**",
						"composer/**",
						"cookbook/**",
						"custom-post-types",
						"dynamic-blocks",
						"editor-setup",
						"forms",
						"hooks",
						"leaving-loopress",
						"menus",
						"options",
						"pages",
						"plugins",
						"post-meta",
						"promote",
						"releases",
						"roles",
						"cli/eject",
						"cli/status",
						"safety",
						"snippets",
						"taxonomies",
						"themes",
						"troubleshooting",
						"wordpress-plugin/**",
					],
				}),
				starlightImageZoom(),
				starlightBlog({
					authors: {
						maxime: {
							name: "Maxime Blanc",
							url: "https://github.com/jean-smaug",
						},
					},
				}),
				starlightSidebarTopics(
					[
						{
							label: "Documentation",
							link: "/getting-started/",
							icon: "open-book",
							items: [
								{
									label: "Start",
									items: [
<<<<<<< Updated upstream
										{ label: "Getting Started", slug: "getting-started" },
										{ label: "Take Over an Existing Site", slug: "existing-site" },
=======
										{ label: "Snippets", slug: "snippets" },
										{ label: "Hooks", slug: "hooks" },
										{
											label: "REST Routes",
											items: [
												{ label: "Overview", slug: "routes" },
												{ label: "CLI", slug: "routes/cli" },
												{ label: "Writing REST Routes", slug: "routes/routes" },
												{ label: "Admin UI", slug: "routes/admin-ui" },
											],
										},
										{
											label: "Single-Page Apps",
											items: [
												{ label: "Overview", slug: "apps" },
												{ label: "CLI", slug: "apps/cli" },
											],
										},
										{ label: "Static Pages", slug: "pages" },
										{ label: "Block Patterns", slug: "block-patterns" },
										{ label: "Dynamic Blocks", slug: "dynamic-blocks" },
>>>>>>> Stashed changes
									],
								},
								{
									label: "Understand",
									items: [
										{ label: "Concepts", slug: "concepts" },
										{ label: "Which One to Use", slug: "which-one" },
										{ label: "Safe by Default", slug: "safety" },
										{ label: "Leaving Loopress", slug: "leaving-loopress" },
									],
								},
								{
									label: "How-to",
									items: [
										{ label: "Undo a Deploy (Rollback)", slug: "rollback" },
										{ label: "Promote an Environment", slug: "promote" },
										{
											label: "Deploy from CI",
											items: [
												{ label: "Overview", slug: "ci" },
												{ label: "GitHub Actions", slug: "ci/github-actions" },
												{ label: "GitLab CI", slug: "ci/gitlab" },
												{ label: "E2E Testing", slug: "ci/e2e-testing" },
												{ label: "Drift detection", slug: "ci/drift-detection" },
												{ label: "Plugin update PRs", slug: "ci/plugin-update-prs" },
											],
										},
									],
								},
								{
									label: "Resources",
									items: [
										group("Code", [
											resource("Snippets", "snippets"),
											resource("Hooks", "hooks"),
											{
												label: "REST Routes",
												items: [
													resource("Overview", "routes"),
													resource("Writing REST Routes", "routes/routes"),
												],
											},
											resource("Single-Page Apps", "apps"),
											resource("Static Pages", "pages"),
											resource("Block Patterns", "block-patterns"),
											resource("Dynamic Blocks", "dynamic-blocks"),
										]),
										group("Configuration", [
											resource("ACF", "acf"),
											resource("Forms", "forms"),
											resource("Menus", "menus"),
											resource("Custom Post Types", "custom-post-types"),
											resource("Taxonomies", "taxonomies"),
											resource("Post Meta", "post-meta"),
											resource("Roles", "roles"),
											resource("Options", "options"),
										]),
										group("Dependencies", [
											resource("Plugins", "plugins"),
											resource("Themes", "themes"),
											{
												label: "Composer",
												items: [
													resource("Overview", "composer"),
													resource("CLI", "composer/cli"),
													resource("Admin UI", "composer/admin-ui"),
													resource("Security Audit", "composer/audit"),
													resource("Platform Diagnostics", "composer/diagnostics"),
													resource("Using Packages in Snippets", "composer/using-in-snippets"),
												],
											},
										]),
									],
								},
								{
									label: "Reference",
									items: [
										{ label: "CLI Commands", slug: "cli" },
										{ label: "Global Commands", slug: "workflow" },
										{ label: "Common Flags, Dry Runs and CI", slug: "cli/common-flags" },
										{ label: "loopress.json", slug: "loopress-json" },
										{ label: "Error Messages", slug: "troubleshooting" },
										{ label: "lps init", slug: "cli/init" },
										{ label: "lps doctor", slug: "cli/doctor" },
										{ label: "MCP Server", slug: "cli/mcp" },
										{ label: "lps eject", slug: "cli/eject" },
										{ label: "WordPress Plugin", slug: "wordpress-plugin" },
										{ label: "Connect a site to the console", slug: "wordpress-plugin/connect-console" },
										{ label: "Releases and compatibility", slug: "releases" },
										{ label: "Loopress Account", slug: "account" },
										{ label: "Editor Setup", slug: "editor-setup" },
									],
								},
								{
									label: "Troubleshooting",
									items: [
										{ label: "lps status", slug: "cli/status" },
										{ label: "lps smoke", slug: "cli/smoke" },
										{ label: "Application Passwords", slug: "application-passwords" },
									],
								},
							],
						},
						{
							label: "Cookbook",
							link: "/cookbook/",
							icon: "puzzle",
							items: [
								{ label: "Overview", slug: "cookbook" },
								{
									label: "Documents & Files",
									items: [{ autogenerate: { directory: "cookbook/documents-and-files" } }],
								},
								{
									label: "Content & Data",
									items: [{ autogenerate: { directory: "cookbook/content-and-data" } }],
								},
								{
									label: "Search & Data Services",
									items: [{ autogenerate: { directory: "cookbook/search-and-data-services" } }],
								},
								{
									label: "Auth & Security",
									items: [{ autogenerate: { directory: "cookbook/auth-and-security" } }],
								},
								{
									label: "Third-Party Integrations",
									items: [{ autogenerate: { directory: "cookbook/third-party-integrations" } }],
								},
								{
									label: "Site as Code",
									items: [{ autogenerate: { directory: "cookbook/site-as-code" } }],
								},
							],
						},
					],
					{
						exclude: ["/blog", "/blog/**"],
					},
				),
			],
			social: [
				{
					icon: "external",
					label: "loopress.dev",
					href: "https://loopress.dev/",
				},
				{
					icon: "github",
					label: "GitHub",
					href: "https://github.com/loopress",
				},
				{
					icon: "youtube",
					label: "YouTube",
					href: "https://www.youtube.com/channel/UC3KPcEgjK0kTtn0nQ2maSfA",
				},
			],
		}),
		sitemap({
			lastmod: new Date(),
			// Thin listing pages: blog tags, authors and pagination (also noindex in Head.astro).
			filter: (page) => !/\/blog\/((tags|authors)\/|\d+\/?$)/.test(page),
		}),
		indexnow({
			key: "e542ad40487f4c508ef8ce9fb107f5e4",
			// Only production deploys notify search engines, not previews or local builds.
			enabled: process.env.VERCEL_ENV === "production",
		}),
	],
});
