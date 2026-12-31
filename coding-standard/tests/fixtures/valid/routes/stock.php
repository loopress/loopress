<?php

declare(strict_types=1);

use Loopress\Api\Attribute\Permission;

class Stock
{
    // Two shapes level 8 flags without the preset's exceptions: an array with no described
    // content, and the columns of a row $wpdb returns.
    #[Permission(public: true)]
    public function get(): array
    {
        global $wpdb;
        $names = array();
        // phpcs:ignore WordPress.DB.DirectDatabaseQuery -- no WordPress function lists them
        foreach ($wpdb->get_results("SELECT post_title FROM {$wpdb->posts} LIMIT 10") as $row) {
            $names[] = $row->post_title;
        }

        return $names;
    }
}
