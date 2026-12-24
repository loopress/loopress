// The features, one page each (/features/<slug>) and one line each on the home.
// Names and order are those of the Loopress tabs in wp-admin (wordpress-plugin): keep them in sync.
// Deploy & rollback is the Overview tab (push history and drift).
// Facts come from documentation/src/content/docs/. `code` in a string renders as <code>.
const DOCS = "https://docs.loopress.dev";

export type Feature = {
  slug: string;
  name: string;
  edition: "Light" | "Full";
  // Merged, not released yet. On release: remove it, put the texts in the present tense and add the
  // docs link (/wordpress-plugin/#request-profiling).
  soon?: boolean;
  line: string; // the home
  seoTitle: string; // 30 to 65 characters
  description: string; // 110 to 165 characters
  heading: string;
  lede: string;
  summary: string; // answer first, readable on its own: what search and AI answers quote
  resources?: { what: string; files: string; command: string; detail: string; href: string }[];
  commands?: [string, string, string][]; // command, what it does, docs page
  sections: { title: string; body: string; code?: string; note?: string }[];
  // What a push does with a bug (Code page).
  failures?: boolean;
  tabName?: string; // the wp-admin tab, when it is not called like the feature
  tab: string; // what the wp-admin tab shows
  limits: string[];
  faq: { q: string; a: string }[]; // plain text, also emitted as FAQPage
  guides: [string, string][];
};

// Each row maps to the plugin code and its test, listed on docs.loopress.dev/safety/.
// `home` rows also show on the home. The limit stays next to them: never claim more than the rows say.
export const failures: { what: string; how: string; home?: boolean }[] = [
  {
    what: "A PHP syntax error.",
    how: "Refused at push, with PHP's own parser, so it works on managed hosts that disable `exec`. Nothing is written.",
    home: true,
  },
  {
    what: "A hook that throws.",
    how: "Caught and logged, the other hooks keep running. `lps hook list` and `lps doctor` show the last error.",
    home: true,
  },
  {
    what: "A filter that throws.",
    how: "Returns the value it was given, so a bug on `the_content` leaves the post as it was, not blank.",
  },
  { what: "A cron job that throws.", how: "Caught and logged, like a hook." },
  {
    what: "A route handler that throws.",
    how: "Answers a clean 500 to that request, the rest of the site is unaffected.",
  },
  {
    what: "A route you forgot to protect.",
    how: "Closed by default: only administrators can call it, until you mark it public or write its `permission()`. A permission check that throws denies.",
    home: true,
  },
];

export const features: Feature[] = [
  {
    slug: "deploy-and-rollback",
    name: "Deploy & rollback",
    edition: "Light",
    line: "See what changes before a push, stop when the site moved, undo it after.",
    seoTitle: "WordPress Deploy and Rollback From Git, Without SSH",
    description:
      "Deploy a WordPress site's configuration and code from Git: see the diff, push to staging then production, stop on outside edits, and roll a push back.",
    heading: "Deploy a WordPress site from Git, and undo it.",
    lede: "Friday, 5 pm, the client says a page looks wrong. With Loopress you know what was pushed, what changed on the site since, and which command puts it back.",
    summary:
      "Loopress deploys the configuration and code of a WordPress site from a Git repository over the REST API, without SSH. lps diff shows what would change, lps push stops before overwriting an edit made on the site, and each push that changes something saves a snapshot that a rollback command can restore.",
    commands: [
      [
        "lps diff",
        "Compares your files with a site, or two sites with each other. Plugins have their own: `lps plugin status`.",
        `${DOCS}/workflow/#lps-diff`,
      ],
      [
        "lps push",
        "Sends everything in the right order: plugins first, pages after the templates they use.",
        `${DOCS}/workflow/#lps-push`,
      ],
      [
        "lps pull",
        "Brings the changes made on the site back into your files.",
        `${DOCS}/workflow/#lps-pull`,
      ],
      [
        "lps smoke",
        "Requests the home page and the pages you pushed, and fails on a server error or a hook that threw.",
        `${DOCS}/cli/smoke/`,
      ],
      [
        "lps hook rollback",
        "Undoes a push of hooks. Every resource has its own: `lps menu rollback`, `lps plugin rollback`...",
        `${DOCS}/rollback/`,
      ],
    ],
    sections: [
      {
        title: "See what will change first",
        body: "The diff covers configuration and code, so it stays short enough to read. It exits 0 in sync and 1 when something differs, which makes it a check for your CI.",
        code: `$ lps diff --env production
$ lps diff --env staging --against production
$ lps push --env production --dry-run`,
      },
      {
        title: "Staging, then production, from the same commit",
        body: "Push, look at staging, push the same files to production. A push sends the files of your working tree, so keep it clean in between. Production asks for a confirmation. What is already up to date is left alone.",
        code: `$ lps push --env staging
$ lps smoke --env staging
$ lps push --env production`,
      },
      {
        title: "Your client's edit is not overwritten by surprise",
        body: "When an item was edited on the site since you last pulled or pushed, and your push would replace it, the push names it and stops. In a terminal, it asks. Pull to keep the edit, or add `--overwrite` to replace it.",
        code: `$ lps push --env production
Changed on https://acme.com outside Loopress since this machine last
pulled or pushed, this push would overwrite: header-menu.`,
        note: "message shortened.",
      },
      {
        title: "Undo a push",
        body: "Each push that changes something saves what it replaced, on your machine and on the site. So you can roll back from another laptop or from CI, except for app builds and snapshots over 1 MB, kept on your machine only. Before restoring, the rollback checks whether the site changed again since.",
        code: `$ lps hook rollback --env production --list
$ lps hook rollback --env production`,
      },
      {
        title: "Deploy from GitHub Actions or GitLab",
        body: "Merging the pull request deploys. The job fails, instead of asking, when the push would overwrite an edit made on the site.",
        code: `# .github/workflows/deploy.yml
on:
  push:
    branches: [main]

jobs:
  deploy:
    runs-on: ubuntu-latest
    environment: production
    steps:
      - uses: actions/checkout@v4
      - uses: loopress/setup-ci/deploy@main
        with:
          env: production
          config: \${{ secrets.LOOPRESS_CONFIG }}`,
      },
      {
        title: "An AI agent works on staging, you push to production",
        body: "The MCP tools that change a site refuse production. In a shell with nobody at the terminal, `--yes` is refused too, outside a recognized CI. These stop a mistake, they are not a sandbox: an agent that can read your production credentials can use them. Keep those in CI.",
      },
    ],
    tabName: "Overview",
    tab: "Each resource you pushed: when, by which user and through which application password, and whether it is still in sync or changed on the site since. The last 50 pushes are kept.",
    limits: [
      "A rollback works one resource at a time. There is no command that undoes a whole `lps push` at once yet.",
      "Rolling back configuration, a page or a block restores what the push changed, but keeps what it created, such as a new post type: deleting it could hide content. The CLI lists what stays. Rolling back hooks, REST routes, templates, apps or plugins also removes what the push added, after listing it.",
      "A push is not atomic. If it fails halfway, what was already written stays, and the CLI tells you what and how to undo it.",
      "A snapshot is not a backup. It holds what one push replaced, never posts, orders or uploads, and the site keeps the last 10 per resource.",
      "The snapshot of an app build, or one over 1 MB, stays on the machine that pushed it. From another laptop or a fresh CI job, check out the previous commit and push again.",
      "`lps diff` leaves out plugin and theme versions and theme CSS. Check plugins with `lps plugin status`, themes with `lps theme status`.",
      "A template edited in the Site Editor keeps winning over your file: the push warns, it doesn't stop.",
      "A push doesn't empty your page cache: do it from the cache plugin or your host.",
    ],
    faq: [
      {
        q: "How do I push WordPress staging to live without overwriting the production database?",
        a: "Move the configuration and the code, not the database. With Loopress, your code is already in the repo, lps pull --env staging adds the settings changed on staging as files, you review and commit the diff, and lps push --env production sends both over the REST API. The posts, orders, users and media of production stay as they are.",
      },
      {
        q: "How do I see what a client changed in wp-admin?",
        a: "Run lps diff --env production. Loopress compares the configuration and code in your Git repo with the live site, and names each item that differs. It shows what changed, not who changed it: for that, add an activity log plugin.",
      },
      {
        q: "How do I roll back a WordPress deploy?",
        a: "Run the rollback command of what you pushed, for example lps hook rollback --env production. It restores the state saved just before the last push. Add --list to see older snapshots and --to to pick one.",
      },
      {
        q: "Will a deploy erase what my client changed in wp-admin?",
        a: "Not silently. The push stops when it would replace an item edited on the site since your last pull or push, and names it. Items that exist only on the site are left alone, except hooks, REST routes, PHP libraries and the files of the Loopress child theme, which mirror your repo, and plugins you removed from loopress.json. The push lists what it deletes.",
      },
      {
        q: "Does it copy the database?",
        a: "No. Posts, orders, users and media are not deployed. To move a whole site, database included, use a migration tool such as WP Migrate or WP Staging.",
      },
      {
        q: "Can I do it with Git revert?",
        a: "Yes, and for a lasting fix you should: revert the commit and push again. A rollback is for the first minute, when you want the site back before you look for the cause.",
      },
      {
        q: "Do I need SSH, or a special host?",
        a: "No. The CLI talks to the WordPress REST API over HTTPS, with an Application Password. The host needs WordPress 6.2 or later, PHP 8.2 or later and the REST API. Installing plugins or Composer packages also needs a host that lets WordPress write files.",
      },
    ],
    guides: [
      ["Undo a WordPress deploy", `${DOCS}/blog/undo-a-wordpress-deploy/`],
      ["Rollback and snapshots, in detail", `${DOCS}/rollback/`],
      ["Deploy from GitHub Actions", `${DOCS}/ci/github-actions/`],
      ["Detect configuration drift in CI", `${DOCS}/ci/drift-detection/`],
      ["WP Migrate and Loopress compared", "/vs/wp-migrate"],
      ["WP Staging and Loopress compared", "/vs/wp-staging"],
    ],
  },
  {
    slug: "config",
    name: "Config",
    edition: "Light",
    line: "Field groups, menus, forms, options, roles and post types, as JSON files.",
    seoTitle: "WordPress Configuration in Git: ACF, Menus, Options, Roles",
    description:
      "Keep a WordPress site's ACF field groups, menus, forms, options, roles and post types as JSON files in Git. Review them in a PR, push them to any site.",
    heading: "WordPress configuration in Git: ACF, menus, options, roles.",
    summary:
      "Loopress turns the configuration of a WordPress site into JSON files. You pull it from the site, commit it, review the diff in a pull request and push it to staging or production over the REST API. Posts, orders, users and media are never part of a push. It works with both editions of the plugin.",
    lede: "Field groups, menus and options live in the database, where nobody sees them change. Loopress writes them as JSON files in your repo and pushes them to every environment.",
    resources: [
      {
        what: "ACF",
        files: "acf/",
        command: "lps acf",
        detail:
          "Field groups, post types, taxonomies and options pages, in ACF's own export format.",
        href: `${DOCS}/acf/`,
      },
      {
        what: "Forms",
        files: "forms/",
        command: "lps form",
        detail: "WPForms forms. Notification recipients are never changed unless you ask.",
        href: `${DOCS}/forms/`,
      },
      {
        what: "Menus",
        files: "menus/",
        command: "lps menu",
        detail: "Items, nesting and theme locations.",
        href: `${DOCS}/menus/`,
      },
      {
        what: "Custom post types",
        files: "cpt/",
        command: "lps cpt",
        detail: "The arguments of `register_post_type()`, without a plugin like CPT UI.",
        href: `${DOCS}/custom-post-types/`,
      },
      {
        what: "Taxonomies",
        files: "taxonomies/",
        command: "lps taxonomy",
        detail: "The taxonomy and the post types it attaches to. Terms stay on the site.",
        href: `${DOCS}/taxonomies/`,
      },
      {
        what: "Post meta keys",
        files: "meta/",
        command: "lps meta",
        detail: "Name, type, default value and REST visibility. Values stay on the site.",
        href: `${DOCS}/post-meta/`,
      },
      {
        what: "Roles",
        files: "roles/",
        command: "lps role",
        detail: "Custom roles, and extra capabilities for the built-in ones.",
        href: `${DOCS}/roles/`,
      },
      {
        what: "Options",
        files: "options/",
        command: "lps option",
        detail: "The rows of `wp_options` you pick, one by one.",
        href: `${DOCS}/options/`,
      },
      {
        what: "Block theme styles",
        files: "theme/",
        command: "lps theme style",
        detail: "Global Styles: the colors, typography and spacing set in the Site Editor.",
        href: `${DOCS}/themes/`,
      },
    ],
    sections: [
      {
        title: "Pull, commit, push",
        body: "Build a field group in wp-admin if that's where you like to work, then pull it. It is a file from now on, with a diff and a history.",
        code: `$ lps acf pull --env staging
$ git add acf/ && git commit -m "feat: add pricing field group"
$ lps acf push --env production`,
      },
      {
        title: "Or start from the file",
        body: "Post types, taxonomies, meta keys and roles can be declared straight in the repo. The files are data, never PHP.",
        code: `// roles/client-editor.json
{
  "name": "Client editor",
  "capabilities": {
    "read": true,
    "edit_pages": true,
    "publish_pages": true
  }
}`,
        note: "same role on local, staging and production.",
      },
      {
        title: "Made for sites whose IDs differ",
        body: "A menu item points to its page by slug, not by ID, and the push finds that page again on each environment. If the page isn't there, the push fails and says so instead of guessing.",
      },
      {
        title: "Only the options you pick",
        body: "No option is tracked until you add it. `siteurl`, `home` and a few others are read-only by default, so a push can't point production at staging.",
        code: `$ lps option list --no-core
$ lps option add wpseo_titles
$ lps option push --env staging`,
      },
    ],
    tab: "Everything Loopress pushes and pulls on this site, read-only, each with the command that pulls it. For post types and taxonomies, it also says where each one comes from.",
    limits: [
      "Forms means WPForms, other form plugins aren't supported yet.",
      "ACF needs version 6.1 or later, ACF PRO or Secure Custom Fields. Options pages must be registered with `acf_add_options_page()`.",
      "Block theme styles need a block theme, and are tracked once you pull them.",
      "Options that decide who can do what, like `default_role`, can't be pushed.",
      "Which users have a role is content: it stays on the site.",
    ],
    faq: [
      {
        q: "Can I version ACF field groups in Git?",
        a: "Yes. lps acf pull writes each field group, post type, taxonomy and options page as a JSON file, in ACF's own export format. lps acf push sends them to another environment. It needs ACF 6.1 or later, ACF PRO or the free Secure Custom Fields.",
      },
      {
        q: "How do I move ACF field groups from staging to production?",
        a: "Run lps acf pull --env staging, commit the JSON files, then run lps acf push --env production. Loopress saves the field groups in the production database over the REST API: no SSH, and no Sync button to click in wp-admin. The values editors typed in the fields stay on each site.",
      },
      {
        q: "What happens if the client changed the setting on the site?",
        a: "The push stops when it would overwrite something changed on the site since you last pulled or pushed, and names it. You pull to keep the client's change, or push with --overwrite to replace it.",
      },
      {
        q: "How do I move menus from staging to production?",
        a: "Run lps menu pull --env staging, commit, then lps menu push --env production. Items point to pages by slug, so different page IDs on the two sites are not a problem. A page that doesn't exist on the target makes the push fail.",
      },
      {
        q: "Can I copy plugin settings between environments?",
        a: "Yes, when the plugin stores them as options. lps option list --plugin woocommerce lists the likely ones, and you add those you want. For an option that holds a page ID, declare it in the file's refs and Loopress finds the right page on each site.",
      },
      {
        q: "Do I still need a plugin like CPT UI?",
        a: "No. A file in cpt/ holds the arguments of register_post_type() and the Loopress plugin registers it. The post type stops being registered if you remove Loopress, but its posts stay in the database.",
      },
      {
        q: "Can I undo a configuration push?",
        a: "Yes. A push saves a snapshot of what it replaces, and each resource has its rollback command, for example lps menu rollback. It restores what the push changed and keeps what it created, a new field group for example. A snapshot is not a backup: keep your backups.",
      },
    ],
    guides: [
      ["ACF Local JSON and Loopress compared", "/vs/acf-local-json"],
      ["The pull, diff, push workflow", `${DOCS}/workflow/`],
      [
        "Deploy to a CMS that editors also edit",
        `${DOCS}/blog/deploying-to-a-cms-editors-also-edit/`,
      ],
      ["Configuration drift, explained", `${DOCS}/blog/wordpress-config-drift-detection/`],
      ["Detect configuration drift in CI", `${DOCS}/ci/drift-detection/`],
      ["Loopress Light, the WordPress.org edition", "/light"],
    ],
  },
  {
    slug: "code",
    name: "Code",
    edition: "Full",
    line: "Hooks, REST routes, blocks, apps, pages and templates, deployed from your repo.",
    seoTitle: "Deploy WordPress Hooks, REST Routes and Blocks From Git",
    description:
      "Write WordPress hooks, REST routes, dynamic blocks and apps as plain files in Git, then deploy them without SSH. A hook that throws doesn't break the page.",
    heading: "Deploy WordPress hooks, REST routes and blocks from Git.",
    summary:
      "Loopress deploys the custom code of a WordPress site from a Git repository, without SSH, FTP or a custom plugin. Hooks and REST routes are plain PHP classes, blocks and apps are folders. A PHP syntax error is refused at push, and an exception in a hook is caught instead of breaking the page.",
    lede: "Your code leaves functions.php: one class per file for hooks and REST routes, one folder per block or app. Reviewed in a PR, then pushed over the REST API, without SSH or FTP.",
    resources: [
      {
        what: "Hooks",
        files: "hooks/",
        command: "lps hook",
        detail: "Actions, filters and cron jobs, one PHP class per file.",
        href: `${DOCS}/hooks/`,
      },
      {
        what: "REST routes",
        files: "routes/",
        command: "lps route",
        detail: "Custom endpoints, one file per route, closed by default.",
        href: `${DOCS}/routes/`,
      },
      {
        what: "Dynamic blocks",
        files: "blocks/",
        command: "lps block",
        detail: "`block.json` and `render.php`, with their own CSS and JS.",
        href: `${DOCS}/dynamic-blocks/`,
      },
      {
        what: "Single-page apps",
        files: "apps/",
        command: "lps app",
        detail: "A Vue, React or Svelte build, mounted with a shortcode.",
        href: `${DOCS}/apps/`,
      },
      {
        what: "Pages",
        files: "pages/",
        command: "lps page",
        detail: "Pages written in HTML, shown inside your theme.",
        href: `${DOCS}/pages/`,
      },
      {
        what: "Block patterns",
        files: "patterns/",
        command: "lps pattern",
        detail: "Reusable markup. Update it once, every page that references it follows.",
        href: `${DOCS}/block-patterns/`,
      },
      {
        what: "Templates, parts and theme CSS",
        files: "theme/",
        command: "lps theme child",
        detail: "Pushed as a child theme of your block theme, so the parent keeps its updates.",
        href: `${DOCS}/themes/`,
      },
    ],
    sections: [
      {
        title: "A hook is a method",
        body: "The attribute says which action or filter it runs on. No `add_filter` call to keep in sync.",
        code: `<?php
// hooks/vat-notice.php

declare(strict_types=1);

use Loopress\\Hooks\\Attribute\\Filter;

class VatNotice
{
    #[Filter('woocommerce_get_price_html')]
    public function notice(string $html): string
    {
        return $html . ' <small>incl. VAT</small>';
    }
}`,
      },
      {
        title: "A route is a file",
        body: "The file path is the URL, the method name is the HTTP verb. Only administrators can call it until you open it.",
        code: `<?php
// routes/hello-world.php

declare(strict_types=1);

class HelloWorld
{
    public function get(): array
    {
        return ['message' => 'Hello, world!'];
    }
}`,
        note: "answers at /wp-json/loopress-api/v1/hello-world.",
      },
      {
        title: "Front-end apps, in any page",
        body: "`lps app push` runs your app's build script and uploads the result. A shortcode mounts it where you want.",
        code: `$ lps app push search

[loopress_app name="search"]`,
      },
    ],
    failures: true,
    tab: "The routes, hooks, apps, pages, patterns, templates and blocks on this site, read-only, with the next run of each cron job and the errors of each block.",
    limits: [
      "Fatal errors that are not exceptions, like memory exhaustion or a method declared twice, still stop the request. Test on staging first.",
      "A filter that restricts access must fail closed: add `onError: 'throw'` to it. The push warns when you forget on five common hooks, such as `user_has_cap` and `authenticate`.",
      "Templates, parts and theme CSS need a block theme, and show once the Loopress child theme is active (`lps theme activate`).",
      "Blocks are rendered in PHP. Static blocks and custom editor screens aren't supported.",
    ],
    faq: [
      {
        q: "How do I deploy WordPress code without SSH?",
        a: "Install the Loopress CLI, connect the site with lps project config, then run lps push. The files go over HTTPS through the WordPress REST API, with an Application Password. The host only needs WordPress 6.2 or later, PHP 8.2 or later and the REST API.",
      },
      {
        q: "Does it replace functions.php or a custom plugin?",
        a: "For most site-specific code, yes. Actions, filters and cron jobs go in hooks/, endpoints in routes/, server-rendered blocks in blocks/. Hooks and routes don't depend on the active theme, so changing theme doesn't lose them.",
      },
      {
        q: "How do I get code snippets out of the WordPress database and into Git?",
        a: "With Loopress Full, lps snippet pull writes each snippet of Code Snippets or WPCode as a file you commit. To stop depending on the snippet plugin, move the code to a PHP class in hooks/, push it with lps hook push, then delete the snippet so it doesn't run twice.",
      },
      {
        q: "Are the REST routes public?",
        a: "No. Only administrators can call a route until you open it, with the Permission attribute or a permission() method. A permission check that throws denies the request.",
      },
      {
        q: "Can a bad push take the site down?",
        a: "It is much less likely, not impossible. Syntax errors are refused and exceptions are caught, but fatal errors that are not exceptions, like memory exhaustion, still stop the request. Push to staging first.",
      },
      {
        q: "How do I undo a deploy?",
        a: "Run the rollback command of the resource, for example lps hook rollback --env production. It restores the snapshot saved before the last push, after checking that nobody changed the code on the site since. A hook file that push added is removed, a block or a page it added stays.",
      },
      {
        q: "Do I need a build step?",
        a: "Not for PHP, blocks or pages: files are sent as they are. Apps keep their own build, and lps app push runs the build script of their package.json.",
      },
    ],
    guides: [
      ["WordPress hooks in Git", `${DOCS}/blog/wordpress-hooks-in-git/`],
      [
        "A custom endpoint without writing a plugin",
        `${DOCS}/blog/custom-wordpress-endpoint-without-writing-a-plugin/`,
      ],
      ["Embed a React app with a shortcode", `${DOCS}/blog/embed-react-app-wordpress-shortcode/`],
      ["Undo a WordPress deploy", `${DOCS}/blog/undo-a-wordpress-deploy/`],
      ["Deploy from GitHub Actions", `${DOCS}/ci/github-actions/`],
      ["Code Snippets, WPCode and Loopress compared", "/vs/code-snippets"],
      ["Safe by default", `${DOCS}/safety/`],
      ["Cookbook, ready-made recipes", `${DOCS}/cookbook/`],
    ],
  },
  {
    slug: "dependencies",
    name: "Dependencies",
    edition: "Full",
    line: "Plugins, themes and Composer packages, pinned and installed without SSH.",
    seoTitle: "Pin WordPress Plugin, Theme and PHP Library Versions in Git",
    description:
      "Pin WordPress plugin and theme versions in Git, add Composer packages, and install the same set on every environment. No SSH needed, audit included.",
    heading: "WordPress plugins, themes and Composer packages, pinned in Git.",
    summary:
      "Loopress pins the WordPress.org plugins and themes of a site in loopress.json, in Git, and lists its PHP libraries in composer.json. A push from your terminal or CI installs them by running Composer inside WordPress, so the server needs neither SSH nor WP-CLI. On a production site, wp-admin only shows the Composer packages.",
    lede: "Staging and production drift apart one click on Update at a time. Put the versions in your repo, and an update becomes a diff you review.",
    resources: [
      {
        what: "Plugins",
        files: "loopress.json",
        command: "lps plugin",
        detail: "WordPress.org plugins: version, and active or not.",
        href: `${DOCS}/plugins/`,
      },
      {
        what: "Themes",
        files: "loopress.json",
        command: "lps theme version",
        detail: "WordPress.org themes. A push never switches the active theme.",
        href: `${DOCS}/themes/`,
      },
      {
        what: "PHP libraries",
        files: "composer.json",
        command: "lps composer",
        detail:
          "Packagist packages for your hooks, routes and blocks. Exact versions in the file, resolved by the site.",
        href: `${DOCS}/composer/`,
      },
    ],
    sections: [
      {
        title: "An update is a one-line diff",
        body: "Bump the version in the repo and review it. Nothing changes on a site until you push.",
        code: `$ lps plugin update --minor
$ git diff loopress.json
-    "woocommerce": "9.4.2",
+    "woocommerce": "9.5.0",
$ lps plugin push --env staging`,
      },
      {
        title: "Know what is out of line",
        body: "Status compares a site with your pins. Audit checks the pinned versions against the wpvulnerability.net database. Status exits non-zero when a pinned plugin differs, audit when a pinned version is vulnerable, so both work in CI.",
        code: `$ lps plugin status --env production
$ lps plugin audit`,
      },
      {
        title: "Composer packages in your hooks and routes",
        body: "Require a library, push, use it. The autoloader is already registered.",
        code: `$ lps composer push --env staging`,
        note: "a PDF renderer, a QR code generator, a CSV parser...",
      },
    ],
    tab: "Your Composer packages, with the platform problems and security advisories found. Read-only on staging and production, where packages change from your repo. On a local or development site, you can also search, install and remove them there.",
    limits: [
      "WordPress.org plugins only: premium plugins can't be installed or pinned.",
      "A downgrade puts the old files back, not the database: migrations are not undone.",
      "Only exact versions are reproducible, `latest` is resolved again at each push.",
      "The site resolves `composer.json` itself and never installs from your `composer.lock`: the packages your libraries depend on can land on other versions. The push lists the differences.",
      "When `DISALLOW_FILE_MODS` is on, nothing can be installed: some managed hosts set it.",
      "Theme versions have their own push, `lps theme push`: `lps push` leaves them out.",
      "Multisite plugin pinning isn't supported yet.",
    ],
    faq: [
      {
        q: "Can I use Composer with WordPress without SSH?",
        a: "Yes. Loopress Full runs Composer from PHP, inside WordPress. You run lps composer push from your terminal or CI, the site resolves and installs the packages in wp-content/loopress, and the autoloader is registered for your hooks and routes. It is not done from the wp-admin of a production site, where packages are read-only.",
      },
      {
        q: "What goes in loopress.json and what goes in composer.json?",
        a: "loopress.json holds what WordPress sees: plugins, themes and whether each plugin is active. composer.json holds the PHP libraries your own code uses. A plugin listed in composer.json is refused.",
      },
      {
        q: "Does it work with premium plugins?",
        a: "No. Loopress installs plugins from WordPress.org only. Premium plugins like ACF PRO or Gravity Forms stay on the site, untouched, and lps plugin status lists them as untracked.",
      },
      {
        q: "Will a push remove plugins I didn't list?",
        a: "No. A plugin the project never tracked stays installed and active, unless you pass --prune, which deactivates it. A plugin you remove from loopress.json is uninstalled on the next push, after a confirmation.",
      },
      {
        q: "Can I roll back a plugin update?",
        a: "Yes for the files, with lps plugin rollback. The database migrations the newer version ran are not undone, so a downgrade needs --force. Read the plugin's changelog first.",
      },
      {
        q: "How do I know when an update is available?",
        a: "lps plugin outdated compares your pins with WordPress.org and exits non-zero when one is behind. A GitHub Actions workflow can open a pull request with the updates every week.",
      },
    ],
    guides: [
      ["Plugin updates as a weekly pull request", "/plugin-updates"],
      ["Bedrock and Loopress compared", "/vs/bedrock"],
      ["A lockfile for plugin versions", `${DOCS}/blog/wordpress-plugin-versions-lockfile/`],
      ["Composer without SSH", `${DOCS}/blog/wordpress-composer-without-ssh/`],
      [
        "Composer packages in a REST route",
        `${DOCS}/blog/composer-packages-wordpress-rest-api-route/`,
      ],
    ],
  },
  {
    slug: "performance",
    name: "Performance",
    edition: "Full",
    soon: true,
    line: "Which endpoint is slow, which of your files is behind it, and what threw an error.",
    seoTitle: "Find the Slow WordPress Hook, Route or Query (Coming Soon)",
    description:
      "Coming soon to Loopress Full: see which WordPress requests are slow or failing, and which of your hooks, routes, blocks or SQL queries is behind them.",
    heading: "Find the hook, route or query that slows WordPress down.",
    summary:
      "Request profiling is a coming feature of Loopress Full. It will time the hooks, REST routes and blocks Loopress runs on a WordPress site, count their SQL queries, and log each slow or failed request with the file behind it. The Performance tab in wp-admin will sum the log up.",
    lede: "Your host says a URL is slow, not why. Loopress will time the code it runs on your site and log the requests worth a look: slow, failed, or with an error.",
    sections: [
      {
        title: "From the slow URL to your code",
        body: "For each endpoint, you will see how many requests were slow or failed, and which route, hook or block took the time and the SQL queries.",
        code: `{
  "reasons": ["error", "slow", "exception"],
  "ms": 1240.6,
  "queries": 118,
  "status": 500,
  "code": [{
    "label": "route Catalog::get",
    "selfMs": 982.4,
    "selfQueries": 93
  }],
  "route": "/loopress-api/v1/catalog",
  "errors": [{
    "type": "TypeError",
    "file": "api/catalog.php",
    "line": 42
  }]
}`,
        note: "one logged request, shortened. on the site, routes/ is stored as api/.",
      },
      {
        title: "Errors a visitor never reports",
        body: "When a hook throws, Loopress catches it and the page still answers 200. The error will be logged anyway, with its type, its file and the line in your repo, but not its message, which can hold personal data. If the request is otherwise fine, it is logged at most once a minute per file.",
      },
      {
        title: "Repeated queries, slow APIs",
        body: "The tab will list the SQL queries that run again and again within one request, and the time spent calling each external host.",
      },
      {
        title: "Debug mode, for 15 minutes",
        body: "Debug mode will time every SQL query and name the code that ran it, then turn itself off.",
      },
      {
        title: "On by default, and yours to turn off",
        body: "Requests of 500 ms or more will be logged, plus a sample of the traffic: every request at first, then a smaller share when the log fills up in less than a day. You will change the threshold and the sample in the settings, or turn it all off. The log goes to files on your server, about 20 MB at most, never to the database.",
      },
    ],
    tab: "Once released: slow and failed requests per endpoint and per piece of code, the errors, the traffic that costs the most SQL queries, and the calls to other hosts.",
    limits: [
      "It will time the code Loopress runs, not every PHP function: it names the slow route or hook, not the slow line.",
      "Pages served from a cache never reach PHP, so they aren't counted.",
    ],
    faq: [
      {
        q: "When will it be available?",
        a: "It is built and will ship in a coming release of Loopress Full. There is no date yet. Releases are announced in the changelog.",
      },
      {
        q: "Does it replace Query Monitor?",
        a: "No, they answer different questions. Query Monitor details the request you are looking at. Loopress will watch every visitor's requests and log the slow and failed ones, so you see those that happen when you are not there. You will be able to run both, but debug mode is locked while Query Monitor records queries.",
      },
      {
        q: "Will profiling slow the site down?",
        a: "It is built to be light: logging a request adds no SQL query, and timing each query stays off outside debug mode. We have not published a benchmark. You can raise the threshold, sample fewer requests, or turn it off.",
      },
      {
        q: "Where is the data stored?",
        a: "It will be stored in files under wp-content/loopress/logs, on your server, about 20 MB at most. Only the settings are in the database.",
      },
      {
        q: "Does it time every plugin and theme?",
        a: "Not one by one. It will time the hooks, routes and blocks Loopress runs. What is left of the request is the time WordPress, the theme and the other plugins took. To time every PHP function, use a profiler such as SPX or Xdebug.",
      },
      {
        q: "Will it work with Loopress Light?",
        a: "Only in part. Both editions will send a Server-Timing header to administrators on REST responses, which the browser's developer tools show. The log and the Performance tab are for Loopress Full, which is free too.",
      },
    ],
    guides: [
      ["Logs: the lines behind the numbers", "/features/logs"],
      ["Code: the hooks and routes it times", "/features/code"],
      ["Changelog", "/changelog"],
      [
        "Halving autoloaded data by changing theme",
        `${DOCS}/blog/astra-to-twenty-twenty-five-performance/`,
      ],
    ],
  },
  {
    slug: "logs",
    name: "Logs",
    edition: "Full",
    soon: true,
    line: "The PHP log and the request logs, read in wp-admin.",
    seoTitle: "Read WordPress PHP Logs in wp-admin (Coming Soon)",
    description:
      "Coming soon to Loopress Full: read the end of your WordPress site's PHP log and request logs from wp-admin, newest first, with a filter and no SSH.",
    heading: "Read the WordPress PHP error log in wp-admin.",
    summary:
      "The Logs tab is a coming feature of Loopress Full. It will show the end of a WordPress site's PHP error log and of the Loopress request logs in wp-admin, newest first, with a filter. No SSH, FTP or hosting panel needed, and it is read-only.",
    lede: "Something broke, and the message is in a file on the server. Loopress will show the end of that file in wp-admin.",
    sections: [
      {
        title: "Two kinds of logs",
        body: "The tab will show the site's PHP log, with its error messages, and the request logs behind the Performance tab, one line per slow, failed or sampled request.",
      },
      {
        title: "Newest first, with a filter",
        body: "It will read the last 512 KB of each log, as written. Type a file name or an error to narrow it down.",
      },
      {
        title: "Read-only, administrators only",
        body: "On a multisite, only network administrators will be able to open it. The tab will have no button to edit, clear or delete a log.",
      },
      {
        title: "Careful with personal data",
        body: "In the request logs of the coming release, SQL values are replaced by `?`, the query string of each URL is dropped and error messages are left out. The PHP log is shown as PHP wrote it.",
      },
    ],
    tab: "Once released: the end of the log you pick, 300 lines at a time, and a box to filter it.",
    limits: [
      "Web server access logs are out of PHP's reach, so they aren't shown.",
      "URL paths are logged as they are: don't put a token or an email in one.",
      "If your server doesn't run PHP under `wp-content`, the request logs could be read by URL: deny that folder in its configuration.",
    ],
    faq: [
      {
        q: "When will it be available?",
        a: "It is built and will ship in a coming release of Loopress Full. There is no date yet. Releases are announced in the changelog.",
      },
      {
        q: "Where is the WordPress error log?",
        a: "With WP_DEBUG and WP_DEBUG_LOG both turned on in wp-config.php, WordPress writes PHP errors to wp-content/debug.log by default. Otherwise they go to the file set by PHP's error_log setting, which your host chooses. The coming Logs tab of Loopress Full will look in both places.",
      },
      {
        q: "What if the tab can't find the PHP log?",
        a: "It will leave that log out of its list. PHP must be allowed to read the file, and some hosts keep it where the site can't reach it, or send errors to a system log: then you still need the hosting panel.",
      },
      {
        q: "Will it show access logs?",
        a: "No. Web server access logs are outside what PHP can read. The request logs will cover part of that need: slow requests, failed ones and a sample of the traffic.",
      },
      {
        q: "Who will be able to read the logs?",
        a: "Administrators only, and network administrators only on a multisite.",
      },
      {
        q: "Can I clear or download a log from the tab?",
        a: "No, it will be read-only. The files stay where they are on the server.",
      },
    ],
    guides: [
      ["Performance: the logs, summed up", "/features/performance"],
      ["Code: what happens when a hook throws", "/features/code"],
      ["Changelog", "/changelog"],
    ],
  },
];
