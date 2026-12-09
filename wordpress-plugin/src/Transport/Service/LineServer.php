<?php

declare(strict_types=1);

namespace Loopress\Transport\Service;

use Loopress\Infrastructure\Narrow;

/**
 * The long-lived session of the SSH transport: one WordPress boot answers every request of a CLI
 * command. Reads one JSON request per line, `{"id", "method", "path", "body"}`, and answers one
 * line per request, `{"id", "status", "body", "total", "recycle"}`, prefixed with an ASCII record
 * separator so the client can skip anything else WordPress or a plugin prints on stdout.
 *
 * A write that changes the code WordPress booted with (a plugin activated, a theme switched, files
 * pushed under wp-content/loopress) cannot be seen by this process: its hooks and routes were
 * registered at boot. The answer then carries `recycle: true` and the server exits, so the client
 * starts a fresh process, a fresh boot, for the next request, as HTTP would.
 */
final class LineServer
{
    public const MARKER   = "\x1e";
    public const PROTOCOL = 1;

    public function __construct(private readonly RequestReplayer $replayer)
    {
    }

    /**
     * @param resource $in
     * @param resource $out
     */
    public function run($in, $out): void
    {
        $this->write($out, ['ready' => true, 'protocol' => self::PROTOCOL]);

        while (($line = fgets($in)) !== false) {
            $line = trim($line);
            if ($line === '') {
                continue;
            }

            $message = json_decode($line, true);
            $message = is_array($message) ? $message : [];
            $method  = strtoupper(Narrow::string($message['method'] ?? 'GET'));
            $before  = $method === 'GET' ? null : $this->codeFingerprint();
            $answer  = $this->replayer->replay($method, Narrow::string($message['path'] ?? ''), $message['body'] ?? null);
            $recycle = $before !== null && $before !== $this->codeFingerprint();

            $this->write($out, ['id' => $message['id'] ?? null] + $answer + ['recycle' => $recycle]);
            if ($recycle) {
                return;
            }
        }
    }

    /**
     * @param resource $out
     * @param array<string, mixed> $message
     */
    private function write($out, array $message): void
    {
        fwrite($out, self::MARKER . (string) wp_json_encode($message) . "\n");
        fflush($out);
    }

    // What WordPress booted with and a write can change under it: active plugins, theme, and the
    // developer code the plugin loads from wp-content/loopress (routes, hooks, blocks, apps).
    private function codeFingerprint(): string
    {
        $parts = [get_option('active_plugins'), get_option('stylesheet'), get_option('template')];
        $dir   = WP_CONTENT_DIR . '/loopress';
        if (is_dir($dir)) {
            clearstatcache();
            $files = new \RecursiveIteratorIterator(new \RecursiveDirectoryIterator($dir, \FilesystemIterator::SKIP_DOTS));
            foreach ($files as $file) {
                // Content, not mtime: a rewrite within the same second must still count. PHP and
                // JSON only, the files read at boot; app assets are served, never loaded.
                if ($file instanceof \SplFileInfo && in_array($file->getExtension(), ['php', 'json'], true)) {
                    $parts[] = $file->getPathname() . ':' . (string) hash_file('crc32b', $file->getPathname());
                }
            }
        }

        return md5(serialize($parts));
    }
}
