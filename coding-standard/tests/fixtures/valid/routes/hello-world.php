<?php

declare(strict_types=1);

use Loopress\Api\Attribute\Permission;

class HelloWorld
{
    #[Permission(capability: 'manage_options')]
    public function get(WP_REST_Request $request): WP_REST_Response|WP_Error
    {
        $postId = (int) $request->get_param('post_id');
        $post   = get_post($postId);

        if (null === $post) {
            return new WP_Error('not_found', 'No post with that id.', array( 'status' => 404 ));
        }

        return new WP_REST_Response(array( 'title' => get_the_title($post) ));
    }
}
