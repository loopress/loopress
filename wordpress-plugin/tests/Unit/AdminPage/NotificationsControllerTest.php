<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\AdminPage;

use Brain\Monkey\Filters;
use Loopress\AdminPage\NotificationsController;
use Loopress\Tests\Unit\BrainMonkeyTestCase;

class NotificationsControllerTest extends BrainMonkeyTestCase
{
    public function test_it_counts_what_the_features_add_to_the_filter(): void
    {
        $items = [
            ['id' => 'a', 'status' => 'info', 'label' => 'A'],
            ['id' => 'b', 'status' => 'warning', 'label' => 'B'],
        ];
        Filters\expectApplied('loopress_notifications')->once()->with([])->andReturn($items);

        $data = (new NotificationsController())->get_notifications()->get_data();

        $this->assertSame(['count' => 2, 'items' => $items], $data);
    }

    public function test_it_is_empty_when_no_feature_adds_anything(): void
    {
        $data = (new NotificationsController())->get_notifications()->get_data();

        $this->assertSame(['count' => 0, 'items' => []], $data);
    }
}
