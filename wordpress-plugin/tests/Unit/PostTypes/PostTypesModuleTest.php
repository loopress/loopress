<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\PostTypes;

use Brain\Monkey\Functions;
use Loopress\PostTypes\PostTypesModule;
use Loopress\PostTypes\Service\PostMetaService;
use Loopress\PostTypes\Service\PostTypeService;
use Loopress\PostTypes\Service\RoleService;
use Loopress\PostTypes\Service\TaxonomyService;
use Loopress\Shared\AutoloadedOptions;
use Loopress\Tests\Unit\BrainMonkeyTestCase;
use Loopress\Tests\Unit\RecordsHooks;

class PostTypesModuleTest extends BrainMonkeyTestCase
{
    use RecordsHooks;

    protected function setUp(): void
    {
        parent::setUp();
        Functions\when('did_action')->justReturn(0);
        $this->recordFilters(AutoloadedOptions::FILTER);
        (new PostTypesModule(new PostTypeService(), new TaxonomyService(), new PostMetaService(), new RoleService()))->boot();
    }

    // Created at 1: an insert that races a declaration save can then only cause one extra flush,
    // never drop the one that save asked for.
    public function test_the_rewrite_flush_flag_is_created_pending(): void
    {
        $defaults = $this->applyFilter(AutoloadedOptions::FILTER, []);

        $this->assertIsArray($defaults);
        $this->assertSame(1, $defaults[PostTypeService::FLUSH_OPTION]);
    }
}
