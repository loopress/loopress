---
"@loopress/wordpress-plugin": minor
---

Prepares the move to PHP 8.3. A site still on PHP 8.2 now sees a warning on the Loopress admin page: from its first release of January 2027, the plugin needs PHP 8.3 or newer, since PHP 8.2 gets no security fixes after December 31, 2026. Nothing changes on such a site until then. From that release on, it keeps the version installed and stops receiving updates until it moves to PHP 8.3: Loopress Full now tells WordPress the minimum PHP of each release, so WordPress does not offer or auto-install a release the server cannot run, Loopress Full refuses to download one whatever starts the update, its admin page asks for a PHP upgrade instead of offering it, and a release whose minimum cannot be read is not offered. `loopress.php` declares `Requires PHP`, and below that version the plugin stays inactive with an admin notice instead of a fatal error.
