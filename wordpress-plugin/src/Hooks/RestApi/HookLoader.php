<?php

declare(strict_types=1);

namespace Loopress\Hooks\RestApi;

use Loopress\Dependencies\Infrastructure\LoopressEnvironment;
use Loopress\Hooks\Attribute\Action;
use Loopress\Hooks\Attribute\Cron;
use Loopress\Hooks\Attribute\Filter;
use Loopress\Hooks\Infrastructure\HooksDirectory;
use Loopress\Shared\AbstractFileLoader;
use Loopress\Shared\FileWriter;
use Loopress\Shared\Profiler;

/**
 * Scans wp-content/loopress/hooks/*.php, requires each file, and binds what its class
 * declares: one add_action() per public #[Action] method, one add_filter() per public
 * #[Filter] method, one add_action()+wp_schedule_event() per public #[Cron] method (see that
 * attribute's docblock for why it's the same underlying primitive as #[Action], only the
 * trigger differs).
 *
 * File scanning, one-class-per-file discovery and collision/parse-error handling live in
 * AbstractFileLoader; this class only turns a resolved instance into WP hook bindings. It
 * runs in a single pass (no separate 'init' pass for #[Cron] the way RouteLoader once needed
 * for its own): HooksModule::boot() already runs on 'plugins_loaded', which fires on every
 * request type, wp-cron.php included. It deliberately does NOT override prepare() to call
 * $this->directory->ensureExists(): loadAndRegister() runs on 'plugins_loaded' for every
 * WP-CLI bootstrap too (core install, plugin activation, any `wp` command run as a different
 * user than the webserver), and creating the directory there would leave it root-owned,
 * unwritable to Apache on the next real push. listSlugs() already returns [] for a directory
 * that doesn't exist yet; HooksDirectory::write() (reached only via a real HTTP request to
 * hook-files) is the only place the directory actually gets created.
 *
 * Unlike a REST route, a bound action/filter runs unconditionally, for every visitor, with no
 * permission_callback of its own: every bound callback is wrapped to catch and log rather
 * than propagate (see wrapActionCallback()/wrapFilterCallback()/wrapCronCallback()); a filter
 * additionally fails open, returning the original unfiltered value, rather than risk turning
 * one broken filter into a blank page for every visitor. A callback that restricts something
 * opts out with `onError: 'throw'`: its error is recorded, then rethrown, so the request fails
 * rather than skipping the restriction.
 */
final class HookLoader extends AbstractFileLoader
{
    // A callback that throws on every request of a busy site must not write to the database on
    // every request: the same error for the same file is stored at most once per this window.
    private const int RUNTIME_ERROR_WRITE_INTERVAL = 60;

    /** @var array<mixed>|null slug => entry, each one checked by validRuntimeError() when read */
    private ?array $runtimeErrors = null;

    /** @var array<array-key, list<string>> */
    private array $scheduledCrons = [];

    /** @var array<string, true>|null hooks already recorded as ours, built once per registration pass */
    private ?array $recordedHooks = null;

    /** @psalm-api built by the DI container */
    public function __construct(private readonly HooksDirectory $directory, private readonly LoopressEnvironment $environment) {}

    protected function directory(): HooksDirectory
    {
        return $this->directory;
    }

    protected function userAutoloadPath(): ?string
    {
        return $this->environment->getAutoloadPath();
    }

    // "lps hook push", not the "lps <label> push" default: the CLI verb is singular even
    // though the directory/label is "hooks".
    protected function pushCommand(): string
    {
        return 'lps hook push';
    }

    /**
     * Every WP binding one file's instance declares, built as pure data (no add_action()/
     * add_filter()/wp_schedule_event() calls of its own) so it's testable without stubbing
     * those, same reasoning as RouteLoader::endpointsFor(). loadFile() is what actually
     * registers each entry with WordPress.
     *
     * @return array{
     *   actions: array<int, array{hook: string, priority: int, acceptedArgs: int, callback: callable(mixed...): void}>,
     *   filters: array<int, array{hook: string, priority: int, acceptedArgs: int, callback: callable(mixed...): mixed}>,
     *   crons: array<int, array{hook: string, recurrence: string, callback: callable(): void}>,
     * }
     */
    public function bindingsFor(object $instance, string $slug): array
    {
        $actions = [];
        foreach ($this->methodsWithAttribute($instance, Action::class) as [$method, $attribute]) {
            $actions[] = [
                'hook'         => $attribute->hook,
                'priority'     => $attribute->priority,
                'acceptedArgs' => $attribute->acceptedArgs,
                'callback'     => $this->wrapActionCallback($instance, $method, $slug, $attribute->onError === Action::THROW),
            ];
        }

        $filters = [];
        foreach ($this->methodsWithAttribute($instance, Filter::class) as [$method, $attribute]) {
            $filters[] = [
                'hook' => $attribute->hook,
                'priority' => $attribute->priority,
                // Always requests at least 1 arg from WP so the wrapper has the original value
                // on hand for its fail-open path, even for a #[Filter(acceptedArgs: 0)] method
                // that itself never receives it (see wrapFilterCallback()).
                'acceptedArgs' => max($attribute->acceptedArgs, 1),
                'callback' => $this->wrapFilterCallback($instance, $method, $slug, $attribute->acceptedArgs, $attribute->onError === Filter::THROW),
            ];
        }

        $crons = [];
        foreach ($this->methodsWithAttribute($instance, Cron::class) as [$method, $attribute]) {
            $crons[] = [
                'hook'       => $attribute->hook ?? 'loopress_hooks_cron_' . str_replace('/', '_', $slug) . '_' . $method,
                'recurrence' => $attribute->recurrence,
                'callback'   => $this->wrapCronCallback($instance, $method, $slug),
            ];
        }

        return ['actions' => $actions, 'filters' => $filters, 'crons' => $crons];
    }

    protected function loadFile(string $slug): void
    {
        $instance = $this->resolveInstance($slug);
        if ($instance === null) {
            return;
        }

        try {
            $bindings = $this->bindingsFor($instance, $slug);
        } catch (\Throwable $e) {
            // Covers a throwing attribute constructor the same way the require/instantiate
            // try/catch in resolveInstance() covers a parse error: never let one file's bad
            // attribute skip every other file's hooks.
            $this->fail($slug, 'failed to load: ' . $e->getMessage(), $e);
            return;
        }

        if ($bindings['actions'] === [] && $bindings['filters'] === [] && $bindings['crons'] === []) {
            // Every other failure branch already logs (collision, parse error, both in
            // resolveInstance()); this one didn't, so a typo'd attribute usage or an
            // accidentally-private method failed in total silence, indistinguishable from
            // "this file intentionally declares nothing yet".
            $this->fail($slug, 'no public #[Action], #[Filter], or #[Cron] method found, nothing registered');
            return;
        }

        foreach ($bindings['actions'] as $action) {
            add_action($action['hook'], $action['callback'], $action['priority'], $action['acceptedArgs']);
        }

        foreach ($bindings['filters'] as $filter) {
            add_filter($filter['hook'], $filter['callback'], $filter['priority'], $filter['acceptedArgs']);
        }

        // Only a hook this plugin scheduled, or already recorded as such, is ours to clear later:
        // an event someone else scheduled under a custom `hook:` name must never be unscheduled.
        $recorded = $this->recordedHooks();
        $owned    = [];
        foreach ($bindings['crons'] as $cron) {
            $scheduled = $this->registerCron($slug, $cron['hook'], $cron['recurrence'], $cron['callback']);
            if ($scheduled || isset($recorded[$cron['hook']])) {
                $owned[] = $cron['hook'];
            }
        }

        $this->scheduledCrons[$slug] = $owned;
    }

    protected function afterRegister(): void
    {
        $stored  = $this->storedScheduledCrons();
        $current = $this->scheduledCrons;
        $present = null;

        foreach ($stored as $slug => $hooks) {
            if (array_key_exists($slug, $current)) {
                continue;
            }

            $present ??= $this->directory->listSlugs();
            if (in_array((string) $slug, $present, true)) {
                $current[$slug] = $hooks;
            }
        }

        $current = array_filter($current, static fn (array $hooks): bool => $hooks !== []);

        foreach (array_diff($this->allHooks($stored), $this->allHooks($current)) as $hook) {
            wp_clear_scheduled_hook($hook);
        }

        $this->recordedHooks = null;

        if ($current !== $stored && !update_option(HooksDirectory::SCHEDULED_CRONS_OPTION, $current, true)) {
            // Without the record a freshly scheduled event would never be ours to clear: undo
            // it so the next request schedules and records it again.
            foreach (array_diff($this->allHooks($current), $this->allHooks($stored)) as $hook) {
                wp_clear_scheduled_hook($hook);
            }
        }
    }

    /** @return array<string, true> */
    private function recordedHooks(): array
    {
        $this->recordedHooks ??= array_fill_keys($this->allHooks($this->storedScheduledCrons()), true);

        return $this->recordedHooks;
    }

    /**
     * @param array<array-key, list<string>> $crons
     * @return list<string>
     */
    private function allHooks(array $crons): array
    {
        return array_values(array_unique(array_merge([], ...array_values($crons))));
    }

    /** @return array<array-key, list<string>> */
    private function storedScheduledCrons(): array
    {
        $stored = get_option(HooksDirectory::SCHEDULED_CRONS_OPTION, []);
        if (!is_array($stored)) {
            return [];
        }

        $valid = [];
        foreach ($stored as $slug => $hooks) {
            if (!is_array($hooks)) {
                continue;
            }

            $valid[$slug] = [];
            foreach ($hooks as $hook) {
                if (is_string($hook)) {
                    $valid[$slug][] = $hook;
                }
            }
        }

        return $valid;
    }

    /**
     * @template T of object
     * @param class-string<T> $attributeClass
     * @return array<int, array{0: string, 1: T}> public method name + its attribute instance, in declaration order.
     */
    private function methodsWithAttribute(object $instance, string $attributeClass): array
    {
        $found = [];
        foreach ((new \ReflectionClass($instance))->getMethods(\ReflectionMethod::IS_PUBLIC) as $method) {
            $attributes = $method->getAttributes($attributeClass);
            if ($attributes !== []) {
                $found[] = [$method->getName(), $attributes[0]->newInstance()];
            }
        }

        return $found;
    }

    // A throw here runs on every request that fires $hook, for every visitor: never let it
    // propagate. Nothing to fail open with, an action has no return value WP does anything
    // with.
    /** @return callable(mixed...): void */
    private function wrapActionCallback(object $instance, string $method, string $slug, bool $rethrow): callable
    {
        return function (...$args) use ($instance, $method, $slug, $rethrow): void {
            $callback = [$instance, $method];
            if (!is_callable($callback)) {
                return;
            }

            try {
                Profiler::measure("action {$slug}.php::{$method}", static fn(): mixed => call_user_func_array($callback, $args));
            } catch (\Throwable $e) {
                $this->recordRuntimeError($slug, 'action', $method, $e);
                if ($rethrow) {
                    throw $e;
                }
            }
        };
    }

    // Same fail-closed reasoning as wrapActionCallback(), plus fails open: on a throw (or a
    // method that vanished between registration and dispatch), the original, unfiltered value
    // passes through unchanged rather than a broken filter silently turning into `null` for
    // every consumer of $hook, which for something like `the_content` would blank the page.
    /** @return callable(mixed...): mixed */
    private function wrapFilterCallback(object $instance, string $method, string $slug, int $acceptedArgs, bool $rethrow): callable
    {
        return function (...$args) use ($instance, $method, $slug, $acceptedArgs, $rethrow) {
            $original = $args[0] ?? null;

            $callback = [$instance, $method];
            if (!is_callable($callback)) {
                return $original;
            }

            try {
                return Profiler::measure("filter {$slug}.php::{$method}", static fn(): mixed => call_user_func_array($callback, array_slice($args, 0, $acceptedArgs)));
            } catch (\Throwable $e) {
                $this->recordRuntimeError($slug, 'filter', $method, $e);
                if ($rethrow) {
                    throw $e;
                }

                return $original;
            }
        };
    }

    // A throw here runs during a real WP-Cron pseudo-request: never let one scheduled job's
    // bug take down whatever else WP-Cron is running in that pass.
    /** @return callable(): void */
    private function wrapCronCallback(object $instance, string $method, string $slug): callable
    {
        return function () use ($instance, $method, $slug): void {
            $callback = [$instance, $method];
            if (!is_callable($callback)) {
                return;
            }

            try {
                Profiler::measure("cron {$slug}.php::{$method}", static fn(): mixed => call_user_func($callback));
            } catch (\Throwable $e) {
                $this->recordRuntimeError($slug, 'cron', $method, $e);
            }
        };
    }

    // error_log alone goes unread on managed hosting, so a filter that keeps failing looked like
    // a filter doing nothing: the last error per file is also kept for `lps hook list` and
    // `lps doctor`. Tagged with the file's revision, so a fixed and re-pushed file stops
    // reporting it without any cleanup. Recording must never break the request either.
    private function recordRuntimeError(string $slug, string $type, string $method, \Throwable $error): void
    {
        $this->log("hooks/{$slug}.php: {$method}() threw during a {$type} callback: " . $error->getMessage());

        try {
            $content = $this->directory->read($slug);
            if ($content === null) {
                return;
            }

            $this->runtimeErrors ??= $this->storedRuntimeErrors();
            $previous = $this->validRuntimeError($this->runtimeErrors[$slug] ?? null);
            $entry    = [
                'type'     => $type,
                'method'   => $method,
                'message'  => $error->getMessage(),
                'at'       => time(),
                'revision' => hash('sha256', FileWriter::stripGuard($content)),
            ];

            if (
                $previous !== null
                && $previous['message'] === $entry['message']
                && $previous['revision'] === $entry['revision']
                && $entry['at'] - $previous['at'] < self::RUNTIME_ERROR_WRITE_INTERVAL
            ) {
                return;
            }

            $this->runtimeErrors[$slug] = $entry;
            update_option(HooksDirectory::RUNTIME_ERRORS_OPTION, $this->runtimeErrors, false);
        } catch (\Throwable $e) {
            $this->log('could not record a hook runtime error: ' . $e->getMessage());
        }
    }

    // The option is free for anyone to edit (wp option update): a malformed entry must count as
    // no previous record, or reading its fields would throw on every later error of that file.
    /** @return array{message: string, at: int, revision: string}|null */
    private function validRuntimeError(mixed $entry): ?array
    {
        if (!is_array($entry)) {
            return null;
        }

        $message  = $entry['message'] ?? null;
        $revision = $entry['revision'] ?? null;
        $at       = $entry['at'] ?? null;
        if (!is_string($message) || !is_string($revision) || !is_int($at)) {
            return null;
        }

        return ['message' => $message, 'at' => $at, 'revision' => $revision];
    }

    /** @return array<mixed> */
    private function storedRuntimeErrors(): array
    {
        $stored = get_option(HooksDirectory::RUNTIME_ERRORS_OPTION, []);
        return is_array($stored) ? $stored : [];
    }

    // Bound unconditionally: add_action() is cheap and idempotent from WP's own side.
    // wp_schedule_event() is the side that actually persists (the `cron` option), hence the
    // wp_next_scheduled() guard.
    // Returns true only when this call scheduled the event.
    /** @param callable(): void $callback */
    private function registerCron(string $slug, string $hook, string $recurrence, callable $callback): bool
    {
        add_action($hook, $callback);

        if (wp_next_scheduled($hook) !== false) {
            return false;
        }

        if (wp_schedule_event(time(), $recurrence, $hook) === false) {
            $this->log("hooks/{$slug}.php: failed to schedule cron '{$hook}', unknown recurrence '{$recurrence}'?");
            return false;
        }

        return true;
    }
}
