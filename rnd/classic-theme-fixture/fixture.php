<?php
/**
 * The "inherited site" fixture of the classic theme research: a classic parent with a hand-written
 * child, the way sites are found in the wild. Throwaway, run it on a disposable site only.
 *
 * Usage (parent: storefront, astra or twentyseventeen, installed first): see build.sh.
 */
$parentTheme = '@@PARENT@@';
$map = [
    // function_exists()-guarded parent function the child overrides, and whether the parent loads the child's style.css itself.
    'storefront'      => ['storefront_credit', true],
    'twentyseventeen' => ['twentyseventeen_posted_on', true],
    'astra'           => ['astra_entry_footer', false],
];
[$pluggable, $parentLoadsChildCss] = $map[$parentTheme];
$dir = get_theme_root() . "/{$parentTheme}-acme";
$enqueue = $parentLoadsChildCss ? '' : "    wp_enqueue_style('acme', get_stylesheet_uri(), [], '1.0');\n";
// Twenty Seventeen loses its own stylesheet once a child is active: the usual hand-written fix.
if ($parentTheme === 'twentyseventeen') {
    $enqueue = "    wp_enqueue_style('acme-parent', get_template_directory_uri() . '/style.css');\n";
}
$files = [
    'style.css' => "/*\nTheme Name: Acme\nTemplate: {$parentTheme}\nVersion: 1.0\nText Domain: acme\n*/\nbody { --fixture-css: 1; }\n",
    'functions.php' => <<<PHP
<?php
require_once get_stylesheet_directory() . '/inc/setup/helpers.php';
add_action('wp_enqueue_scripts', function () {
{$enqueue}    wp_enqueue_script('acme', get_stylesheet_directory_uri() . '/assets/js/acme.js', [], '1.0', true);
}, 20);
add_action('after_setup_theme', function () { add_image_size('acme-card', 640, 400, true); }, 20);
add_filter('the_content', function (\$content) { return \$content . '<!--FIX:hook:' . acme_helper() . '-->'; });
// Overrides a pluggable function of the parent: works only because a child's functions.php loads first.
function {$pluggable}() { echo '<!--FIX:pluggable-->'; }
PHP,
    'inc/setup/helpers.php' => "<?php\nfunction acme_helper() { return 'nested-inc'; }\n",
    'header.php' => "<!doctype html>\n<html <?php language_attributes(); ?>>\n<head><meta charset=\"<?php bloginfo('charset'); ?>\"><?php wp_head(); ?></head>\n<body <?php body_class(); ?>><?php wp_body_open(); ?>\n<!--FIX:header--><header><?php bloginfo('name'); ?></header>\n",
    'single.php' => "<?php get_header(); ?>\n<!--FIX:single-->\n<?php while (have_posts()) { the_post(); get_template_part('template-parts/acme', 'notice'); the_title('<h1>', '</h1>'); the_content(); {$pluggable}(); } ?>\n<?php get_footer();\n",
    'template-parts/acme-notice.php' => "<p class=\"acme-notice\"><!--FIX:part-->Acme notice</p>\n",
    'page-templates/wide.php' => "<?php\n/* Template Name: Acme Wide */\nget_header(); ?>\n<!--FIX:page-template-->\n<?php while (have_posts()) { the_post(); the_content(); } get_footer();\n",
    'woocommerce/single-product/title.php' => "<?php\n/** @version 1.6.4 */\nthe_title('<h1 class=\"product_title entry-title\"><!--FIX:woo-->', '</h1>');\n",
    'assets/js/acme.js' => "document.documentElement.dataset.acme = '1';\n",
];
foreach ($files as $path => $content) {
    wp_mkdir_p(dirname("{$dir}/{$path}"));
    file_put_contents("{$dir}/{$path}", $content);
}
$page = get_page_by_path('acme-wide');
$id = $page ? $page->ID : wp_insert_post(['post_type' => 'page', 'post_status' => 'publish', 'post_title' => 'Acme wide', 'post_name' => 'acme-wide', 'post_content' => '<p>Wide</p>']);
update_post_meta($id, '_wp_page_template', 'page-templates/wide.php');
wp_clean_themes_cache();
echo "{$parentTheme}-acme written, page {$id} uses its template\n";
