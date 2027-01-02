<?php

declare(strict_types=1);

namespace Loopress\Shared;

use Loopress\Shared\RestApi\MapsServiceExceptions;
use Loopress\Shared\RestApi\RequiresCodeCapability;
use Loopress\Shared\RestApi\RequiresManageOptionsCapability;
use WP_REST_Request;
use WP_REST_Response;

// phpcs:disable WordPress.Security.EscapeOutput.ExceptionNotEscaped -- JSON for the CLI, never HTML: esc_html() would print &quot; (see phpcs.xml.dist).

/**
 * Management endpoint behind `lps <resource> push`/`pull`/`list`: GET lists every file under
 * an AbstractFilesDirectory with its guard stripped, PUT validates and writes one file,
 * POST /batch stages a whole push and swaps it in at once, DELETE removes one file.
 * Concrete subclasses pick only the route path and the filename pattern; the 'api'/'hooks'
 * label and the load-errors option come from the injected directory.
 *
 * Every check throws InvalidRequestException (400), StaleRevisionException (412) or
 * TooLargeException (413), turned into a JSON error by mapServiceExceptions(); any other
 * \RuntimeException (a failed write, the lock) is a 500.
 * @psalm-api
 */
abstract class AbstractFilesController
{
    use MapsServiceExceptions;
    use RequiresCodeCapability;
    use RequiresManageOptionsCapability;

    // Typed to its concrete subclass by each controller so PHP-DI autowires the right one.
    abstract protected function directory(): AbstractFilesDirectory;

    /**
     * The path passed to register_rest_route() under loopress/v1, e.g. '/api-files'.
     *
     * @return non-falsy-string
     */
    abstract protected function routePath(): string;

    // A slash-separated path of segments, no '.' anywhere (no traversal), extension never taken
    // from the client. A method rather than a const so a subclass can't omit it.
    /** @return non-empty-string a PCRE pattern for preg_match() */
    abstract protected static function filenamePattern(): string;

    // 'api', 'hooks', ...: the prefix in "already declared by <label>/<slug>.php" messages.
    private function label(): string
    {
        return $this->directory()->subdir();
    }

    public function register_routes(): void
    {
        // filename is a body (or query) arg, never a URL path segment: a nested slug contains
        // '/' and '[]', and percent-encoded slashes in a path depend on the server (Apache
        // rejects %2F by default).
        register_rest_route('loopress/v1', $this->routePath(), [
            [
                'methods'             => 'GET',
                'callback'            => [$this, 'list_files'],
                'permission_callback' => $this->permissionCallback(),
            ],
            [
                'methods'             => 'PUT',
                'callback'            => [$this, 'push_file'],
                'permission_callback' => $this->codePermissionCallback(),
                'args'                => [
                    'filename' => [
                        'required'          => true,
                        'validate_callback' => static::isValidFilename(...),
                    ],
                    // 'type' is documentation only: no validate_callback, push_file() checks it.
                    'content' => [
                        'required' => true,
                        'type'     => 'string',
                    ],
                    // Optimistic concurrency: the write is refused with a 412 unless it still
                    // matches the file's current revision.
                    'expectedRevision' => [
                        'required' => false,
                        'type'     => 'string',
                    ],
                ],
            ],
            [
                'methods'             => 'DELETE',
                'callback'            => [$this, 'delete_file'],
                'permission_callback' => $this->codePermissionCallback(),
                'args'                => [
                    // In the query string: a DELETE has no body in every HTTP stack.
                    'filename' => [
                        'required'          => true,
                        'validate_callback' => static::isValidFilename(...),
                    ],
                ],
            ],
        ]);

        register_rest_route('loopress/v1', $this->routePath() . '/batch', [
            [
                'methods'             => 'POST',
                'callback'            => [$this, 'push_batch'],
                'permission_callback' => $this->codePermissionCallback(),
                'args'                => [
                    // Neither is required on its own: a prune-only batch sends an empty 'files'.
                    'files' => [
                        'required' => false,
                        'type'     => 'array',
                    ],
                    'prune' => [
                        'required' => false,
                        'type'     => 'array',
                    ],
                ],
            ],
        ]);
    }

    // static:: so a subclass overriding this or filenamePattern() (see HookFilesController) is
    // honoured from register_routes() too.
    public static function isValidFilename(mixed $value): bool
    {
        return is_string($value) && preg_match(static::filenamePattern(), $value) === 1;
    }

    /**
     * The `loopress_notifications` entries for the files that failed to load at boot, the same
     * errors the Code tab lists.
     *
     * @param array<array-key, mixed> $items What the other features added to the filter.
     * @param string $kind What the files are, as the message names them (REST route, Hook).
     * @param string $fix The CLI command that redeploys them once fixed in the repo.
     * @return array<array-key, mixed>
     */
    public function addLoadErrorNotifications(array $items, string $kind, string $fix): array
    {
        $files = $this->list_files()->get_data();
        foreach (is_array($files) ? $files : [] as $file) {
            if (is_array($file) && isset($file['error'], $file['filename']) && is_string($file['filename'])) {
                $items[] = [
                    'id'     => 'load-error-' . $this->routePath() . '-' . $file['filename'],
                    'status' => 'error',
                    /* translators: 1: the kind of file (REST route, Hook), 2: its file name without extension. */
                    'label'  => sprintf(__('%1$s %2$s.php failed to load', 'loopress'), $kind, $file['filename']),
                    'fix'    => $fix,
                ];
            }
        }

        return $items;
    }

    public function list_files(): WP_REST_Response
    {
        // Rewritten in full by the loader at every boot: an entry is the last boot's failure.
        $loadErrors = get_option($this->directory()->loadErrorsOption(), []);
        $loadErrors = is_array($loadErrors) ? $loadErrors : [];

        $maxBytes = $this->directory()->maxFileBytes();
        $files    = [];
        foreach ($this->directory()->listSlugs() as $slug) {
            $size = $this->directory()->fileSize($slug);
            if ($size !== null && $size > $maxBytes) {
                // Same file the loader skips: don't read it back either, and surface why.
                $files[] = ['filename' => $slug, 'error' => "file is {$size} bytes, over the {$maxBytes} byte limit"];
                continue;
            }

            $content = $this->directory()->read($slug);
            if ($content === null) {
                continue;
            }

            $unguarded = FileWriter::stripGuard($content);
            $file      = ['filename' => $slug, 'content' => $unguarded, 'revision' => $this->revisionOf($unguarded)];
            if (isset($loadErrors[$slug]) && is_string($loadErrors[$slug])) {
                $file['error'] = $loadErrors[$slug];
            }

            $files[] = $this->annotateEntry($file, $content);
        }

        return new WP_REST_Response($files, 200);
    }

    // Hook for a subclass to add fields to a list entry or a push response, read from the
    // file's source (never by executing it). See ApiFilesController, which flags an open route.
    /**
     * @param array<string, mixed> $entry
     * @return array<string, mixed>
     */
    protected function annotateEntry(array $entry, string $rawContent): array // phpcs:ignore Generic.CodeAnalysis.UnusedFunctionParameter -- $rawContent is the seam subclasses read
    {
        return $entry;
    }

    public function push_file(WP_REST_Request $request): WP_REST_Response
    {
        $filename = Narrow::string($request->get_param('filename'));
        $content  = Narrow::string($request->get_param('content'));

        // Also enforced by the validate_callback, but checked here on the raw value so the path
        // that reaches the filesystem is visibly tied to the pattern (static analysis).
        if (!static::isValidFilename($filename)) {
            return new WP_REST_Response(['error' => 'Invalid filename'], 400);
        }

        return $this->mapServiceExceptions(function () use ($request, $filename, $content): WP_REST_Response {
            // A malformed expectedRevision must fail, never count as absent: that would
            // silently drop the precondition.
            $expectedRevision = $request->get_param('expectedRevision');
            if ($expectedRevision !== null && !is_string($expectedRevision)) {
                throw new InvalidRequestException('If present, "expectedRevision" must be a string.');
            }

            // Under the lock: the revision check and the write must not interleave with a batch.
            $entry = $this->directory()->exclusively(
                fn (): array => $this->validateAndWrite($filename, $content, $expectedRevision, staged: false),
            );

            return new WP_REST_Response($this->annotateEntry($entry, $content), 200);
        });
    }

    // Stages every file of a `lps <resource> push` run, then swaps the whole set in with one
    // directory rename(). Any failure aborts the batch and leaves the live directory untouched,
    // so a site never mixes old and new files.
    public function push_batch(WP_REST_Request $request): WP_REST_Response
    {
        return $this->mapServiceExceptions(function () use ($request): WP_REST_Response {
            $files = $request->get_param('files') ?? [];
            if (!is_array($files)) {
                throw new InvalidRequestException('If present, "files" must be an array.');
            }

            $prune = $request->get_param('prune') ?? [];
            if (!is_array($prune)) {
                throw new InvalidRequestException('If present, "prune" must be an array of filenames.');
            }

            if ($files === [] && $prune === []) {
                throw new InvalidRequestException('At least one file to push or a filename to prune is required.');
            }

            $this->assertNoOverlap($files, $prune);

            // The whole begin/stage/commit sequence holds the lock (see exclusively()).
            return new WP_REST_Response($this->directory()->exclusively(fn (): array => $this->runBatch($files, $prune)), 200);
        });
    }

    /**
     * A filename both pushed and pruned would be reported under both: refuse the ambiguity.
     *
     * @param array<mixed> $files
     * @param array<mixed> $prune
     */
    private function assertNoOverlap(array $files, array $prune): void
    {
        $pushedFilenames = [];
        foreach ($files as $file) {
            $filename = is_array($file) ? ($file['filename'] ?? null) : null;
            if (is_string($filename)) {
                $pushedFilenames[] = $filename;
            }
        }

        $overlap = array_values(array_intersect($pushedFilenames, array_filter($prune, 'is_string')));
        if ($overlap !== []) {
            throw new InvalidRequestException('Cannot push and prune the same filename in one batch: ' . implode(', ', $overlap));
        }
    }

    /**
     * @param array<mixed> $files
     * @param array<mixed> $prune
     * @return array{files: list<array<string, mixed>>, pruned: list<string>}
     */
    private function runBatch(array $files, array $prune): array
    {
        $this->directory()->beginBatch();

        try {
            // Prunes first, so collision checks run against the batch's final file set:
            // replacing orders.php with orders/index.php must not collide with what it removes.
            $pruned = [];
            foreach ($prune as $filename) {
                if (!is_string($filename) || !static::isValidFilename($filename)) {
                    $shown = is_string($filename) ? $filename : get_debug_type($filename);
                    throw new InvalidRequestException("Invalid filename to prune: {$shown}");
                }

                $this->directory()->stageDelete($filename);
                $pruned[] = $filename;
            }

            $pushed = [];
            foreach ($files as $file) {
                $pushed[] = $this->stageBatchFile($file);
            }

            $this->assertWithinTotalBudget();
            $this->directory()->commitBatch();
        } catch (\Throwable $e) {
            $this->directory()->abortBatch();
            throw $e;
        }

        $this->clearLoadErrorsFor($pruned);

        return ['files' => $pushed, 'pruned' => $pruned];
    }

    // The loader skips files past the total budget at boot, so a batch ending over it is refused.
    private function assertWithinTotalBudget(): void
    {
        $total = 0;
        foreach ($this->directory()->listStagedSlugs() as $slug) {
            $total += $this->directory()->stagedFileSize($slug) ?? 0;
        }

        $budget = $this->directory()->maxTotalBytes();
        if ($total > $budget) {
            throw new TooLargeException(sprintf(
                'The resulting %s directory would be %d bytes, over the %d byte total budget. Prune or shrink files, or raise the loopress_max_files_total_bytes filter.',
                $this->label(),
                $total,
                $budget,
            ));
        }
    }

    // One entry of push_batch()'s 'files', validated like push_file() but against the staged
    // batch: a sibling staged earlier in this batch is seen with its new content.
    /** @return array<string, mixed> */
    private function stageBatchFile(mixed $file): array
    {
        $file     = is_array($file) ? $file : [];
        $filename = $file['filename'] ?? null;
        $content  = $file['content'] ?? null;
        if (!is_string($filename) || !is_string($content)) {
            throw new InvalidRequestException('Each file needs a string "filename" and "content".');
        }

        if (!static::isValidFilename($filename)) {
            throw new InvalidRequestException("Invalid filename: {$filename}");
        }

        $expectedRevision = $file['expectedRevision'] ?? null;
        if ($expectedRevision !== null && !is_string($expectedRevision)) {
            throw new InvalidRequestException("\"{$filename}\": if present, \"expectedRevision\" must be a string.");
        }

        return $this->annotateEntry($this->validateAndWrite($filename, $content, $expectedRevision, staged: true), $content);
    }

    // The one place every push check runs, for push_file() (live directory) and push_batch()
    // (staged batch): size cap, guard, syntax, one class, no top-level code, collisions, revision.
    /** @return array<string, mixed> */
    private function validateAndWrite(string $filename, string $content, ?string $expectedRevision, bool $staged): array
    {
        // Before anything tokenises $content: an oversized blob would exhaust memory, an
        // uncatchable fatal instead of a clean refusal.
        $maxBytes = $this->directory()->maxFileBytes();
        if (strlen($content) > $maxBytes) {
            throw new TooLargeException(sprintf(
                'File is %d bytes, over the %d byte limit. Split it, or raise the loopress_max_file_bytes filter.',
                strlen($content),
                $maxBytes,
            ));
        }

        try {
            $guarded = FileWriter::withGuard($content);
        } catch (\InvalidArgumentException $e) {
            throw new InvalidRequestException($e->getMessage(), 0, $e);
        }

        $syntax = $this->checkSyntax($guarded);
        if ($syntax['status'] === 'error') {
            throw new InvalidRequestException("File has invalid PHP syntax: {$syntax['message']}");
        }

        // The loader's own tokenizer, so a wrong class count fails the push instead of the next
        // boot. Needs no `php` binary: still runs where checkSyntax() can't.
        $classes = ClassScanner::declaredClasses($content);
        if (count($classes) !== 1) {
            $found = $classes === [] ? 'none' : implode(', ', $classes);
            throw new InvalidRequestException("File must declare exactly one class, found {$found}");
        }

        // Top-level code runs on every request the loader requires the file for, and stray
        // output there corrupts every REST response site-wide.
        $sideEffect = ClassScanner::firstTopLevelSideEffect($content);
        if ($sideEffect === 'T_FUNCTION') {
            throw new InvalidRequestException('A function outside the class: make it a method (static if needed).');
        }
        if ($sideEffect !== null) {
            throw new InvalidRequestException(
                'File must contain only the class declaration (with its namespace, use imports, and attributes). ' .
                "Found code that would run at load time ({$sideEffect}) outside the class. Move it into the class.",
            );
        }

        $collision = $this->filenameRefusal($filename) ?? $this->findCollision($filename, $classes[0], $staged);
        if ($collision !== null) {
            throw new InvalidRequestException($collision);
        }

        $this->assertRevision($filename, $expectedRevision, $staged);
        $this->writeFile($filename, $guarded, $staged);

        $response = ['filename' => $filename, 'revision' => $this->revisionOf($content)];
        if ($syntax['status'] === 'unavailable') {
            // "Couldn't verify here", not a failure: the write succeeded.
            $response['syntax_check'] = 'skipped';
        }

        return $response;
    }

    // A 412 when the file changed (or vanished) since the CLI last read it.
    private function assertRevision(string $filename, ?string $expectedRevision, bool $staged): void
    {
        if ($expectedRevision === null) {
            return;
        }

        $current         = $this->readFile($filename, $staged);
        $currentRevision = $current === null ? null : $this->revisionOf(FileWriter::stripGuard($current));
        if (Revision::matches($currentRevision, $expectedRevision)) {
            return;
        }

        $found = $currentRevision === null ? 'it no longer exists' : "its revision is now \"{$currentRevision}\"";
        throw new StaleRevisionException(
            "\"{$filename}.php\" changed on WordPress since it was last read " .
            "(expected revision \"{$expectedRevision}\", but {$found}). Re-read the file and try again.",
        );
    }

    // The only way to take a route or hook off the server through the product: the files live
    // under wp-content/, so deactivating the plugin does not remove them.
    public function delete_file(WP_REST_Request $request): WP_REST_Response
    {
        $filename = Narrow::string($request->get_param('filename'));

        // Same raw-value check as push_file().
        if (!static::isValidFilename($filename)) {
            return new WP_REST_Response(['error' => 'Invalid filename'], 400);
        }

        return $this->mapServiceExceptions(function () use ($filename): WP_REST_Response {
            if (!$this->directory()->exclusively(fn (): bool => $this->directory()->delete($filename))) {
                return new WP_REST_Response(['error' => 'File not found'], 404);
            }

            $this->clearLoadErrorsFor([$filename]);

            return new WP_REST_Response(['filename' => $filename, 'deleted' => true], 200);
        });
    }

    // So `lps <resource> list` stops reporting a removed file before the loader's next pass.
    /** @param string[] $filenames */
    private function clearLoadErrorsFor(array $filenames): void
    {
        if ($filenames === []) {
            return;
        }

        $loadErrors = get_option($this->directory()->loadErrorsOption(), []);
        if (!is_array($loadErrors)) {
            return;
        }

        $remaining = array_diff_key($loadErrors, array_flip($filenames));
        if (count($remaining) !== count($loadErrors)) {
            update_option($this->directory()->loadErrorsOption(), $remaining, true);
        }
    }

    // Two different slugs the loader would treat as one (see ApiFilesController: 'orders' and
    // 'orders/index' are one route). Default: none, a hook slug is only ever itself.
    protected function pathCollision(string $filename, string $otherSlug): ?string // phpcs:ignore Generic.CodeAnalysis.UnusedFunctionParameter -- the seam ApiFilesController reads
    {
        return null;
    }

    // Why this file name cannot be pushed to this site, beyond its shape. Default: no reason
    // (see ApiFilesController, whose version suffix picks a namespace).
    protected function filenameRefusal(string $filename): ?string // phpcs:ignore Generic.CodeAnalysis.UnusedFunctionParameter -- the seam ApiFilesController reads
    {
        return null;
    }

    // What the loader would otherwise only discover, silently, at the next boot: the same
    // class in another file (by tokenizer, never by require()), or in WP core / another plugin.
    private function findCollision(string $filename, string $className, bool $staged): ?string
    {
        // PHP class names are case-insensitive, so is the comparison.
        $normalizedClassName = strtolower($className);
        $maxBytes            = $this->directory()->maxFileBytes();

        foreach ($this->listFiles($staged) as $slug) {
            if ($slug === $filename) {
                continue; // re-pushing the same file is an update
            }

            $pathCollision = $this->pathCollision($filename, $slug);
            if ($pathCollision !== null) {
                return $pathCollision;
            }

            $size = $this->fileSizeOf($slug, $staged);
            // The loader skips an oversized file, so it declares nothing at runtime.
            $existingContent = $size !== null && $size > $maxBytes ? null : $this->readFile($slug, $staged);
            if ($existingContent === null) {
                continue;
            }

            $existingClasses = array_map('strtolower', ClassScanner::declaredClasses($existingContent));
            if (in_array($normalizedClassName, $existingClasses, true)) {
                return "Class {$className} is already declared by {$this->label()}/{$slug}.php";
            }
        }

        // The loader already required this file's previous version in this very request, so
        // class_exists() is true for a class it declared before: that is not a collision.
        $previousContent = $this->readFile($filename, $staged);
        $previousClasses = $previousContent !== null
            ? array_map('strtolower', ClassScanner::declaredClasses($previousContent))
            : [];
        if (
            !in_array($normalizedClassName, $previousClasses, true)
            && (!$staged || !$this->isLoadedFromLiveFile($className))
            && class_exists($className, false)
        ) {
            return "Class {$className} is already declared by WordPress core or another plugin";
        }

        return null;
    }

    // In a batch, the loader required every live file of this directory when this request booted,
    // so class_exists() is also true for a class defined by a file the batch renames or prunes.
    // That is not a collision: the loop over the staged files already refused a class that a file
    // the batch keeps still declares. Only a file PHP actually required counts: the loader skips a
    // live file whose class WordPress core or another plugin loaded first, so that one is still a
    // collision.
    private function isLoadedFromLiveFile(string $className): bool
    {
        $included        = array_flip(array_filter(array_map('realpath', get_included_files()), static fn (string|false $path): bool => $path !== false));
        $normalizedClass = strtolower($className);
        foreach ($this->directory()->listSlugs() as $slug) {
            $path = realpath($this->directory()->filePath($slug));
            if ($path === false || !isset($included[$path])) {
                continue;
            }

            $content = $this->readFile($slug, false);
            if ($content !== null && in_array($normalizedClass, array_map('strtolower', ClassScanner::declaredClasses($content)), true)) {
                return true;
            }
        }

        return false;
    }

    private function readFile(string $slug, bool $staged): ?string
    {
        return $staged ? $this->directory()->readStaged($slug) : $this->directory()->read($slug);
    }

    /** @return string[] */
    private function listFiles(bool $staged): array
    {
        return $staged ? $this->directory()->listStagedSlugs() : $this->directory()->listSlugs();
    }

    private function fileSizeOf(string $slug, bool $staged): ?int
    {
        return $staged ? $this->directory()->stagedFileSize($slug) : $this->directory()->fileSize($slug);
    }

    private function writeFile(string $slug, string $content, bool $staged): void
    {
        if ($staged) {
            $this->directory()->stageWrite($slug, $content);
            return;
        }

        $this->directory()->write($slug, $content);
    }

    // Catches a syntax error at push time, not silently at the next boot. Shells out to the bare
    // `php` on PATH, not PHP_BINARY: under php-fpm that is the fpm binary, whose `-l` prints its
    // usage and a non-zero exit that looks like a syntax error. `exec` is often unavailable on
    // managed hosts, so this degrades to "can't verify" and never refuses on an unclear result.
    /** @return array{status: 'ok'|'error'|'unavailable', message: ?string} */
    private function checkSyntax(string $code): array
    {
        // PHP's own parser, in-process, so a parse error is refused even without `exec`. It only
        // parses (a method declared twice passes), so `php -l` still runs where it can.
        if (function_exists('token_get_all')) {
            try {
                token_get_all($code, TOKEN_PARSE);
            } catch (\ParseError $e) {
                return ['status' => 'error', 'message' => 'PHP Parse error: ' . $e->getMessage() . ' on line ' . FileWriter::repoLine($code, $e->getLine())];
            }
        }

        $output = $this->lint($code);
        if ($output === null) {
            return ['status' => 'unavailable', 'message' => null];
        }

        [$lines, $exitCode] = $output;
        $joined             = implode("\n", $lines);

        if ($exitCode === 0 && str_contains($joined, 'No syntax errors detected')) {
            return ['status' => 'ok', 'message' => null];
        }

        // A real `php -l` failure always says "Parse error" or "Fatal error"; anything else means
        // the check itself is unreliable here, not that the file is broken.
        if (!str_contains($joined, 'Parse error') && !str_contains($joined, 'Fatal error')) {
            return ['status' => 'unavailable', 'message' => null];
        }

        return ['status' => 'error', 'message' => $this->lintError($joined, $code)];
    }

    // The line that names the error, at its line in the repo: `php -l` read a temp file (whose path
    // says nothing to the developer) with the guard in it, prints a blank line first when
    // display_errors is on, and a footer after.
    private function lintError(string $output, string $code): string
    {
        if (preg_match('/^(?<error>.*(?:Parse|Fatal) error.*?)(?: in \S+ on line (?<line>\d+))?$/m', $output, $match) !== 1) {
            return 'Unknown syntax error.';
        }

        return isset($match['line']) ? "{$match['error']} on line " . FileWriter::repoLine($code, (int) $match['line']) : $match['error'];
    }

    /**
     * `php -l` on $code, or null when it can't run here.
     *
     * @return array{list<string>, int}|null
     */
    private function lint(string $code): ?array
    {
        if (!function_exists('exec') || $this->execDisabled()) {
            return null;
        }

        $tmpFile = tempnam(sys_get_temp_dir(), 'loopress-' . $this->label() . '-');
        if ($tmpFile === false) {
            return null;
        }

        // A failed write leaves an empty file, which `php -l` would report as "No syntax errors".
        if (file_put_contents($tmpFile, $code) === false) { // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_file_put_contents -- a local file under wp-content/, written outside wp-admin where WP_Filesystem is not set up
            unlink($tmpFile); // phpcs:ignore WordPress.WP.AlternativeFunctions.unlink_unlink -- a local file this code created, removed outside wp-admin where WP_Filesystem is not set up
            return null;
        }

        $output   = [];
        $exitCode = 0;
        exec('php -l ' . escapeshellarg($tmpFile) . ' 2>&1', $output, $exitCode); // phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions.system_calls_exec -- `php -l` on a temp file, the argument passed through escapeshellarg()
        unlink($tmpFile); // phpcs:ignore WordPress.WP.AlternativeFunctions.unlink_unlink -- a local file this code created, removed outside wp-admin where WP_Filesystem is not set up

        /** @var list<string> $output exec() fills it with one string per output line */
        return [$output, $exitCode];
    }

    // An opaque change-detection tag of the unguarded content, only ever compared for equality.
    private function revisionOf(string $content): string
    {
        return hash('sha256', $content);
    }

    // disable_functions lists exact names: a substring check for 'exec' would also match
    // 'shell_exec' while exec() itself is still callable.
    private function execDisabled(): bool
    {
        $disabled = array_map('trim', explode(',', (string) ini_get('disable_functions')));
        return in_array('exec', $disabled, true);
    }
}
