<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Acf;

use Loopress\Acf\AcfShape;
use Loopress\Tests\Unit\BrainMonkeyTestCase;
use PHPUnit\Framework\Attributes\DataProvider;

class AcfShapeTest extends BrainMonkeyTestCase
{
    /**
     * @param array<string, mixed> $field
     * @return array<string, mixed>
     */
    private static function groupWith(array $field): array
    {
        return ['key' => 'group_x', 'fields' => [$field + ['key' => 'field_x']]];
    }

    /** @return array<string, array{string, array<string, mixed>, string}> */
    public static function malformed(): array
    {
        $group  = 'acf-field-group';
        $layout = static fn(mixed $value): array => self::groupWith(['type' => 'flexible_content', 'layouts' => $value]);

        return [
            'fields as text'          => [$group, ['fields' => 'x'], '"fields" must be a list of fields.'],
            'fields null'             => [$group, ['fields' => null], '"fields" must be a list of fields.'],
            'a field as text'         => [$group, ['fields' => [['key' => 'field_a'], 'x']], '"fields[1]" must be an object.'],
            'a field without a key'   => [$group, ['fields' => [['name' => 'a']]], '"fields[0]" has no "key".'],
            'a label as a list'       => [$group, self::groupWith(['label' => ['x']]), '"fields[0].label" must be text.'],
            'a title as a list'       => [$group, ['title' => []], '"title" must be text.'],
            'location as text'        => [$group, ['location' => 'x'], '"location" must be a list of groups, each a list of rules.'],
            'location without groups' => [$group, ['location' => [['param' => 'post_type', 'operator' => '==', 'value' => 'post']]], '"location" must be a list of groups, each a list of rules.'],
            'location group as text'  => [$group, ['location' => ['x']], '"location" must be a list of groups, each a list of rules.'],
            'location rule empty'     => [$group, ['location' => [['']]], '"location" must be a list of groups, each a list of rules.'],
            'conditional logic'       => [$group, self::groupWith(['conditional_logic' => 1]), '"fields[0].conditional_logic" must be a list of groups, each a list of rules.'],
            'conditional logic group' => [$group, self::groupWith(['conditional_logic' => ['x']]), '"fields[0].conditional_logic" must be a list of groups, each a list of rules.'],
            'repeater sub fields'     => [$group, self::groupWith(['type' => 'repeater', 'sub_fields' => 'x']), '"fields[0].sub_fields" must be a list of fields.'],
            'group sub field'         => [$group, self::groupWith(['type' => 'group', 'sub_fields' => ['x']]), '"fields[0].sub_fields[0]" must be an object.'],
            'layouts as text'         => [$group, $layout('x'), '"fields[0].layouts" must hold the layouts, each an object.'],
            'a layout as text'        => [$group, $layout(['hero' => 'x']), '"fields[0].layouts[hero]" must be an object.'],
            'a layout sub field'      => [$group, $layout(['hero' => ['sub_fields' => ['x']]]), '"fields[0].layouts[hero].sub_fields[0]" must be an object.'],
            'post type labels'        => ['acf-post-type', ['labels' => null], '"labels" must be an object.'],
            'post type taxonomies'    => ['acf-post-type', ['taxonomies' => [['genre']]], '"taxonomies" must be a list of names.'],
            'taxonomy name'           => ['acf-taxonomy', ['taxonomy' => ['genre']], '"taxonomy" must be text.'],
            'taxonomy labels'         => ['acf-taxonomy', ['labels' => 'Genres'], '"labels" must be an object.'],
            'taxonomy post types'     => ['acf-taxonomy', ['object_type' => [['book']]], '"object_type" must be a list of names.'],
            'options page slug'       => ['acf-ui-options-page', ['menu_slug' => ['x']], '"menu_slug" must be text.'],
        ];
    }

    /** @param array<string, mixed> $data */
    #[DataProvider('malformed')]
    public function test_names_what_acf_cannot_read(string $postType, array $data, string $problem): void
    {
        $this->assertSame($problem, AcfShape::problem($postType, $data));
    }

    /** @return array<string, array{string, array<string, mixed>}> */
    public static function readable(): array
    {
        $group = 'acf-field-group';
        $rule  = ['param' => 'post_type', 'operator' => '==', 'value' => 'post'];

        return [
            'only a key'               => [$group, ['key' => 'group_x']],
            'null settings'            => [$group, ['title' => null, 'location' => null, 'fields' => []]],
            'empty location groups'    => [$group, ['location' => [[], null, [null], [$rule]]]],
            'location rules ACF drops' => [$group, ['location' => [[null, false, 0, $rule]]]],
            'location groups by name'  => [$group, ['location' => ['group_0' => ['rule_0' => $rule]]]],
            'no conditional logic'     => [$group, self::groupWith(['conditional_logic' => 0])],
            'older conditional logic'  => [$group, self::groupWith(['conditional_logic' => [['field' => 'field_a', 'operator' => '==', 'value' => '1']]])],
            'layouts as a list'        => [$group, self::groupWith(['type' => 'flexible_content', 'layouts' => [['key' => 'layout_a', 'sub_fields' => [['key' => 'field_a']]], null]])],
            'null layouts'             => [$group, self::groupWith(['type' => 'flexible_content', 'layouts' => null])],
            'null sub fields'          => [$group, self::groupWith(['type' => 'repeater', 'sub_fields' => null])],
            'unused sub fields'        => [$group, self::groupWith(['type' => 'text', 'sub_fields' => 'x', 'layouts' => 'x'])],
            'a minimal post type'      => ['acf-post-type', ['key' => 'post_type_x', 'taxonomies' => 'genre']],
            'a taxonomy'               => ['acf-taxonomy', ['labels' => [], 'object_type' => ['book']]],
            'an options page'          => ['acf-ui-options-page', ['menu_slug' => 'settings', 'position' => null]],
        ];
    }

    /** @param array<string, mixed> $data */
    #[DataProvider('readable')]
    public function test_accepts_what_acf_reads(string $postType, array $data): void
    {
        $this->assertNull(AcfShape::problem($postType, $data));
    }
}
