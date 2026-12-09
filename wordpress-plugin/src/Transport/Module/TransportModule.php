<?php

declare(strict_types=1);

namespace Loopress\Transport\Module;

use Loopress\Contract\Module;
use Loopress\Transport\Cli\TransportCommand;

// `wp loopress request|serve`, the SSH transport of the CLI. Nothing outside WP-CLI.
final class TransportModule implements Module
{
    public function __construct(private readonly TransportCommand $command)
    {
    }

    public function boot(): void
    {
        if (defined('WP_CLI') && WP_CLI && class_exists('WP_CLI')) {
            \WP_CLI::add_command('loopress', $this->command);
        }
    }
}
