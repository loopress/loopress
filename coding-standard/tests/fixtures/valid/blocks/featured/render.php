<?php
$scenes = get_posts(
    array(
        'post_type'      => 'interactive-scenes',
        'meta_key'       => '_featured',
        'posts_per_page' => $attributes['limit'],
    )
);
?>
<div <?php echo get_block_wrapper_attributes(array( 'class' => 'featured-scenes' )); ?>>
    <?php foreach ( $scenes as $scene ) : ?>
        <a href="<?php echo esc_url(get_permalink($scene)); ?>"><?php echo esc_html(get_the_title($scene)); ?></a>
    <?php endforeach; ?>
</div>
