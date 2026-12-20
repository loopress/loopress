<?php

declare(strict_types=1);

namespace Loopress\Hooks\Attribute;

/**
 * Marks a hooks/ file's method as a WP action callback, bound with add_action() exactly as
 * the developer's own $hook/$priority/$acceptedArgs describe. See HookLoader::hookMethodsFor()
 * for how a class's attributed methods are discovered and HookLoader::registerHook() for how
 * they're bound.
 */
#[\Attribute(\Attribute::TARGET_METHOD)]
final readonly class Action
{
    // What a throwing callback does: 'catch' (default) logs and records the error and lets the
    // request go on, 'throw' records it, then rethrows so the request fails instead of
    // skipping what the callback was meant to enforce (see HookLoader).
    public const string CATCH = 'catch';
    public const string THROW = 'throw';

    /** @psalm-api instantiated by reflection, from the attribute */
    public function __construct(
        public string $hook,
        public int $priority = 10,
        public int $acceptedArgs = 1,
        public string $onError = self::CATCH,
    ) {
        if ($onError !== self::CATCH && $onError !== self::THROW) {
            throw new \InvalidArgumentException("#[Action] onError must be 'catch' or 'throw', got '{$onError}'.");
        }
    }
}
