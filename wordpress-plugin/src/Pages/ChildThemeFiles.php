<?php

declare(strict_types=1);

namespace Loopress\Pages;

use Loopress\Pages\RestApi\ChildThemeController;
use Loopress\Shared\Narrow;

/**
 * Every file in the child theme's folder, the ones Loopress did not write included, against what
 * the last write recorded in the manifest: a push replaces the whole folder, so a file added or
 * edited there by hand must be seen first. Hashes, not dates: FTP and rsync can keep an old date.
 *
 * @psalm-type OutsideChange = array{path: string, status: 'added'|'edited'|'deleted', pushed?: string}
 * @phpstan-type OutsideChange array{path: string, status: 'added'|'edited'|'deleted', pushed?: string}
 */
final readonly class ChildThemeFiles
{
    // Reported in place of a hash: such a file cannot be read, so a push cannot save it either.
    private const string UNREADABLE = 'unreadable';

    public function __construct(private string $dir) {}

    /** @return array<string, string> sha256 by path in the folder, e.g. ['inc/a.php' => '…'] */
    public function hashes(): array
    {
        $hashes = is_dir($this->dir) ? $this->scan($this->dir, '') : [];
        ksort($hashes);

        return $hashes;
    }

    /**
     * @param array<string, string> $hashes hashes()
     * @param array<string, mixed> $manifest loopress-manifest.json, empty when there is none
     * @return list<OutsideChange>
     */
    public function outsideChanges(array $hashes, array $manifest): array
    {
        // Loopress's own record: its content is reported as the templates' and parts' details.
        unset($hashes[ChildThemeController::MANIFEST]);
        $recorded = $this->recorded($manifest);
        $changes  = [];

        foreach ($hashes as $path => $hash) {
            $path = (string) $path;
            if ($recorded === null) {
                // Written by a plugin that recorded no hashes: only a file it cannot have written tells.
                if (!$this->isLoopressPath($path, $manifest)) {
                    $changes[] = ['path' => $path, 'status' => 'added'];
                }
            } elseif (!isset($recorded[$path])) {
                $changes[] = ['path' => $path, 'status' => 'added'];
            } elseif ($recorded[$path] !== $hash) {
                $changes[] = ['path' => $path, 'status' => 'edited', 'pushed' => $recorded[$path]];
            }
        }

        // A folder that is gone holds no manifest, so nothing is recorded.
        foreach (array_diff_key($recorded ?? [], $hashes) as $path => $hash) {
            $changes[] = ['path' => (string) $path, 'status' => 'deleted', 'pushed' => $hash];
        }

        return $changes;
    }

    /**
     * The hashes the last write recorded, null when it recorded none (a plugin older than this check).
     *
     * @param array<string, mixed> $manifest
     * @return array<string, string>|null
     */
    public function recorded(array $manifest): ?array
    {
        $files = $manifest['files'] ?? null;

        return is_array($files) ? Narrow::stringMap($files) : null;
    }

    /**
     * The content of these files, for a push to save them before it replaces the folder. A file it
     * cannot give back (a link, unreadable, over the limits) is left out: the push then refuses.
     *
     * @param list<OutsideChange> $changes
     * @return list<array{path: string, content: string}> contents as base64
     */
    public function contents(array $changes, int $maxFile, int $maxTotal): array
    {
        $contents = [];
        $total    = 0;
        foreach ($changes as ['path' => $path]) {
            $file = "{$this->dir}/{$path}";
            // A name the PUT refuses (a backslash) could not be written back.
            if (preg_match('#' . ChildThemeController::FILE_PATH_PATTERN . '#', $path) !== 1 || is_link($file) || !is_file($file) || !is_readable($file)) {
                continue;
            }
            $size = (int) filesize($file);
            if ($size > $maxFile || $total + $size > $maxTotal) {
                continue;
            }
            $total     += $size;
            $content    = (string) file_get_contents($file); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_get_contents_file_get_contents -- a local file under wp-content/, read outside wp-admin where WP_Filesystem is not set up
            $contents[] = [
                'path'    => $path,
                'content' => base64_encode($content), // phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions.obfuscation_base64_encode -- transport encoding of any file in JSON, not obfuscation
            ];
        }

        return $contents;
    }

    /**
     * What differs from the state a push was planned from.
     *
     * @param array<array-key, mixed> $expected hashes() at that time
     * @return list<string>
     */
    public function changedSince(array $expected): array
    {
        $now     = $this->hashes();
        $changed = [];
        foreach ($expected as $path => $hash) {
            // Two unreadable markers say nothing of the content.
            $current = $now[(string) $path] ?? '';
            if ($current === self::UNREADABLE || !hash_equals($current, Narrow::string($hash))) {
                $changed[] = (string) $path;
            }
        }
        foreach (array_keys(array_diff_key($now, $expected)) as $path) {
            $changed[] = (string) $path;
        }
        sort($changed);

        return $changed;
    }

    /** @return array<string, string> */
    private function scan(string $dir, string $prefix): array
    {
        $entries = is_readable($dir) ? scandir($dir) : false;
        if ($entries === false) {
            return [rtrim($prefix, '/') => self::UNREADABLE];
        }

        $hashes = [];
        foreach (array_diff($entries, ['.', '..']) as $entry) {
            $file = "{$dir}/{$entry}";
            $path = $prefix . $entry;
            if (is_link($file)) {
                $hashes[$path] = hash('sha256', 'link:' . (string) readlink($file));
            } elseif (is_dir($file)) {
                $hashes += $this->scan($file, "{$path}/");
            } else {
                $hash          = is_readable($file) ? hash_file('sha256', $file) : false;
                $hashes[$path] = $hash === false ? self::UNREADABLE : $hash;
            }
        }

        return $hashes;
    }

    /** @param array<string, mixed> $manifest */
    private function isLoopressPath(string $path, array $manifest): bool
    {
        // No manifest at all: Loopress did not write this folder.
        if ($manifest === []) {
            return false;
        }
        if ($path === 'style.css' || $path === 'theme.json') {
            return true;
        }
        if (preg_match('#^(templates|parts)/([^/]+)\.html$#D', $path, $match) === 1) {
            $slugs = $manifest[$match[1]] ?? null;

            return is_array($slugs) && array_key_exists($match[2], $slugs);
        }

        return preg_match('#' . ChildThemeController::ASSET_PATH_PATTERN . '#', $path) === 1
            || (str_starts_with($path, 'blocks/') && str_ends_with($path, '.css')
                && preg_match('#' . ChildThemeController::BLOCK_NAME_PATTERN . '#', substr($path, 7, -4)) === 1);
    }
}
