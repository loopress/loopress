<?php
/**
 * Plugin Name: Loopress e2e fixture, psr/container 1.0
 * Description: Another plugin bundling psr/container 1.0 unprefixed and declaring it at include time, before Loopress loads. Installed by loopress/e2e/autoload-isolation.spec.ts only.
 * Version: 1.0.0
 */

// psr/container 1.0.0 (MIT, PHP-FIG), as a plugin's own vendor/ would declare it: untyped
// get()/has(), incompatible with the 2.x that php-di needs.
namespace Psr\Container {
    if (!interface_exists(ContainerInterface::class, false)) {
        interface ContainerExceptionInterface
        {
        }

        interface NotFoundExceptionInterface extends ContainerExceptionInterface
        {
        }

        interface ContainerInterface
        {
            public function get($id);

            public function has($id);
        }
    }
}

namespace {
    defined('ABSPATH') || exit;

    final class Loopress_E2e_Fixture_Container implements \Psr\Container\ContainerInterface
    {
        public function get($id)
        {
            return null;
        }

        public function has($id)
        {
            return false;
        }
    }
}
