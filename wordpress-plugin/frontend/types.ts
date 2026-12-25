export interface Package {
    name: string;
    version: string;
    constraint?: string;
    dev?: boolean;
}

export interface PackagistPackage {
    name: string;
    description?: string;
    downloads?: number;
}

export interface PackageVersion {
    version: string;
    php_compatible: boolean | null;
    php_constraint: string | null;
}

export interface DiagnosticsIssue {
    code: string;
    message: string;
}

export interface Diagnostics {
    php_version: string;
    platform_php: string | null;
    issues: DiagnosticsIssue[];
}

export interface AppsDiagnostics {
    issues: DiagnosticsIssue[];
}

export interface Settings {
    environment: string;
}

export interface SentryConsent {
    // null: the admin has never decided (including right after a reset), distinct from an
    // explicit opt-out (false).
    enabled: boolean | null;
}

export interface UsageStatsConsent {
    // null: never decided, same as SentryConsent.
    enabled: boolean | null;
}

export interface OutdatedPackage {
    name: string;
    version: string;
    latest: string;
}

export interface ComposerResult {
    message?: string;
    output?: string;
}

export interface AuditAdvisory {
    advisoryId: string;
    packageName: string;
    remoteId: string;
    title: string;
    link: string;
    cve: string | null;
    affectedVersions: string;
    reportedAt: string;
}

export interface AuditResult {
    advisories: Record<string, AuditAdvisory[]>;
    abandoned: Record<string, string | null>;
}

export interface ApiFile {
    filename: string;
    content: string;
    // Present when this file failed to load at the last boot (RouteLoader's tokenizer
    // discovery found the wrong number of classes, a name collision, a parse error...), absent
    // once it reloads clean, see RouteLoader::fail() / ApiDirectory::LOAD_ERRORS_OPTION.
    error?: string;
    // True when the route declares #[Permission(public: true)] on its class or a verb method:
    // it runs for anyone, with no authentication (see PermissionScanner, F1).
    public?: boolean;
}

export interface ApiNamespace {
    namespace: string;
}

// Mirrors HookAttributeScanner::bindingsIn() in the plugin: one #[Action]/#[Filter]/#[Cron]
// method found in the file's source. `hook` is null for a #[Cron] that omits it (HookLoader
// falls back to a name derived from the slug and method at boot time).
export interface HookBinding {
    type: 'action' | 'filter' | 'cron';
    hook: string | null;
    recurrence: string | null;
    // #[Cron] only: when it fires next (ISO 8601), null when not scheduled or when the hook name
    // is derived at boot rather than declared, see HookFilesController::withNextRun().
    nextRun?: string | null;
}

export interface HookFile {
    filename: string;
    content: string;
    // Present when this file failed to load at the last boot, see ApiFile's own `error`.
    error?: string;
    hooks: HookBinding[];
}

// Mirrors UpdateController::get_status() in the plugin.
export interface UpdateStatus {
    current_version: string;
    latest_version: string | null;
    update_available: boolean;
    release_url: string | null;
    // Minimum PHP of the latest release, null when unknown.
    requires_php: string | null;
    // A newer release exists, but this server's PHP is too old for it: not offered as an update.
    php_too_old: boolean;
}

// Mirrors AppsController::list_apps() in the plugin.
export interface RemoteApp {
    name: string;
    buildId: string | null;
    routing: string | null;
    deployedAt: string | null;
    fileCount: number;
    totalBytes: number;
    committed: boolean;
}

// Mirrors PushLog::record() / PushLog::summary() in the plugin.
export interface PushEntry {
    resource: string;
    label: string;
    at: string;
    user: string;
    appPassword: string | null;
}

export interface PushedResource {
    resource: string;
    label: string;
    command: string;
    lastPush: PushEntry;
    // true: changed outside the CLI since that push. null: Loopress can't tell for this resource.
    drift: boolean | null;
}

export interface PushSummary {
    entries: PushEntry[];
    resources: PushedResource[];
}

declare global {
    interface Window {
        loopressData: {
            apiUrl: string;
            nonce: string;
            autoloadError: string | null;
            phpVersion: string;
            // The next minimum PHP, the month its first release ships and the end of security
            // support of the PHP the site runs, formatted for the site's locale (PhpUpgradeBanner).
            nextPhp?: { version: string; from: string; securityEnd: string } | null;
            pluginVersion: string;
            // Running from the repo, not a release zip: pluginVersion is the stale committed header.
            sourceCheckout: boolean;
            // wp_get_environment_type(): local, development, staging or production.
            environment: string;
            // get_rest_url(), the site's REST root, to show full route URLs.
            restUrl: string;
            // home_url(), what `lps project config` asks for.
            siteUrl: string;
            // Full edition only (ComposerModule): false under DISALLOW_FILE_MODS, every Composer
            // route that writes files then refuses with a 403.
            fileModsAllowed?: boolean;
            // Full edition only: true only on a local or development site (and file mods allowed),
            // the only place require, remove, and repair answer.
            composerWritable?: boolean;
        };
    }
}

export interface SiteReportState {
    connected: boolean;
    // Masked (prefix and last 4 characters), never the token in clear.
    token: string | null;
    // home_url() when the token was saved. Differs from `url` on a site cloned from another
    // one's database, whose reports the console rejects.
    connectedUrl: string | null;
    url: string;
    // Why no errors are sent, null when they are, and why the console refused the last report of them.
    errorsOff: 'multisite' | 'profiling' | null;
    errorsProblem: string | null;
    // Only in the answer to a save: the first report reached the console, or the api was down.
    result?: 'connected' | 'unreachable';
}

// Mirrors PagesController's list in the plugin (`lps page list`), without the page HTML used here.
export interface PushedPage {
    slug: string;
    title: string;
    status: 'draft' | 'publish';
    link: string;
}

// Mirrors DeclaredTypesController::list_registered() for patterns (`lps pattern list`).
export interface RegisteredPattern {
    slug: string;
    label: string;
    managed: boolean;
    conflict: boolean;
}

// Mirrors ChildThemeController's GET in the plugin (`lps theme child list`).
export interface ChildTheme {
    exists: boolean;
    active: boolean;
    stylesheet: string;
    templates: Array<{ slug: string }>;
    parts: Array<{ slug: string }>;
    // Templates and parts edited in the Site Editor: their database copy wins over the pushed file.
    customized: string[];
}

// Mirrors BlockFilesController's list in the plugin (`lps block list`).
export interface PushedBlock {
    slug: string;
    files: Record<string, string>;
    error?: string;
    runtimeError?: { at: string; message: string };
}

// Mirrors SnippetData::toArray() in the plugin (`lps snippet list`).
export interface PushedSnippet {
    id: number;
    name: string;
    type?: string;
    active: boolean;
}
