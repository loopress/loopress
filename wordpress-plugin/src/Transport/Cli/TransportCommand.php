<?php

declare(strict_types=1);

namespace Loopress\Transport\Cli;

use Loopress\Transport\Service\LineServer;
use Loopress\Transport\Service\RequestReplayer;

/**
 * The SSH transport of the Loopress CLI: replays its REST requests through WP-CLI, with the
 * permission callbacks of the user given by WP-CLI's `--user`.
 */
final class TransportCommand
{
    public function __construct(private readonly RequestReplayer $replayer, private readonly LineServer $server)
    {
    }

    /**
     * Replays one REST request and prints `{status, body, total}` on stdout.
     *
     * ## OPTIONS
     *
     * <method>
     * : GET, POST, PUT or DELETE.
     *
     * <path>
     * : The path relative to wp-json/, e.g. loopress/v1/capabilities.
     *
     * [--body]
     * : Read the JSON body from stdin.
     *
     * @param list<string> $args
     * @param array<string, mixed> $assoc
     */
    public function request(array $args, array $assoc): void
    {
        $body = null;
        if (isset($assoc['body'])) {
            $body = json_decode((string) stream_get_contents(STDIN), true);
        }

        $answer = $this->replayer->replay($args[0] ?? 'GET', $args[1] ?? '', $body);
        fwrite(STDOUT, LineServer::MARKER . (string) wp_json_encode($answer) . "\n");
    }

    /**
     * Answers JSON-line requests on stdin until it closes: one WordPress boot for a whole CLI command.
     */
    public function serve(): void
    {
        $this->server->run(STDIN, STDOUT);
    }
}
