<?php

declare(strict_types=1);

class BrokenHooks
{
    public function title(int $postId, string $label): string
    {
        // Wrong argument type (PHPStan) and an unescaped echo (PHPCS).
        echo $label;

        return get_the_title(array( $postId ));
    }
}
