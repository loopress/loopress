<?php

declare(strict_types=1);

namespace Loopress\Hooks\Attribute;

/**
 * Marks a hooks/ file's method as a WP filter callback, bound with add_filter(). Same shape
 * as #[Action], the two are only kept separate (rather than one attribute with a $type flag)
 * because add_action()/add_filter() are themselves separate WP entry points and a filter
 * method is expected to return a value where an action method isn't, worth stating in the
 * declaration itself rather than only in behavior.
 */
#[\Attribute(\Attribute::TARGET_METHOD)]
final readonly class Filter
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
            throw new \InvalidArgumentException("#[Filter] onError must be 'catch' or 'throw', got '{$onError}'.");
        }
    }
}
