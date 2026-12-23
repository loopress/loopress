<?php
$scenes = get_posts(
    array(
        'post_type'      => 'interactive-scenes',
        'meta_key'       => '_featured',
        'posts_per_page' => $attributes['limit'],
    )
);
$titles = array_map(static fn (WP_Post $scene): string => $attributes['prefix'] . get_the_title($scene), $scenes);
?>
<div <?php echo get_block_wrapper_attributes(array( 'class' => 'featured-scenes' )); ?>>
    <?php foreach ( $scenes as $scene ) : ?>
        <a href="<?php echo esc_url(get_permalink($scene)); ?>"><?php echo esc_html(get_the_title($scene)); ?></a>
    <?php endforeach; ?>
    <p><?php echo esc_html(implode(', ', $titles)); ?></p>
</div>
