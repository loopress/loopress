<?php

declare(strict_types=1);

namespace Loopress\Acf;

/**
 * Finds what ACF cannot read in an object. ACF checks nothing it is given: it stops on a PHP error,
 * and a post type, a taxonomy or an options page it saved anyway stops every page of the site, as
 * ACF registers them on each request. Only the shapes that do this are refused, ACF fills in or
 * ignores the rest.
 */
final class AcfShape
{
    /** What ACF uses as text: an object or a list there is a PHP error. */
    private const array TEXT = [
        'acf-field-group'     => ['title'],
        'acf-post-type'       => ['title', 'post_type'],
        'acf-taxonomy'        => ['title', 'taxonomy'],
        'acf-ui-options-page' => ['title', 'page_title', 'menu_title', 'menu_slug', 'parent_slug', 'capability'],
    ];

    /** The post types of a taxonomy, and the reverse. */
    private const array NAMES = ['acf-post-type' => 'taxonomies', 'acf-taxonomy' => 'object_type'];

    /**
     * @param array<string, mixed> $data
     * @return string|null what to fix, null when ACF can read the object
     */
    public static function problem(string $postType, array $data): ?string
    {
        return self::textProblem($data, self::TEXT[$postType] ?? [], '')
            ?? match ($postType) {
                'acf-field-group'               => self::fieldGroupProblem($data),
                'acf-post-type', 'acf-taxonomy' => self::declaredTypeProblem($data, self::NAMES[$postType]),
                default                         => null,
            };
    }

    /** @param array<string, mixed> $data */
    private static function declaredTypeProblem(array $data, string $names): ?string
    {
        if (array_key_exists('labels', $data) && !is_array($data['labels'])) {
            return '"labels" must be an object.';
        }

        $list = $data[$names] ?? null;

        return is_array($list) && array_filter($list, 'is_array') !== [] ? "\"{$names}\" must be a list of names." : null;
    }

    /** @param array<string, mixed> $data */
    private static function fieldGroupProblem(array $data): ?string
    {
        if (array_key_exists('fields', $data)) {
            $problem = self::fieldsProblem($data['fields'], 'fields');
            if ($problem !== null) {
                return $problem;
            }
        }

        return self::ruleGroupsProblem($data['location'] ?? null, 'location', true);
    }

    private static function fieldsProblem(mixed $fields, string $path): ?string
    {
        if (!is_array($fields)) {
            return "\"{$path}\" must be a list of fields.";
        }

        foreach ($fields as $index => $field) {
            $problem = self::fieldProblem($field, "{$path}[{$index}]");
            if ($problem !== null) {
                return $problem;
            }
        }

        return null;
    }

    private static function fieldProblem(mixed $field, string $path): ?string
    {
        if (!is_array($field)) {
            return "\"{$path}\" must be an object.";
        }
        if (!isset($field['key'])) {
            return "\"{$path}\" has no \"key\".";
        }

        $type = $field['type'] ?? null;

        return self::textProblem($field, ['key', 'name', 'label', 'type'], "{$path}.")
            ?? self::ruleGroupsProblem($field['conditional_logic'] ?? null, "{$path}.conditional_logic", false)
            ?? match (true) {
                ($type === 'repeater' || $type === 'group') && isset($field['sub_fields']) => self::fieldsProblem($field['sub_fields'], "{$path}.sub_fields"),
                $type === 'flexible_content' && isset($field['layouts'])                   => self::layoutsProblem($field['layouts'], "{$path}.layouts"),
                default                                                                    => null,
            };
    }

    private static function layoutsProblem(mixed $layouts, string $path): ?string
    {
        if (!is_array($layouts)) {
            return "\"{$path}\" must hold the layouts, each an object.";
        }

        foreach ($layouts as $name => $layout) {
            if ($layout !== null && !is_array($layout)) {
                return "\"{$path}[{$name}]\" must be an object.";
            }
            $problem = isset($layout['sub_fields']) ? self::fieldsProblem($layout['sub_fields'], "{$path}[{$name}].sub_fields") : null;
            if ($problem !== null) {
                return $problem;
            }
        }

        return null;
    }

    // `location` and `conditional_logic`: a list of groups, each a list of rules. ACF skips an
    // empty value or group, and only reads the rules of a location while it saves: it drops a null,
    // false or 0 rule, but stops on an empty text.
    private static function ruleGroupsProblem(mixed $groups, string $path, bool $readsRules): ?string
    {
        $problem = "\"{$path}\" must be a list of groups, each a list of rules.";
        if (!is_array($groups)) {
            return (bool) $groups ? $problem : null;
        }

        foreach (array_filter($groups, static fn(mixed $group): bool => (bool) $group) as $group) {
            if (!is_array($group) || ($readsRules && array_filter($group, static fn(mixed $rule): bool => !is_array($rule) && !in_array($rule, [null, false, 0], true)) !== [])) {
                return $problem;
            }
        }

        return null;
    }

    /**
     * @param array<array-key, mixed> $data
     * @param list<string> $names
     */
    private static function textProblem(array $data, array $names, string $path): ?string
    {
        foreach ($names as $name) {
            if (is_array($data[$name] ?? null)) {
                return "\"{$path}{$name}\" must be text.";
            }
        }

        return null;
    }
}
