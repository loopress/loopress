<?php

declare(strict_types=1);

namespace Loopress\Hooks\RestApi;

use Loopress\Hooks\Infrastructure\HookAttributeScanner;
use Loopress\Hooks\Infrastructure\HooksDirectory;
use Loopress\Hooks\Infrastructure\SecurityHooks;
use Loopress\Infrastructure\AbstractFilesController;
use Loopress\Infrastructure\Narrow;

/**
 * Management endpoint used by `lps hook push`/`pull`/`list`. Behaviour lives in
 * AbstractFilesController; registered under its own loopress/v1/hook-files route rather than
 * reusing api-files because a hooks/ file is pushed/pulled independently of api/, even though
 * both end up as one require()d PHP file with a class.
 */
final class HookFilesController extends AbstractFilesController
{
    private mixed $runtimeErrors = null;

    /** @psalm-api built by the DI container */
    public function __construct(private readonly HooksDirectory $directory) {}

    protected function directory(): HooksDirectory
    {
        return $this->directory;
    }

    /** @return non-falsy-string */
    protected function routePath(): string
    {
        return '/hook-files';
    }

    // Slash-separated lowercase kebab-case segments. No bracketed dynamic-segment alternative
    // like ApiFilesController's own pattern: a hook slug is never a URL path, so there's
    // nothing for a segment like '[order_id]' to mean here.
    /** @return non-empty-string */
    protected static function filenamePattern(): string
    {
        return '/^[a-z0-9-]+(?:\/[a-z0-9-]+)*\z/';
    }

    // A slug whose last segment is literally "index" would otherwise pass the pattern, write
    // successfully, and then vanish from every read: HooksDirectory::listSlugs() deliberately
    // excludes any file named index.php (the anti-listing guard it writes itself), matching on
    // the filename alone regardless of directory. Without this, push_file() would return 200
    // for a hook that then silently never loads and never appears in `lps hook list`/`pull`.
    public static function isValidFilename(mixed $value): bool
    {
        return parent::isValidFilename($value) && is_string($value) && !self::lastSegmentIsIndex($value);
    }

    private static function lastSegmentIsIndex(string $filename): bool
    {
        $segments = explode('/', $filename);
        return end($segments) === 'index';
    }

    // Unlike an API route's path (mechanically derived from the filename, see ApiFilesController),
    // a hook's name is an arbitrary attribute argument: the admin can't know what a file is
    // bound to just from its slug, so list it here for display (see HookAttributeScanner).
    /**
     * @param array<string, mixed> $entry
     * @return array<string, mixed>
     */
    protected function annotateEntry(array $entry, string $rawContent): array
    {
        $entry['hooks'] = array_map(
            static fn(array $binding): array => self::withNextRun($binding),
            HookAttributeScanner::bindingsIn($rawContent),
        );

        $warnings = SecurityHooks::warningsIn(Narrow::string($entry['filename'] ?? ''), $rawContent);
        if ($warnings !== []) {
            $entry['warnings'] = $warnings;
        }

        $runtimeError = $this->runtimeErrorFor($entry);
        if ($runtimeError !== null) {
            $entry['runtimeError'] = $runtimeError;
        }

        return $entry;
    }

    // The last error this file's callbacks threw while running (see HookLoader::
    // recordRuntimeError()), only while the file is still the version that threw it: a
    // re-pushed file has a new revision, so its old error is no longer reported.
    /**
     * @param array<string, mixed> $entry
     * @return array{type: string, method: string, message: string, at: string}|null
     */
    private function runtimeErrorFor(array $entry): ?array
    {
        $this->runtimeErrors ??= get_option(HooksDirectory::RUNTIME_ERRORS_OPTION, []);
        $stored = is_array($this->runtimeErrors) ? ($this->runtimeErrors[Narrow::string($entry['filename'] ?? '')] ?? null) : null;
        if (!is_array($stored) || ($stored['revision'] ?? null) !== ($entry['revision'] ?? null)) {
            return null;
        }

        return [
            'type'    => Narrow::string($stored['type'] ?? ''),
            'method'  => Narrow::string($stored['method'] ?? ''),
            'message' => Narrow::string($stored['message'] ?? ''),
            'at'      => gmdate('c', Narrow::int($stored['at'] ?? 0)),
        ];
    }

    // When a #[Cron] fires next, the one thing anyone asks about a cron. Only for crons naming
    // their hook: an omitted one is derived from the method name at boot (HookLoader), which the
    // source scanner doesn't report.
    // ponytail: derived-hook crons show no next run, return the method from HookAttributeScanner if asked for.
    /**
     * @param array{type: 'action'|'filter'|'cron', hook: ?string, recurrence: ?string} $binding
     * @return array{type: 'action'|'filter'|'cron', hook: ?string, recurrence: ?string, nextRun?: ?string}
     */
    private static function withNextRun(array $binding): array
    {
        if ($binding['type'] !== 'cron') {
            return $binding;
        }

        $timestamp = $binding['hook'] !== null ? wp_next_scheduled($binding['hook']) : false;
        $binding['nextRun'] = is_int($timestamp) ? gmdate('c', $timestamp) : null;

        return $binding;
    }
}
