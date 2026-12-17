<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\PostTypes\Module;

use Brain\Monkey;
use Brain\Monkey\Functions;
use Loopress\Infrastructure\AutoloadedOptions;
use Loopress\PostTypes\Module\PostTypesModule;
use Loopress\PostTypes\Service\PostMetaService;
use Loopress\PostTypes\Service\PostTypeService;
use Loopress\PostTypes\Service\RoleService;
use Loopress\PostTypes\Service\TaxonomyService;
use Loopress\Tests\Unit\RecordsHooks;
use PHPUnit\Framework\TestCase;

class PostTypesModuleTest extends TestCase
{
    use RecordsHooks;

    protected function setUp(): void
    {
        parent::setUp();
        Monkey\setUp();
        Functions\when('did_action')->justReturn(0);
        $this->recordFilters(AutoloadedOptions::FILTER);
        (new PostTypesModule(new PostTypeService(), new TaxonomyService(), new PostMetaService(), new RoleService()))->boot();
    }

    protected function tearDown(): void
    {
        Monkey\tearDown();
        parent::tearDown();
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
