<?php

add_filter(
    'woocommerce_get_price_html',
    static function ( string $price ): string {
        return '<span class="price">' . $price . '</span>';
    }
);
