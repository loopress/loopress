<?php

declare(strict_types=1);

class DeletedPost
{
    public function get(WP_REST_Request $request): string
    {
        // get_post() gives nothing back for a deleted post (PHPStan, from level 8).
        return get_post((int) $request->get_param('id'))->post_title;
    }
}
