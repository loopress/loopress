<?php

declare(strict_types=1);

namespace Loopress\Blocks\RestApi;

use Loopress\Blocks\Infrastructure\BlocksDirectory;
use Loopress\Infrastructure\FileWriteException;
use Loopress\Infrastructure\InvalidRequestException;
use Loopress\Infrastructure\Narrow;
use Loopress\Infrastructure\NotFoundException;
use Loopress\RestApi\MapsServiceExceptions;
use Loopress\RestApi\RequiresCodeCapability;
use Loopress\RestApi\RequiresManageOptionsCapability;
use WP_REST_Request;
use WP_REST_Response;

/**
 * Management endpoint behind `lps block list`/`pull`/`push`/`rm`. One request carries one
 * whole block (every file of its folder), written atomically by BlocksDirectory::write().
 * @psalm-api
 */
final readonly class BlockFilesController
{
    use MapsServiceExceptions;
    use RequiresCodeCapability;
    use RequiresManageOptionsCapability;

    public function __construct(private BlocksDirectory $directory) {}

    public function register_routes(): void
    {
        register_rest_route('loopress/v1', '/block-files', [
            [
                'methods'             => 'GET',
                'callback'            => [$this, 'list_blocks'],
                'permission_callback' => $this->permissionCallback(),
            ],
            [
                'methods'             => 'PUT',
                'callback'            => [$this, 'push_block'],
                'permission_callback' => $this->codePermissionCallback(),
                'args'                => [
                    'slug'  => ['required' => true, 'type' => 'string'],
                    'files' => ['required' => true, 'type' => 'object'],
                ],
            ],
            [
                'methods'             => 'DELETE',
                'callback'            => [$this, 'delete_block'],
                'permission_callback' => $this->codePermissionCallback(),
                'args'                => ['slug' => ['required' => true, 'type' => 'string']],
            ],
        ]);
    }

    public function list_blocks(): WP_REST_Response
    {
        $loadErrors    = Narrow::map(get_option(BlocksDirectory::LOAD_ERRORS_OPTION, []));
        $runtimeErrors = Narrow::map(get_option(BlocksDirectory::RUNTIME_ERRORS_OPTION, []));

        $blocks = [];
        foreach ($this->directory->listSlugs() as $slug) {
            $block = ['slug' => $slug, 'files' => $this->directory->read($slug)];
            if (is_string($loadErrors[$slug] ?? null)) {
                $block['error'] = $loadErrors[$slug];
            }

            // Only while render.php is still the version that threw it.
            $runtime = Narrow::map($runtimeErrors[$slug] ?? null);
            if (isset($runtime['revision']) && $runtime['revision'] === $this->directory->renderRevision($slug)) {
                $block['runtimeError'] = [
                    'message' => Narrow::string($runtime['message'] ?? ''),
                    'at'      => gmdate('c', Narrow::int($runtime['at'] ?? 0)),
                ];
            }

            $blocks[] = $block;
        }

        return new WP_REST_Response($blocks, 200);
    }

    public function push_block(WP_REST_Request $request): WP_REST_Response
    {
        $slug = $request->get_param('slug');
        // A direct check on the raw value: it reaches a filesystem path below.
        if (!BlocksDirectory::isValidSlug($slug)) {
            return new WP_REST_Response(['error' => 'Invalid block slug: lowercase letters, digits and hyphens, starting with a letter.'], 400);
        }
        $slug = Narrow::string($slug);

        return $this->mapServiceExceptions(function () use ($slug, $request): WP_REST_Response {
            $files = self::problems($slug, $request->get_param('files'));
            if (is_string($files)) {
                throw new InvalidRequestException("{$slug}: {$files}");
            }

            try {
                $this->directory->write($slug, $files);
            } catch (\InvalidArgumentException $e) {
                throw new FileWriteException($e->getMessage(), 0, $e); // a 500, like a failed write
            }

            return new WP_REST_Response(['slug' => $slug, 'files' => array_keys($files)], 200);
        });
    }

    public function delete_block(WP_REST_Request $request): WP_REST_Response
    {
        $slug = $request->get_param('slug');
        if (!BlocksDirectory::isValidSlug($slug)) {
            return new WP_REST_Response(['error' => 'Invalid block slug'], 400);
        }
        $slug = Narrow::string($slug);

        return $this->mapServiceExceptions(function () use ($slug): WP_REST_Response {
            if (!$this->directory->delete($slug)) {
                throw new NotFoundException("Unknown block \"{$slug}\"");
            }

            return new WP_REST_Response(['slug' => $slug, 'deleted' => true], 200);
        });
    }

    /**
     * The validated files, or what's wrong with them. The CLI checks the same before sending;
     * this is the check that holds for any other client.
     *
     * @return array<string, string>|string
     */
    public static function problems(string $slug, mixed $raw): array|string
    {
        if (!is_array($raw)) {
            return '"files" must be an object of file name => content.';
        }

        $files = [];
        foreach ($raw as $name => $content) {
            if (!in_array($name, BlocksDirectory::FILES, true)) {
                return "unsupported file \"{$name}\", a block folder holds only " . implode(', ', BlocksDirectory::FILES) . '.';
            }
            if (!is_string($content)) {
                return "{$name} must be a string.";
            }
            if (strlen($content) > BlocksDirectory::maxFileBytes()) {
                return "{$name} is over the " . BlocksDirectory::maxFileBytes() . ' byte limit.';
            }
            $files[$name] = $content;
        }

        $problem = self::blockProblem($slug, $files['block.json'] ?? null, $files['render.php'] ?? null);

        return $problem ?? $files;
    }

    private static function blockProblem(string $slug, ?string $blockJson, ?string $render): ?string
    {
        if ($blockJson === null || $render === null) {
            return ($blockJson === null ? 'block.json' : 'render.php') . ' is required.';
        }

        $metadata = json_decode($blockJson, true);
        if (!is_array($metadata) || array_is_list($metadata)) {
            return 'block.json is not a valid JSON object.';
        }
        if (($metadata['name'] ?? null) !== "loopress/{$slug}") {
            return "block.json \"name\" must be \"loopress/{$slug}\".";
        }

        // PHP's own parser, in-process. Unlike hooks/, no `php -l` pass on top.
        // ponytail: token_get_all only, add AbstractFilesController's `php -l` fallback if a compile error slips through.
        try {
            $tokens = token_get_all($render, TOKEN_PARSE);
        } catch (\ParseError $e) {
            return 'render.php: PHP Parse error: ' . $e->getMessage() . ' on line ' . $e->getLine();
        }

        // Both must be the file's first statement, and BlocksDirectory::GUARD comes before it: the
        // include would then be a compile error, which no try/catch can turn into an empty block.
        foreach ($tokens as $token) {
            if (is_array($token) && in_array($token[0], [T_DECLARE, T_NAMESPACE], true)) {
                return 'render.php: remove its ' . strtolower(substr(token_name($token[0]), 2)) . ' statement, a block template runs in the global namespace without declare().';
            }
        }

        return self::namedFunctionProblem($tokens);
    }

    /** @param array<int, array{0: int, 1: string, 2: int}|string> $tokens */
    private static function namedFunctionProblem(array $tokens): ?string
    {
        // A named function is declared once per include, so a page using the block twice (or a
        // core function name) is a "Cannot redeclare" fatal. Closures and `fn` have no name.
        foreach ($tokens as $i => $token) {
            if (is_array($token) && $token[0] === T_FUNCTION && self::declaresName($tokens, $i)) {
                return 'render.php: a named function is declared again each time the block renders, move it to a method of a hook class (a closure is fine).';
            }
        }

        return null;
    }

    /** @param array<int, array{0: int, 1: string, 2: int}|string> $tokens */
    private static function declaresName(array $tokens, int $i): bool
    {
        for ($j = $i + 1, $n = count($tokens); $j < $n; $j++) {
            $t = $tokens[$j];
            if (is_array($t) && in_array($t[0], [T_WHITESPACE, T_COMMENT, T_DOC_COMMENT], true)) {
                continue;
            }
            if ($t === '&' || (is_array($t) && str_starts_with(token_name($t[0]), 'T_AMPERSAND'))) {
                continue; // The reference marker of a by-reference function.
            }

            return is_array($t) && $t[0] === T_STRING;
        }

        return false;
    }
}
