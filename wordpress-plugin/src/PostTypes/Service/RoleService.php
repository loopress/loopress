<?php

declare(strict_types=1);

namespace Loopress\PostTypes\Service;

use Loopress\PostTypes\InvalidDeclarationException;
use Loopress\Shared\Narrow;
use WP_Role;
use WP_Roles;

// User roles declared in `roles/<slug>.json` (`lps role push`), see AbstractDeclaredTypeService.
// A file is `{"name": ..., "capabilities": {cap: bool}}`. Added to the WP_Roles instance in memory
// on every request (wp_roles_init), never with add_role(), which would write them into the
// `<prefix>user_roles` option: the file stays the only source of truth, and `lps role rm` really
// removes the role. Users keep the role in their profile, with no capability, until it's pushed again.
// A built-in role (administrator, editor...) is never replaced: its file is `{"grant": ["cap"]}`, and
// the capabilities are added in memory the same way, never saved (keepOutOfDatabase() puts the role
// back as it was), so a custom post type with its own capabilities shows up for those roles.
final class RoleService extends AbstractDeclaredTypeService
{
    public const string OPTION = 'loopress_roles';

    private const array BUILT_IN = ['administrator', 'editor', 'author', 'contributor', 'subscriber'];

    private ?WP_Roles $roles = null;

    /** @var array<string, true> Slugs this request added to $roles, see keepOutOfDatabase(). */
    private array $injected = [];

    /** @var array<string, array<string, ?bool>> Built-in role => capability => what it was before the grant (null: absent). */
    private array $granted = [];

    public function registerOn(WP_Roles $roles): void
    {
        $this->roles    = $roles;
        $this->injected = [];
        $this->granted  = [];
        $this->register();
    }

    /**
     * Any code saving the roles (WP_Roles::add_cap() on another role, a role editor plugin) writes
     * the whole in-memory list, ours included: strip them so they never land in the database.
     *
     * @psalm-api the pre_update_option filter reads the return value
     */
    public function keepOutOfDatabase(mixed $value, string $option): mixed
    {
        if ($this->roles === null || $option !== $this->roles->role_key || !is_array($value)) {
            return $value;
        }

        $value = array_diff_key($value, $this->injected);
        foreach ($this->granted as $slug => $previous) {
            if (isset($value[$slug]) && is_array($value[$slug])) {
                $value[$slug] = $this->withoutGrants(Narrow::map($value[$slug]), $previous);
            }
        }

        return $value;
    }

    /**
     * Every role on the site with where it comes from and how many users have it, for the
     * read-only admin viewer and `lps role list`.
     *
     * @return list<array{slug: string, label: string, source: string, count: int, managed: bool, conflict: bool, grants?: list<string>}>
     */
    public function registered(): array
    {
        $stored = $this->stored();
        $roles  = wp_roles();
        $users  = count_users();

        $result = [];
        foreach ($roles->role_names as $slug => $name) {
            $slug   = (string) $slug; // a numeric role slug is an int array key
            $object = $roles->get_role($slug);
            $builtIn = in_array($slug, self::BUILT_IN, true);
            $ours   = !$builtIn && $object !== null && $this->isOurs($slug, $object);
            $entry = [
                'slug'     => $slug,
                'label'    => translate_user_role($name),
                'source'   => match (true) {
                    $ours => 'loopress',
                    in_array($slug, self::BUILT_IN, true) => 'wordpress', // phpcs:ignore WordPress.WP.CapitalPDangit -- a source id, not prose.
                    default => 'other',
                },
                'count'    => (int) ($users['avail_roles'][$slug] ?? 0),
                'managed'  => isset($stored[$slug]),
                'conflict' => isset($stored[$slug]) && !$builtIn && !$ours,
            ];
            if ($builtIn && isset($stored[$slug])) {
                $entry['grants'] = $this->grantsOf($stored[$slug]);
            }
            $result[] = $entry;
        }

        return $result;
    }

    protected function option(): string
    {
        return self::OPTION;
    }

    protected function noun(): string
    {
        return 'Role';
    }

    protected function directory(): string
    {
        return 'roles';
    }

    protected function maxSlugLength(): int
    {
        return 50;
    }

    // Replacing a built-in role from a file would hide edits made to it by the site and its plugins:
    // only adding capabilities is allowed, see allowsReserved().
    protected function reservedSlugs(): array
    {
        return self::BUILT_IN;
    }

    protected function allowsReserved(string $slug, array $args): bool
    {
        return array_keys($args) === ['grant'];
    }

    protected function codeArgs(): array
    {
        return [];
    }

    protected function arrayArgs(): array
    {
        return ['capabilities' => [], 'grant' => []];
    }

    protected function flushesRewriteRules(): bool
    {
        return false;
    }

    /** @param array<string, mixed> $args */
    protected function assertArgs(string $slug, array $args): void
    {
        if (in_array($slug, self::BUILT_IN, true)) {
            $this->assertBuiltInArgs($slug, $args);

            return;
        }

        if (array_key_exists('grant', $args)) {
            // phpcs:ignore WordPress.Security.EscapeOutput.ExceptionNotEscaped -- JSON for the CLI, never HTML (see phpcs.xml.dist).
            throw new InvalidDeclarationException("Role \"{$slug}\": \"grant\" only works on a built-in role.");
        }

        $name = $args['name'] ?? null;
        if (!is_string($name) || trim($name) === '') {
            // phpcs:ignore WordPress.Security.EscapeOutput.ExceptionNotEscaped -- JSON for the CLI, never HTML (see phpcs.xml.dist).
            throw new InvalidDeclarationException("Role \"{$slug}\": \"name\" must be a non-empty string.");
        }

        foreach ((array) ($args['capabilities'] ?? []) as $capability => $granted) {
            if (!is_string($capability) || !is_bool($granted)) {
                // phpcs:ignore WordPress.Security.EscapeOutput.ExceptionNotEscaped -- JSON for the CLI, never HTML (see phpcs.xml.dist).
                throw new InvalidDeclarationException("Role \"{$slug}\": \"capabilities\" must map each capability name to true or false.");
            }
        }
    }

    protected function exists(string $slug): bool
    {
        // A built-in role always exists: it is granted to, not created.
        if (in_array($slug, self::BUILT_IN, true)) {
            return false;
        }

        return $this->roles === null || isset($this->roles->roles[$slug]);
    }

    /**
     * @param non-empty-lowercase-string $slug
     * @param array<string, mixed> $args
     */
    protected function registerOne(string $slug, array $args): mixed
    {
        /** @var array<string, bool> $capabilities checked by assertArgs() */
        $capabilities = $args['capabilities'] ?? [];
        $name         = Narrow::string($args['name'] ?? '');
        $roles        = $this->roles;
        if ($roles === null) {
            return null;
        }

        if (in_array($slug, self::BUILT_IN, true)) {
            return $this->grant($slug, $args);
        }

        // What WP_Roles::add_role() does, minus its update_option().
        $roles->roles[$slug]        = ['name' => $name, 'capabilities' => $capabilities];
        $roles->role_objects[$slug] = new WP_Role($slug, $capabilities);
        $roles->role_names[$slug]   = $name;
        $this->injected[$slug]      = true;

        return $roles->role_objects[$slug];
    }

    /**
     * Adds the capabilities to a built-in role in memory only. One it already has is left alone.
     * Returns null: the role is not ours, see registered().
     *
     * @param array<string, mixed> $args
     */
    private function grant(string $slug, array $args): mixed
    {
        if ($this->roles === null) {
            return null;
        }
        $role = $this->roles->role_objects[$slug] ?? null;
        if ($role === null) {
            return null;
        }

        foreach ($this->grantsOf($args) as $capability) {
            if (($role->capabilities[$capability] ?? null) === true) {
                continue;
            }

            $this->granted[$slug][$capability] = $role->capabilities[$capability] ?? null;
            $role->capabilities[$capability]   = true;
        }

        $this->roles->roles[$slug]['capabilities'] = $role->capabilities;

        return null;
    }

    /**
     * @param array<string, mixed> $args
     * @return list<string>
     */
    private function grantsOf(array $args): array
    {
        $grants = [];
        foreach ((array) ($args['grant'] ?? []) as $capability) {
            if (is_string($capability) && $capability !== '') {
                $grants[] = $capability;
            }
        }

        return $grants;
    }

    /**
     * @param array<string, mixed> $args
     * @throws InvalidDeclarationException
     */
    private function assertBuiltInArgs(string $slug, array $args): void
    {
        if (array_keys($args) !== ['grant']) {
            // phpcs:ignore WordPress.Security.EscapeOutput.ExceptionNotEscaped -- JSON for the CLI, never HTML (see phpcs.xml.dist).
            throw new InvalidDeclarationException("Role \"{$slug}\" is a built-in role: only \"grant\" is allowed, Loopress adds capabilities to it and never replaces them.");
        }

        $grant = $args['grant'] ?? null;
        // Not array_is_list(): Plugin Check reads it as WP 6.5+, Light supports 6.2.
        if (!is_array($grant) || array_values($grant) !== $grant || count($this->grantsOf($args)) !== count($grant)) {
            // phpcs:ignore WordPress.Security.EscapeOutput.ExceptionNotEscaped -- JSON for the CLI, never HTML (see phpcs.xml.dist).
            throw new InvalidDeclarationException("Role \"{$slug}\": \"grant\" must be a list of capability names.");
        }
    }

    /**
     * @param array<string, mixed> $role
     * @param array<string, ?bool> $previous
     * @return array<string, mixed>
     */
    private function withoutGrants(array $role, array $previous): array
    {
        // Not Narrow::map(): it drops integer keys, which PHP gives a numeric capability name.
        $capabilities = isset($role['capabilities']) && is_array($role['capabilities']) ? $role['capabilities'] : [];
        foreach ($previous as $capability => $before) {
            // Another plugin may have saved the capability for real since: only undo our own.
            if (($capabilities[$capability] ?? null) !== true) {
                continue;
            }

            if ($before === null) {
                unset($capabilities[$capability]);
            } else {
                $capabilities[$capability] = $before;
            }
        }
        $role['capabilities'] = $capabilities;

        return $role;
    }
}
