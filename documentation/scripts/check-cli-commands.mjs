// Build assertion: the CLI docs match the code.
// 1. For each folder of cli/src/commands/, the non-test .ts files equal the subcommands listed in cli/index.md.
// 2. Every top-level key of the loopress.json schema appears in loopress-json.md.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const commandsDir = join(root, "cli", "src", "commands");
const docsDir = join(root, "documentation", "src", "content", "docs");
const errors = [];
const byName = (a, b) => a.localeCompare(b);

// Command folders: every folder of commands/, plus every nested one (theme/style, theme/template, theme/version).
function folders(dir, prefix = "") {
	const found = [];
	for (const name of readdirSync(dir).sort(byName)) {
		if (name.startsWith(".") || !statSync(join(dir, name)).isDirectory()) continue;
		found.push(prefix + name, ...folders(join(dir, name), `${prefix}${name}/`));
	}
	return found;
}

function codeSubcommands(folder) {
	const dir = join(commandsDir, folder);
	return readdirSync(dir)
		.filter((f) => f.endsWith(".ts") && !/\.(test|spec)\.ts$/.test(f))
		.map((f) => f.slice(0, -3));
}

// Subcommands documented per group ("lps theme style" -> Set), read from every table row of cli/index.md.
const documented = new Map();
const add = (group, sub) => {
	if (!documented.has(group)) documented.set(group, new Set());
	documented.get(group).add(sub);
};
const index = readFileSync(join(docsDir, "cli", "index.md"), "utf8");
for (const line of index.split("\n")) {
	if (!line.startsWith("|")) continue;
	const cells = line.split("|").slice(1, -1).map((c) => c.trim());
	const first = [...(cells[0] ?? "").matchAll(/`([^`]+)`/g)].map((m) => m[1]);
	if (first.length === 0) continue;
	const second = cells[1] ?? "";
	// Group table row: | `lps snippet` | `pull` `push` ... | Feature |
	if (/^lps [\w-]+( [\w-]+)?$/.test(first[0]) && /^(`[^`]+`[ ,]*)+$/.test(second)) {
		const group = first[0];
		for (const [, token] of second.matchAll(/`([^`]+)`/g)) {
			const versioned = token.match(/^version (.+)$/);
			if (versioned) for (const sub of versioned[1].split("/")) add(`${group} version`, sub.trim());
			else add(group, token);
		}
		continue;
	}
	// Command row: | `lps project config` | ... |, or | `lps telemetry enable` / `disable` | ... |
	const m = first[0].match(/^lps ([\w-]+) ([\w-]+)$/);
	if (!m) continue;
	add(`lps ${m[1]}`, m[2]);
	for (const extra of first.slice(1)) if (/^[\w-]+$/.test(extra)) add(`lps ${m[1]}`, extra);
}

const all = folders(commandsDir);
for (const group of documented.keys()) {
	if (!all.includes(group.slice("lps ".length).replaceAll(" ", "/"))) errors.push(`${group}: documented in cli/index.md but has no folder in cli/src/commands`);
}
for (const folder of all) {
	const group = `lps ${folder.replaceAll("/", " ")}`;
	const nested = new Set(all.filter((f) => f.startsWith(`${folder}/`) && !f.slice(folder.length + 1).includes("/")).map((f) => f.split("/").pop()));
	const inCode = new Set(codeSubcommands(folder));
	const inDocs = new Set([...(documented.get(group) ?? [])].filter((s) => !nested.has(s)));
	if (!documented.has(group)) {
		errors.push(`${group}: no row in cli/index.md (code has: ${[...inCode].sort(byName).join(", ")})`);
		continue;
	}
	const missing = [...inCode].filter((s) => !inDocs.has(s)).sort(byName);
	const extra = [...inDocs].filter((s) => !inCode.has(s)).sort(byName);
	if (missing.length > 0) errors.push(`${group}: in the code but not in cli/index.md: ${missing.join(", ")}`);
	if (extra.length > 0) errors.push(`${group}: in cli/index.md but not in the code: ${extra.join(", ")}`);
}

const schemaPath = join(root, "cli", "schemas", "project-config.schema.json");
const jsonDoc = readFileSync(join(docsDir, "loopress-json.md"), "utf8");
if (!existsSync(schemaPath)) errors.push(`${schemaPath} not found`);
else {
	for (const key of Object.keys(JSON.parse(readFileSync(schemaPath, "utf8")).properties ?? {})) {
		if (key === "$schema") continue;
		if (!jsonDoc.includes(`\`${key}\``) && !jsonDoc.includes(`\`${key}.`)) errors.push(`loopress.json key "${key}" is not documented in loopress-json.md`);
	}
}

if (errors.length > 0) {
	console.error(`CLI docs drifted from the code:\n- ${errors.join("\n- ")}`);
	process.exit(1);
}
console.log("CLI docs match the code.");
