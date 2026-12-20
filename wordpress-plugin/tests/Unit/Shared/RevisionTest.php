<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Shared;

use Loopress\Shared\Revision;
use PHPUnit\Framework\TestCase;

class RevisionTest extends TestCase
{
    public function test_matches_compares_two_revisions(): void
    {
        $this->assertTrue(Revision::matches('abc', 'abc'));
        $this->assertFalse(Revision::matches('abc', 'abd'));
    }

    public function test_matches_a_missing_resource_only_when_none_was_expected(): void
    {
        $this->assertTrue(Revision::matches(null, null));
        $this->assertFalse(Revision::matches(null, 'abc'));
        $this->assertFalse(Revision::matches('abc', null));
    }

    public function test_a_stored_revision_that_is_not_a_string_never_matches(): void
    {
        $this->assertFalse(Revision::matches(42, '42'));
        $this->assertFalse(Revision::matches(['abc'], 'abc'));
    }
}
