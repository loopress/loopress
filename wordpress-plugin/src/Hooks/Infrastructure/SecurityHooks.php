<?php

declare(strict_types=1);

namespace Loopress\Hooks\Infrastructure;

/**
 * The WordPress hooks that restrict something: if a callback on one of them throws and the error
 * is caught, the restriction is skipped. A push warns about a #[Filter]/#[Action] on one of
 * them that does not declare `onError: 'throw'`. Kept short on purpose, add one only with a
 * reason. The CLI keeps the same list for `--dry-run` (cli/src/lib/hook-warnings.ts).
 */
final class SecurityHooks
{
    public const array NAMES = [
        'user_has_cap',
        'map_meta_cap',
        'rest_authentication_errors',
        'authenticate',
        'determine_current_user',
    ];

    /**
     * @return list<string> one warning per #[Filter]/#[Action] on a security hook that does not rethrow
     */
    public static function warningsIn(string $slug, string $content): array
    {
        $warnings = [];
        foreach (HookAttributeScanner::declarationsIn($content) as $declaration) {
            $hook = $declaration['hook'];
            if ($declaration['type'] === 'cron' || $hook === null || !in_array($hook, self::NAMES, true) || $declaration['onError'] === 'throw') {
                continue;
            }

            $method     = $declaration['method'] ?? 'unknown';
            $warnings[] = "hooks/{$slug}.php: {$method}() is on the security hook '{$hook}': if it throws, its restriction is skipped. Add onError: 'throw'.";
        }

        return $warnings;
    }
}
