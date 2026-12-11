<?php

declare(strict_types=1);

namespace Loopress\Infrastructure;

use Loopress\RestApi\RequiresCodeCapability;
use Loopress\RestApi\RequiresManageOptionsCapability;
use WP_REST_Request;
use WP_REST_Response;

/**
 * Management endpoint behind `lps <resource> push`/`pull`/`list`: GET lists every file under
 * an AbstractFilesDirectory with its guard stripped, PUT validates and writes one file
 * (declare(strict_types=1) enforced by FileWriter, `php -l` syntax check, exactly one class,
 * no name collision). Distinct from whatever the pushed file itself exposes at boot (see the
 * matching loader). Concrete subclasses pick only the route path and the filename pattern;
 * the 'api'/'hooks' label and the load-errors option come from the injected directory.
 */
abstract class AbstractFilesController
{
    use RequiresCodeCapability;
    use RequiresManageOptionsCapability;

    // The files directory, typed to its concrete subclass by each controller so PHP-DI
    // autowires the right one.
    abstract protected function directory(): AbstractFilesDirectory;

    /**
     * The path passed to register_rest_route() under loopress/v1, e.g. '/api-files'.
     *
     * @return non-falsy-string
     */
    abstract protected function routePath(): string;

    // A slash-separated path of segments, no path traversal (no '.' anywhere), extension
    // never taken from the client. Returned rather than a const so a subclass can't ship an
    // empty pattern by omission, and so the static analysers don't lint a placeholder regex
    // on the base.
    /** @return non-empty-string a PCRE pattern for preg_match() */
    abstract protected static function filenamePattern(): string;

    // The path prefix in every "…already declared by <label>/<slug>.php" message and the
    // tempnam() prefix in checkSyntax(): 'api', 'hooks', … , from the injected directory.
    private function label(): string
    {
        return $this->directory()->subdir();
    }

    public function register_routes(): void
    {
        // filename is a body arg, not a URL path param: a nested slug can contain '/' and
        // '[]', and embedding those in a URL path segment would depend on the target server
        // correctly handling percent-encoded slashes (Apache rejects %2F by default unless
        // AllowEncodedSlashes is set; nginx has its own equivalent quirks), exactly the kind
        // of hosting-environment variance Loopress can't assume away. A body param sidesteps
        // it entirely, same as 'content' already does.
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
                    'content' => [
                        'required' => true,
                        'type'     => 'string',
                    ],
                    // Optimistic-concurrency precondition (#234): when present, push_file()
                    // refuses the write with a 412 unless it still matches the file's current
                    // revision. Declaring 'type' here is documentation only, same as 'content'
                    // above; neither is auto-validated by this bare register_rest_route() call
                    // (no validate_callback), so push_file() checks its type itself.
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
                    // Sent in the query string, not the body: a DELETE has no body in every
                    // HTTP stack, and a nested slug's '/' and '[]' are safe there (unlike a
                    // URL path segment, the reason push_file() takes 'filename' in the body).
                    'filename' => [
                        'required'          => true,
                        'validate_callback' => static::isValidFilename(...),
                    ],
                ],
            ],
        ]);

        // Atomic multi-file push (#236): stages every file of a `lps <resource> push` run and
        // swaps them all into place with a single directory rename(), so a mid-batch failure
        // (network error, a bad file further down the list) never leaves the live directory
        // with some files updated and others not. 'files'/'prune' are documented, not
        // auto-validated the same way as push_file()'s own 'content' above; push_batch()
        // checks their shape itself.
        register_rest_route('loopress/v1', $this->routePath() . '/batch', [
            [
                'methods'             => 'POST',
                'callback'            => [$this, 'push_batch'],
                'permission_callback' => $this->codePermissionCallback(),
                'args'                => [
                    // Neither is individually required: a prune-only batch (no local files,
                    // `--prune` removing server-side orphans) sends an empty 'files' array.
                    // push_batch() itself rejects the request only when both are empty.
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

    // Public and static, so it's directly unit-testable rather than only reachable through a
    // real WP REST dispatch. static:: throughout so a subclass overriding either this or
    // filenamePattern() (see HookFilesController) is honoured from register_routes() too.
    public static function isValidFilename(mixed $value): bool
    {
        return is_string($value) && preg_match(static::filenamePattern(), $value) === 1;
    }

    public function list_files(): WP_REST_Response
    {
        // Written by the loader at the end of its own boot-time pass, overwritten in full
        // every pass: a file present here failed to load at the *last* boot, not necessarily
        // still today, which is exactly why no separate "resolved" flag is needed, a clean
        // reload next boot just drops it.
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

    // Hook for a subclass to add resource-specific fields to a list entry or a push response,
    // derived from the file's own source (never by executing it). Base adds nothing; see
    // ApiFilesController, which flags a route whose permission is open (F1).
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

        // register_routes()'s validate_callback already rejects the request before WP ever
        // calls this method, but that enforcement is invisible to static analysis: nothing in
        // this function's own body ties $filename back to the pattern, and $filename reaches a
        // filesystem path a few lines down (directory->filePath()/write()). A direct check
        // on the raw value here, not just the indirect validate_callback registration, is what
        // actually clears that path-injection finding.
        if (!static::isValidFilename($filename)) {
            return new WP_REST_Response(['error' => 'Invalid filename'], 400);
        }

        // Unlike 'content' above ((string) cast, a wrong type is silently coerced), a malformed
        // expectedRevision must never be silently treated as absent: that would drop the
        // conditional-write precondition entirely, letting a client whose value happened to be
        // sent as e.g. a number bypass #234's protection outright instead of getting a clear
        // error. Only a genuinely absent or explicit null one means "no precondition requested."
        $expectedRevision = $request->get_param('expectedRevision');
        if ($expectedRevision !== null && !is_string($expectedRevision)) {
            return new WP_REST_Response(['error' => 'If present, "expectedRevision" must be a string.'], 400);
        }

        // Under the directory lock: the revision check and the write must not interleave with a
        // concurrent batch (see AbstractFilesDirectory::exclusively()).
        $result = $this->locked(fn (): array|WP_REST_Response => $this->validateAndWrite(
            $filename,
            $content,
            $expectedRevision,
            fn (string $slug): ?string => $this->directory()->read($slug),
            fn (): array => $this->directory()->listSlugs(),
            fn (string $slug): ?int => $this->directory()->fileSize($slug),
            function (string $slug, string $guarded): void {
                $this->directory()->write($slug, $guarded);
            },
        ));

        if ($result instanceof WP_REST_Response) {
            return $result;
        }

        return new WP_REST_Response($this->annotateEntry($result, $content), 200);
    }

    // One request stages and atomically swaps every file of a `lps <resource> push` run (#236):
    // beginBatch() seeds a staging directory with a copy of everything currently live, each
    // file is validated and staged the same way push_file() validates and writes one, any
    // pruned filename is staged for removal too, and only once every single one of those steps
    // succeeds does commitBatch() swap the whole set in with one directory rename(). Any
    // failure along the way aborts the batch and leaves the live directory completely
    // untouched, so the site is never left mixing old and new files.
    public function push_batch(WP_REST_Request $request): WP_REST_Response
    {
        // Neither is required on its own: a prune-only batch (no local files, --prune removing
        // server-side orphans) sends an empty 'files' array with a non-empty 'prune' one.
        $files = $request->get_param('files') ?? [];
        if (!is_array($files)) {
            return new WP_REST_Response(['error' => 'If present, "files" must be an array.'], 400);
        }

        $prune = $request->get_param('prune') ?? [];
        if (!is_array($prune)) {
            return new WP_REST_Response(['error' => 'If present, "prune" must be an array of filenames.'], 400);
        }

        if ($files === [] && $prune === []) {
            return new WP_REST_Response(['error' => 'At least one file to push or a filename to prune is required.'], 400);
        }

        // A filename staged for both push and prune in the same batch would end up neither
        // reliably pushed nor cleanly pruned (whichever step runs second wins on disk, but the
        // response would still report it under both 'files' and 'pruned'): reject it outright
        // rather than resolve the ambiguity one way silently.
        $pushedFilenames = [];
        foreach ($files as $file) {
            $filename = is_array($file) ? ($file['filename'] ?? null) : null;
            if (is_string($filename)) {
                $pushedFilenames[] = $filename;
            }
        }

        $overlap = array_values(array_intersect($pushedFilenames, array_filter($prune, 'is_string')));
        if ($overlap !== []) {
            return new WP_REST_Response([
                'error' => 'Cannot push and prune the same filename in one batch: ' . implode(', ', $overlap),
            ], 400);
        }

        // The whole begin/stage/commit sequence holds the directory lock: see
        // AbstractFilesDirectory::exclusively() for what two interleaved batches would do.
        return $this->locked(fn (): WP_REST_Response => $this->runBatch($files, $prune));
    }

    /**
     * @param array<mixed> $files
     * @param array<mixed> $prune
     */
    private function runBatch(array $files, array $prune): WP_REST_Response
    {
        try {
            $this->directory()->beginBatch();
        } catch (\RuntimeException $e) {
            return new WP_REST_Response(['error' => $e->getMessage()], 500);
        }

        // Prunes are staged first, so every pushed file's collision checks (class name, same
        // route) run against the batch's final file set: replacing orders.php with
        // orders/index.php in one batch must not collide with the orders.php it removes.
        // push_batch() already refuses a filename that is both pushed and pruned.
        $pruned = [];
        foreach ($prune as $filename) {
            if (!is_string($filename) || !static::isValidFilename($filename)) {
                $this->directory()->abortBatch();
                $shown = is_string($filename) ? $filename : get_debug_type($filename);
                return new WP_REST_Response(['error' => "Invalid filename to prune: {$shown}"], 400);
            }

            $this->directory()->stageDelete($filename);
            $pruned[] = $filename;
        }

        $pushed = [];
        foreach ($files as $file) {
            $outcome = $this->stageBatchFile($file);
            if ($outcome instanceof WP_REST_Response) {
                $this->directory()->abortBatch();
                return $outcome;
            }

            $pushed[] = $outcome;
        }

        // The loader skips files past the total budget on boot, so a batch that would end over
        // it is refused here, with the live directory untouched, rather than reported as pushed.
        $total = 0;
        foreach ($this->directory()->listStagedSlugs() as $slug) {
            $total += $this->directory()->stagedFileSize($slug) ?? 0;
        }

        $budget = $this->directory()->maxTotalBytes();
        if ($total > $budget) {
            $this->directory()->abortBatch();
            return new WP_REST_Response([
                'error' => sprintf(
                    'The resulting %s directory would be %d bytes, over the %d byte total budget. Prune or shrink files, or raise the loopress_max_files_total_bytes filter.',
                    $this->label(),
                    $total,
                    $budget,
                ),
            ], 413);
        }

        try {
            $this->directory()->commitBatch();
        } catch (\RuntimeException $e) {
            $this->directory()->abortBatch();
            return new WP_REST_Response(['error' => $e->getMessage()], 500);
        }

        $this->clearLoadErrorsFor($pruned);

        return new WP_REST_Response(['files' => $pushed, 'pruned' => $pruned], 200);
    }

    // One entry of push_batch()'s 'files' array, validated and staged the same way push_file()
    // validates and writes one, only reading/writing/listing the staged batch instead of the
    // live directory: an already-staged sibling from earlier in this same batch is visible to
    // the collision check with its new content, a sibling this batch hasn't reached yet is
    // still seen with today's live content, same characteristic push_file() itself already has
    // for the file it hasn't been pushed yet in a sequential multi-file run.
    /** @return array<string, mixed>|WP_REST_Response */
    private function stageBatchFile(mixed $file): array|WP_REST_Response
    {
        $file     = is_array($file) ? $file : [];
        $filename = $file['filename'] ?? null;
        $content  = $file['content'] ?? null;
        if (!is_string($filename) || !is_string($content)) {
            return new WP_REST_Response(['error' => 'Each file needs a string "filename" and "content".'], 400);
        }

        if (!static::isValidFilename($filename)) {
            return new WP_REST_Response(['error' => "Invalid filename: {$filename}"], 400);
        }

        $expectedRevision = $file['expectedRevision'] ?? null;
        if ($expectedRevision !== null && !is_string($expectedRevision)) {
            return new WP_REST_Response(['error' => "\"{$filename}\": if present, \"expectedRevision\" must be a string."], 400);
        }

        $result = $this->validateAndWrite(
            $filename,
            $content,
            $expectedRevision,
            fn (string $slug): ?string => $this->directory()->readStaged($slug),
            fn (): array => $this->directory()->listStagedSlugs(),
            fn (string $slug): ?int => $this->directory()->stagedFileSize($slug),
            function (string $slug, string $guarded): void {
                $this->directory()->stageWrite($slug, $guarded);
            },
        );

        return $result instanceof WP_REST_Response ? $result : $this->annotateEntry($result, $content);
    }

    // Shared validation + write pipeline behind push_file() (against the live directory) and
    // push_batch()'s stageBatchFile() (against the staged batch): identical checks either way,
    // only where content is read from/listed/written differs, passed in so this stays the one
    // place that size cap, guard, syntax, class-count, collision, and #234's expectedRevision
    // precondition are enforced instead of two near-duplicate copies drifting apart.
    /**
     * @param callable(string): ?string $read
     * @param callable(): string[] $listSlugs
     * @param callable(string): ?int $fileSize
     * @param callable(string, string): void $write
     * @return array<string, mixed>|WP_REST_Response
     */
    private function validateAndWrite(
        string $filename,
        string $content,
        mixed $expectedRevision,
        callable $read,
        callable $listSlugs,
        callable $fileSize,
        callable $write,
    ): array|WP_REST_Response {
        // Before anything reads $content into a tokeniser (ClassScanner) or `php -l`: an
        // oversized blob would otherwise exhaust memory, an uncatchable E_ERROR that 500s
        // the request instead of failing it cleanly (LP-SEC-02 / F19 / F20).
        $maxBytes = $this->directory()->maxFileBytes();
        if (strlen($content) > $maxBytes) {
            return new WP_REST_Response([
                'error' => sprintf(
                    'File is %d bytes, over the %d byte limit. Split it, or raise the loopress_max_file_bytes filter.',
                    strlen($content),
                    $maxBytes,
                ),
            ], 413);
        }

        try {
            $guarded = FileWriter::withGuard($content);
        } catch (\InvalidArgumentException $e) {
            return new WP_REST_Response(['error' => $e->getMessage()], 400);
        }

        $syntax = $this->checkSyntax($guarded);
        if ($syntax['status'] === 'error') {
            return new WP_REST_Response(['error' => "File has invalid PHP syntax: {$syntax['message']}"], 400);
        }

        // Same tokenizer the loader itself uses at boot (ClassScanner::declaredClasses()),
        // run here instead so a wrong number of classes fails the push immediately with a
        // clear message, rather than surfacing later as a silent failure only visible in the
        // PHP error log. Unlike checkSyntax() above, this needs no `exec`/`php` binary, so it
        // still runs even on hosts where the syntax check itself is unavailable.
        $classes = ClassScanner::declaredClasses($content);
        if (count($classes) !== 1) {
            $found = $classes === [] ? 'none' : implode(', ', $classes);
            return new WP_REST_Response(['error' => "File must declare exactly one class, found {$found}"], 400);
        }

        // A file with exactly one class can still carry executable code at the top level, which
        // runs on every request the loader require()s it for (RouteLoader/HookLoader boot on
        // rest_api_init), not only when the class is used, and stray output there corrupts every
        // REST response site-wide. Reject it here so the "one class" promise is real: only the
        // class declaration plus namespace/use/const/attributes are allowed outside it.
        $sideEffect = ClassScanner::firstTopLevelSideEffect($content);
        if ($sideEffect === 'T_FUNCTION') {
            return new WP_REST_Response([
                'error' => 'A function outside the class: make it a method (static if needed).',
            ], 400);
        }
        if ($sideEffect !== null) {
            return new WP_REST_Response([
                'error' => 'File must contain only the class declaration (with its namespace, use imports, and attributes). ' .
                    "Found code that would run at load time ({$sideEffect}) outside the class. Move it into the class.",
            ], 400);
        }

        $className = $classes[0];
        $collision = $this->findCollision($filename, $className, $read, $listSlugs, $fileSize);
        if ($collision !== null) {
            return new WP_REST_Response(['error' => $collision], 400);
        }

        $stale = $this->staleRevisionResponse($filename, $expectedRevision, $read);
        if ($stale !== null) {
            return $stale;
        }

        try {
            $write($filename, $guarded);
        } catch (\RuntimeException $e) {
            return new WP_REST_Response(['error' => $e->getMessage()], 500);
        }

        $response = ['filename' => $filename, 'revision' => $this->revisionOf($content)];
        if ($syntax['status'] === 'unavailable') {
            // Distinguishes "verified, no error" from "couldn't verify here" for the CLI:
            // the write still succeeded, this is a heads-up, not a failure.
            $response['syntax_check'] = 'skipped';
        }

        return $response;
    }

    // #234's expectedRevision precondition: a 412 when the file changed (or vanished) since the
    // CLI last read it, null when there's nothing to condition on or it still matches.
    /** @param callable(string): ?string $read */
    private function staleRevisionResponse(string $filename, mixed $expectedRevision, callable $read): ?WP_REST_Response
    {
        if ($expectedRevision === null) {
            return null;
        }

        $current         = $read($filename);
        $currentRevision = $current === null ? null : $this->revisionOf(FileWriter::stripGuard($current));

        if ($currentRevision !== $expectedRevision) {
            // No current content (the file doesn't exist yet) means there was nothing to
            // condition on: an expectedRevision sent for it anyway is a real mismatch, not
            // a false positive, same "it no longer exists" framing as options' equivalent.
            $found = $currentRevision === null ? 'it no longer exists' : "its revision is now \"{$currentRevision}\"";

            return new WP_REST_Response([
                'error' => "\"{$filename}.php\" changed on WordPress since it was last read " .
                    '(expected revision "' . Narrow::string($expectedRevision) . "\", but {$found}). Re-read the file and try again.",
            ], 412);
        }

        return null;
    }

    // Removes one deployed file. This is the only way to take a route or hook off the server
    // through the product: the files live under wp-content/, outside the plugin directory, so
    // deactivating the plugin does not remove them, and before this endpoint a file pushed by
    // a leaked token could only be cleared over SSH/SFTP (F3).
    public function delete_file(WP_REST_Request $request): WP_REST_Response
    {
        $filename = Narrow::string($request->get_param('filename'));

        // Defense in depth, same as push_file(): re-check the raw value here, not only via the
        // register_routes() validate_callback, so the path that reaches the filesystem a line
        // down is tied to the pattern in this method's own body.
        if (!static::isValidFilename($filename)) {
            return new WP_REST_Response(['error' => 'Invalid filename'], 400);
        }

        $deleted = $this->locked(fn (): bool => $this->directory()->delete($filename));
        if ($deleted instanceof WP_REST_Response) {
            return $deleted;
        }

        if (!$deleted) {
            return new WP_REST_Response(['error' => 'File not found'], 404);
        }

        $this->clearLoadErrorsFor([$filename]);

        return new WP_REST_Response(['filename' => $filename, 'deleted' => true], 200);
    }

    /**
     * exclusively() throws when the lock itself can't be taken (e.g. wp-content/loopress/ not
     * writable). WordPress REST doesn't catch callback exceptions, so without this the CLI gets
     * a bare PHP fatal instead of the same JSON 500 as every other filesystem failure here.
     *
     * @template T
     * @param callable(): T $work
     * @return T|WP_REST_Response
     */
    private function locked(callable $work): mixed
    {
        try {
            return $this->directory()->exclusively($work);
        } catch (\RuntimeException $e) {
            return new WP_REST_Response(['error' => $e->getMessage()], 500);
        }
    }

    // Drops any stale boot-time load error for the given slugs so list_files() stops reporting
    // a file that no longer exists, whether it was removed one at a time (delete_file()) or as
    // part of push_batch()'s prune list. The loader rewrites this option in full on its next
    // pass regardless; this just keeps `lps <resource> list` consistent right after a removal.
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

        $changed = false;
        foreach ($filenames as $filename) {
            if (array_key_exists($filename, $loadErrors)) {
                unset($loadErrors[$filename]);
                $changed = true;
            }
        }

        if ($changed) {
            update_option($this->directory()->loadErrorsOption(), $loadErrors, true);
        }
    }

    // Two different slugs that the loader would still treat as the same thing (see
    // ApiFilesController: 'orders' and 'orders/index' are one route). Default: none, a hook
    // slug is only ever itself.
    protected function pathCollision(string $filename, string $otherSlug): ?string // phpcs:ignore Generic.CodeAnalysis.UnusedFunctionParameter -- the seam ApiFilesController reads
    {
        return null;
    }

    // Catches at push time what the loader would otherwise only discover, silently, at the
    // next boot. Two sources checked, in order:
    // 1. Another file in the same batch (or, for push_file(), already live) declaring the same
    //    class: found by the same static tokenizer scan, never by require()ing anything.
    // 2. WP core or another active plugin, both already loaded in this very request (push_file/
    //    push_batch are themselves WP REST requests, dispatched after the loader already ran):
    //    class_exists() is safe to use directly here, unlike at the loader's own class_exists()
    //    check which only rules out *other* files.
    //
    // $read/$listSlugs/$fileSize are validateAndWrite()'s own: push_file() passes the live
    // directory's, push_batch() the staged batch's, so this same check runs against whichever
    // one is being written to.
    /**
     * @param callable(string): ?string $read
     * @param callable(): string[] $listSlugs
     * @param callable(string): ?int $fileSize
     */
    private function findCollision(string $filename, string $className, callable $read, callable $listSlugs, callable $fileSize): ?string
    {
        // PHP resolves class names case-insensitively (class_exists(), `new $x()`, and the
        // "Cannot redeclare class" fatal itself all ignore case), so comparing scanned names
        // with a strict, case-sensitive in_array() would miss a real collision that only
        // differs by case, and would also miss the inverse: wrongly flagging a file that only
        // recased its own class (e.g. `Hello` -> `HELLO`) as a collision with WP core/another
        // plugin, since its lowercased form no longer strictly matches $previousClasses below.
        $normalizedClassName = strtolower($className);
        $maxBytes            = $this->directory()->maxFileBytes();

        foreach ($listSlugs() as $slug) {
            if ($slug === $filename) {
                continue; // re-pushing the same file is an update, never a collision with itself
            }

            $pathCollision = $this->pathCollision($filename, $slug);
            if ($pathCollision !== null) {
                return $pathCollision;
            }

            $size = $fileSize($slug);
            if ($size !== null && $size > $maxBytes) {
                // The loader skips this file, so it declares nothing at runtime: don't
                // tokenise it here just to check for a collision that can't happen.
                continue;
            }

            $existingContent = $read($slug);
            if ($existingContent === null) {
                continue;
            }

            $existingClasses = array_map('strtolower', ClassScanner::declaredClasses($existingContent));
            if (in_array($normalizedClassName, $existingClasses, true)) {
                return "Class {$className} is already declared by {$this->label()}/{$slug}.php";
            }
        }

        // The loader already ran for this same request and required every existing file,
        // including $filename's own previous content if it existed: class_exists() would
        // therefore already be true for a class name this exact file declared before this
        // push, which isn't a collision, just an unchanged (or renamed-away-from) class.
        $previousContent = $read($filename);
        $previousClasses = $previousContent !== null
            ? array_map('strtolower', ClassScanner::declaredClasses($previousContent))
            : [];
        if (!in_array($normalizedClassName, $previousClasses, true) && class_exists($className, false)) {
            return "Class {$className} is already declared by WordPress core or another plugin";
        }

        return null;
    }

    // A file that fails to write was never going to work anyway, but one that writes fine and
    // only fails later, inside the loader's own try/catch, gives the user zero signal: `push`
    // reports success and `list` shows the file as present. Catching real syntax errors here,
    // at push time, is what lets the CLI actually tell the user something's wrong instead of
    // only the PHP error log.
    //
    // Deliberately shells out to the bare `php` on PATH rather than PHP_BINARY/PHP_BINDIR:
    // under php-fpm (how WordPress actually runs almost everywhere), PHP_BINARY is the fpm
    // master binary, not a CLI-capable one, and its directory layout isn't reliably a sibling
    // of the real `php` CLI binary either (confirmed against a real Local by Flywheel install,
    // where fpm lives in .../sbin/ and the CLI binary in a sibling .../bin/), and calling it
    // with `-l` doesn't lint, it just prints php-fpm's own usage text and a non-zero exit code
    // that looks like a syntax error but isn't one. `exec()` (and thus a `php` binary at all)
    // is routinely unavailable on managed hosts, so this degrades to "can't verify" rather
    // than blocking a push that might be perfectly valid. Same reasoning either way: never
    // trust a syntax error message before confirming it actually looks like one.
    /** @return array{status: 'ok'|'error'|'unavailable', message: ?string} */
    private function checkSyntax(string $code): array
    {
        // PHP's own parser, in-process: no `exec` and no CLI binary, so a parse error is refused
        // under php-fpm on Local and on managed hosts too. It only parses, it doesn't compile (a
        // method declared twice passes), so `php -l` below still runs wherever it can.
        if (function_exists('token_get_all')) {
            try {
                token_get_all($code, TOKEN_PARSE);
            } catch (\ParseError $e) {
                return ['status' => 'error', 'message' => 'PHP Parse error: ' . $e->getMessage() . ' on line ' . $e->getLine()];
            }
        }

        if (!function_exists('exec') || $this->execDisabled()) {
            return ['status' => 'unavailable', 'message' => null];
        }

        $tmpFile = tempnam(sys_get_temp_dir(), 'loopress-' . $this->label() . '-');
        if ($tmpFile === false) {
            return ['status' => 'unavailable', 'message' => null];
        }

        // A failed write leaves $tmpFile at 0 bytes, and `php -l` on an empty file reports
        // "No syntax errors detected", a false "ok" for content that was never actually
        // linted: exactly the false-positive this whole method exists to avoid.
        if (file_put_contents($tmpFile, $code) === false) { // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_file_put_contents
            unlink($tmpFile); // phpcs:ignore WordPress.WP.AlternativeFunctions.unlink_unlink
            return ['status' => 'unavailable', 'message' => null];
        }

        $output   = [];
        $exitCode = 0;
        exec('php -l ' . escapeshellarg($tmpFile) . ' 2>&1', $output, $exitCode); // phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions.system_calls_exec

        unlink($tmpFile); // phpcs:ignore WordPress.WP.AlternativeFunctions.unlink_unlink

        /** @var list<string> $output exec() fills it with one string per output line */
        $joined = implode("\n", $output);

        if ($exitCode === 0 && str_contains($joined, 'No syntax errors detected')) {
            return ['status' => 'ok', 'message' => null];
        }

        // Genuine `php -l` failures always say "Parse error" or "Fatal error"; anything else
        // (missing binary, a php-fpm/php-cgi binary that doesn't understand `-l` the same way,
        // an unexpected output shape) means the check itself is unreliable here, not that the
        // file is broken, don't turn an inconclusive check into a false rejection.
        if (!str_contains($joined, 'Parse error') && !str_contains($joined, 'Fatal error')) {
            return ['status' => 'unavailable', 'message' => null];
        }

        // First line is always "PHP Parse error: ..." or "PHP Fatal error: ...", the rest is
        // an "Errors parsing ..." footer that repeats the filename back, not useful to the user.
        return ['status' => 'error', 'message' => $output[0] ?? 'Unknown syntax error.'];
    }

    // A content hash of a file's own unguarded bytes (the same string list_files() returns as
    // 'content', and push_file()'s own $content parameter), opaque to callers, only ever
    // compared for equality (see push_file()'s $expectedRevision precondition, #234). No JSON
    // envelope needed, unlike OptionsService::revisionOf(): the input here is already a single
    // raw string to hash directly, not a value/autoload pair that needs combining first. sha256,
    // not md5, matching the option resource's own choice (see #235): this is a plain
    // change-detection tag, never a security control, but sha256 costs nothing extra here.
    private function revisionOf(string $content): string
    {
        return hash('sha256', $content);
    }

    // disable_functions is a comma-separated list of exact function names: a substring check
    // for 'exec' would also match 'shell_exec' being disabled while exec() itself is still
    // callable, wrongly reporting the check as unavailable.
    private function execDisabled(): bool
    {
        $disabled = array_map('trim', explode(',', (string) ini_get('disable_functions')));
        return in_array('exec', $disabled, true);
    }
}
