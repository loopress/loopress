<?php

declare(strict_types=1);

use Loopress\Hooks\Attribute\Action;
use Loopress\Hooks\Attribute\Filter;

class ContentHooks
{
    #[Filter('the_content', priority: 20)]
    public function appendNotice(string $content): string
    {
        return $content . '<p>Thanks for reading!</p>';
    }

    #[Action('save_post')]
    public function onSave(int $postId): void
    {
        delete_transient('content_hooks_' . $postId);
    }
}
