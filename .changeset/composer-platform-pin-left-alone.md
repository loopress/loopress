---
"@loopress/wordpress-plugin": minor
---

Loopress no longer writes `config.platform.php` into the site's `composer.json`: a new file has no pin, an existing pin is kept, and the "Set to PHP" button and its `POST /composer/fix-platform` route are gone. Two environments on different PHP patch versions can now hold the same `composer.json`. Diagnostics only flag a pin higher than the server's PHP; a lower pin is yours to choose.
