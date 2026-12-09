<?php

// The part of WP-CLI the plugin calls (src/Transport), for static analysis only.
class WP_CLI
{
    /** @param object|callable|class-string $callable */
    public static function add_command(string $name, $callable, array $args = []): bool
    {
        return true;
    }
}
