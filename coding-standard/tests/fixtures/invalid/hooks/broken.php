<?php

declare(strict_types=1);

class BrokenHooks
{
    public function title(int $postId): string
    {
        // Wrong argument type (PHPStan) and an unescaped echo (PHPCS).
        echo $_GET['name'];

        return get_the_title(array( $postId ));
    }
}
