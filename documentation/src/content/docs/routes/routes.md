---
title: Writing REST Routes
description: The complete reference for REST REST route files, request handling, responses, authentication, CORS, namespaces, and the security model.
edition: full
---

<<<<<<< Updated upstream
A REST route file is a plain PHP file in your project's `routes/` directory. Pushed with [`lps route push`](/routes/#commands), each file becomes one REST route on the site. This page is the complete reference for what a REST route file can do.
=======
A REST route file is a plain PHP file in your project's `routes/` directory. Deployed with [`lps route push`](/routes/cli/), each file becomes one REST route on the site. This page is the complete reference for what a REST route file can do.
>>>>>>> Stashed changes

:::tip
Since these files call WordPress functions from a repo where WordPress isn't installed, set up [WordPress stubs](/editor-setup/) once to get autocomplete and static analysis in your editor. The same page covers the [`loopress/php-attributes`](/editor-setup/#loopress-attribute-classes) package, which resolves the `#[Permission]` attribute used for authentication below.
:::

## Anatomy of a REST route file

```php
<?php

declare(strict_types=1);

class HelloWorld
{
    public function get(): array
    {
        return ['message' => 'Hello, world!'];
    }
}
```

Saved as `routes/hello-world.php` and pushed, this file answers at:

```
https://example.com/wp-json/loopress-api/v1/hello-world
```

Two things tie everything together:

| Element | Rule | Example |
|---------|------|---------|
| Filename | Lowercase kebab-case path segments (letters, digits, hyphens), optionally nested in subdirectories, `.php` extension | `hello-world.php` |
| Route | The path without extension, under the [namespace](#the-route-namespace). A nested `index.php` answers at its directory's path | `/loopress-api/v1/hello-world` |

**A nested `index.php` is its directory's route.** `routes/orders/index.php` answers at `/loopress-api/v1/orders`, the same way `routes/orders/[order_id]/index.php` answers at `/loopress-api/v1/orders/482`. It's a convenience for grouping a resource's files in one directory, not a second way to declare a route: `routes/orders.php` and `routes/orders/index.php` resolve to the same path, so pushing both is rejected. At the root, `routes/index.php` is reserved (the directory's own anti-listing guard, and `/loopress-api/v1/` is already the namespace's discovery index): give the file a name instead.

**The class can be named anything.** There's no filename-to-class-name formula to get right: the plugin reads the file to find out what class it declares (via PHP's own tokenizer, never by executing the file), so `HelloWorld`, `Handler`, or anything else all work identically. The one rule that matters: **exactly one class per file**. Zero classes, or more than one, is rejected.

Several structural requirements are enforced at push time, with a clear error if any fails:

- The file must contain `declare(strict_types=1);` exactly once. More than once (even inside a comment) or zero times is rejected.
- The file must declare exactly one class. `lps route push` rejects zero or several immediately, before anything is written; put code shared between several REST route files in [`lib/`](#sharing-code-between-route-files-and-snippets) instead of a second class in the same file.
- Nothing may run outside the class: only its namespace, `use` imports and attributes. That includes an `ABSPATH` guard, which the plugin [adds on push](#where-files-live-on-the-server) itself.
- The class name must not already be taken by another `routes/` file, WordPress core, or another active plugin. `lps route push` checks all three and rejects the push immediately if any collide.
- Every path segment must match the kebab-case pattern, or be a dynamic segment (see below), and the file can't be a root `routes/index.php`. The CLI checks this before uploading, so a bad filename fails with an explicit message instead of a network error.
<<<<<<< Updated upstream
- Two files can't resolve to the same route: `routes/orders.php` next to `routes/orders/index.php` is rejected at push time. A file put there some other way (Git, rsync) that collides is skipped when routes load and reported by [`lps route list`](/routes/#commands).
=======
- Two files can't resolve to the same route: `routes/orders.php` next to `routes/orders/index.php` is rejected at push time. A file deployed some other way (Git, rsync) that collides is skipped when routes load and reported by [`lps route list`](/routes/cli/).
>>>>>>> Stashed changes
- Each file must be at most 512 KB. A single-class REST route file is never legitimately near that; the cap keeps an oversized file from exhausting memory when the plugin tokenises and loads it. Raise it with the `loopress_max_file_bytes` filter (`add_filter('loopress_max_file_bytes', fn($bytes, $subdir) => $subdir === 'api' ? 1024 * 1024 : $bytes, 10, 2)`) if you genuinely need to.

## Dynamic path segments

A segment wrapped in brackets, `[order_id]`, matches anything in that position and passes it through as a request param. The name inside the brackets follows PHP identifier rules (must start with a letter or underscore, since it becomes a named capture group internally), the same charset `$request->get_param()` needs anyway:

```php
<?php

declare(strict_types=1);

// routes/invoice-pdf/[order_id].php

class InvoicePdf
{
    public function get(WP_REST_Request $request): array
    {
        return ['order_id' => $request->get_param('order_id')];
    }
}
```

Answers at `/loopress-api/v1/invoice-pdf/482`, `/loopress-api/v1/invoice-pdf/anything-else`, and so on, `order_id` available through `$request->get_param('order_id')` exactly like a query param. A route can have more than one dynamic segment, nested at any depth: `routes/orders/[order_id]/items/[item_id].php` gives both `order_id` and `item_id`, class named however you like, same as any other REST route file.

There's no catch-all segment (no `[...path]`): every segment, dynamic or not, is explicit and named. A route always has a fixed, predictable number of segments.

## HTTP verbs

The class exposes one public method per HTTP verb it handles:

| Method | HTTP verb |
|--------|-----------|
| `get()` | GET |
| `post()` | POST |
| `put()` | PUT |
| `patch()` | PATCH |
| `delete()` | DELETE |

Only the verbs implemented as **public** methods are registered. A private or protected method is ignored, and every unimplemented verb is left off the route entirely, so WordPress answers it with its standard "no route" error.

One file can serve several verbs:

```php
<?php

declare(strict_types=1);

class Item
{
    public function get(): array
    {
        return ['items' => get_option('my_items', [])];
    }

    public function post(WP_REST_Request $request): array
    {
        $items   = get_option('my_items', []);
        $items[] = sanitize_text_field($request->get_param('name'));
        update_option('my_items', $items);

        return ['items' => $items];
    }
}
```

:::note
Looking for scheduled tasks (`#[Cron]`), or to bind WordPress actions and filters? That's a separate `hooks/` directory now, see [Hooks](/hooks/).
:::

## Handling the request

Each verb method receives the standard [`WP_REST_Request`](https://developer.wordpress.org/reference/classes/wp_rest_request/) object as its first argument. Declare the parameter if you need it, omit it if you don't, both signatures work:

```php
public function get(): array                        // no request data needed
public function post(WP_REST_Request $request): array  // reads params or body
```

Everything `WP_REST_Request` offers is available:

```php
public function post(WP_REST_Request $request): array
{
    $id     = $request->get_param('id');        // query string or body, merged
    $body   = $request->get_json_params();      // decoded JSON body
    $header = $request->get_header('x-signature');

    return ['received' => $id];
}
```

## Responses

Return values go through WordPress's standard REST serialization, so all the usual shapes work:

| Return | Result |
|--------|--------|
| `array` | JSON-encoded, status 200 |
| `WP_REST_Response` | Full control over status code and headers |
| `WP_Error` | JSON error body, with the status from the error data |

```php
public function post(WP_REST_Request $request): WP_REST_Response|WP_Error
{
    $name = $request->get_param('name');

    if (!is_string($name) || $name === '') {
        return new WP_Error('missing_name', 'The name parameter is required.', ['status' => 400]);
    }

    return new WP_REST_Response(['created' => $name], 201);
}
```

### Streaming a file instead of JSON

The three shapes above all go through WordPress's standard REST serialization. For binary output, that's usually fine as base64 inside the JSON body, see the [cookbook](/cookbook/) for image, QR code, and spreadsheet examples that do exactly that, useful when the consumer is your own frontend turning the response straight into a `data:` URI.

When the consumer is a browser navigating to the URL directly, or a tool like `curl -o`, a real download needs real headers and raw bytes, not JSON. Nothing about a REST route file forces a return value through `WP_REST_Response`: a verb method can send its own headers, echo raw bytes, and `exit` before WordPress gets a chance to serialize anything.

```php
public function get(WP_REST_Request $request): void
{
    $postId = (int) $request->get_param('post_id');
    // ... build $pdfBytes ...

    header('Content-Type: application/pdf');
    header('Content-Disposition: attachment; filename="' . sanitize_title($filename) . '.pdf"');
    echo $pdfBytes;
    exit;
}
```

See [Rendering a WordPress Post as a Downloadable PDF](/cookbook/documents-and-files/post-to-pdf-dompdf-wordpress-rest-api/) for a full working example, `permission()`, `wp_die()` on a missing post, and all.

## Authentication and permissions

By default, every route is **closed**: it requires an authenticated user with the `manage_options` capability, the same check the Loopress management endpoints use. Two ways to satisfy it:

- An [application password](/application-passwords/) for an administrator account, via HTTP Basic auth (what the CLI itself uses)
- A logged-in admin session with a REST nonce (requests from the WordPress admin)

To change who can call a route, add a public `permission(WP_REST_Request $request): bool` method. It replaces the default check for every verb in the file, and is called directly by WordPress when the route is dispatched, so it can inspect headers, params, or anything else on the request:

```php
// Public route, no authentication
public function permission(WP_REST_Request $request): bool
{
    return true;
}
```

```php
// Any logged-in user
public function permission(WP_REST_Request $request): bool
{
    return is_user_logged_in();
}
```

```php
// A shared secret in a header, e.g. for a webhook
public function permission(WP_REST_Request $request): bool
{
    return hash_equals((string) get_option('my_webhook_secret'), (string) $request->get_header('x-webhook-secret'));
}
```

Returning `false` produces WordPress's standard `rest_forbidden` response.

Defensive behavior, so a mistake never breaks the site: if `permission()` throws, the request it was checking is denied (fails closed, same as returning `false`) and the error is logged. The route itself stays registered and keeps working for every other request, only the request that hit the throw is affected.

### Different permissions per verb, with `#[Permission]`

`permission()` applies to every verb in the file. When a file needs a different check per verb, for instance a public `get()` next to an admin-only `post()`, use the `#[Permission]` attribute instead, on a verb method or on the class:

```php
use Loopress\Api\Attribute\Permission;

class Item
{
    #[Permission(public: true)]
    public function get(): array
    {
        return ['items' => get_option('my_items', [])];
    }

    #[Permission(capability: 'edit_posts')]
    public function post(WP_REST_Request $request): array
    {
        // ...
    }
}
```

A `#[Permission]` on the class applies to every verb that doesn't have its own, a `#[Permission]` on a verb method overrides it for that verb only. Resolution order, most specific first: attribute on the verb, attribute on the class, the file's `permission()` method, the closed `manage_options` default.

`callback` points to the actual check instead of a fixed capability, either a local method name or a shared static method for logic reused across several REST route files:

```php
#[Permission(callback: 'checkSignature')]
public function post(WP_REST_Request $request): array { /* ... */ }

public function checkSignature(WP_REST_Request $request): bool
{
    return hash_equals((string) get_option('my_webhook_secret'), (string) $request->get_header('x-webhook-secret'));
}
```

```php
#[Permission(callback: [SharedChecks::class, 'requireApiKey'])] // SharedChecks::requireApiKey must be static
class Webhook { /* ... */ }
```

Same fail-closed behavior as `permission()`: a throwing `callback` denies the request and logs the error instead of breaking the site.

### The blast radius of a public route

`#[Permission(public: true)]` (or a `permission()` that returns `true`) makes the route's code run for **anyone on the internet, with no authentication**. Whatever the verb method does, reading options, making outbound requests, touching the database, is then an unauthenticated capability. Treat a public route like a public-facing endpoint you wrote from scratch: validate every input, and never assume the caller is trusted.

Because a single attribute flips this, Loopress surfaces it:

- `lps route push` prints a warning for each route it just pushed that is public.
- `lps route list` badges public routes `[PUBLIC]` (and `lps route list --json` includes `"public": true`).
- The plugin's **REST routes** admin tab shows a red **Public** badge on the row.

Detection is lexical (it reads the file's tokens, it never runs the file), so it has two blind spots it does not warn about: an aliased import of the attribute (`use Loopress\Api\Attribute\Permission as P; #[P(public: true)]`), and a `permission()` method whose body returns `true`. Both are more deliberate than adding one attribute; write the attribute in its plain form if you want the warning.

### Hiding a route from the discovery index

`/wp-json/{namespace}` lists every route registered in it, each with its accepted methods and args, the standard way a client discovers what's available. That's useful for an ordinary REST resource, and actively unhelpful for a route whose response shape isn't fixed, a GraphQL endpoint answering whatever the request's query describes, or one that isn't JSON at all, an HTML page like a GraphiQL playground. `#[Hidden]` on the class excludes every verb in the file from that index:

```php
use Loopress\Api\Attribute\Hidden;

#[Hidden]
class Graphql
{
    public function post(WP_REST_Request $request): array
    {
        // ...
    }
}
```

The route itself is unaffected, it still dispatches and responds exactly as before, `#[Hidden]` only sets `show_in_index => false` on its registered endpoints, the same flag `WP_REST_Server::get_index()` checks natively. WordPress itself supports `show_in_index` per verb; `#[Hidden]` is class-level only because Loopress reads it once per REST route file and applies it to every verb that file implements, not because WordPress lacks the per-verb granularity.

## Response headers and CORS

Two ways to set headers, depending on whether they vary per verb or apply to the whole route.

### Per-verb headers

Return a `WP_REST_Response` and call `header()` on it. This is the right place for anything that depends on the specific request, a cache directive that varies with the resource, a content-disposition on a download, and so on:

```php
public function get(WP_REST_Request $request): WP_REST_Response
{
    $response = new WP_REST_Response(['order_id' => $request->get_param('order_id')]);
    $response->header('Cache-Control', 'private, max-age=60');

    return $response;
}
```

### Route-wide headers, including the OPTIONS preflight

Add a public `headers()` method returning a map of header name to value. The headers are sent on **every** request to the route, including the `OPTIONS` preflight that WordPress answers automatically without ever calling your verb methods, which is exactly what browser CORS needs, and exactly what a per-verb `WP_REST_Response` can't reach:

```php
public function headers(): array
{
    return [
        'Access-Control-Allow-Origin'  => 'https://app.example.com',
        'Access-Control-Allow-Methods' => 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers' => 'Content-Type, Authorization',
    ];
}
```

Only string-to-string pairs are applied, anything else in the array is ignored. If `headers()` throws, the error is logged and the request is served without the custom headers, it never breaks the response itself.

### Don't set the same header name in both places

`headers()` is applied after your verb method runs, so if the same header name appears in both a `WP_REST_Response` and `headers()`, `headers()` silently wins, even if the `WP_REST_Response` value was the more specific one. Keep the two non-overlapping: `WP_REST_Response` for whatever varies by verb or request, `headers()` strictly for what must apply route-wide, CORS being the main case.

## The route namespace

Routes register under the `loopress-api/v1` namespace by default:

```
/wp-json/loopress-api/v1/{filename}
```

The namespace is configured in the repo, with `api.namespace` in [`loopress.json`](/loopress-json/#api):

```json
{
  "api": {
    "namespace": "acme/v1"
  }
}
```

<<<<<<< Updated upstream
`lps route push` sends it before the routes, `lps route pull` writes the site's value back, `lps route diff` and `lps diff` report a difference, and `lps validate` checks the format. The plugin's **Settings** tab only shows it (see [In wp-admin](/routes/#route-namespace)). The rules:

- Format: lowercase letters, digits, and hyphens, followed by a version segment, e.g. `acme/v1` or `my-agency/v2`. Anything else is rejected.
- `loopress/v1` is reserved for Loopress's own management endpoints and cannot be chosen. `lps route push` refuses it, and a malformed value, before writing anything.
- WordPress core's namespaces (`wp/*`, `oembed/*`, `wp-site-health/*`) are refused too: a route there would replace a core endpoint. So is a namespace another plugin already registered on the site, which the site refuses when the push sends it. The namespace your own routes already use on the site still passes.
=======
`lps route push` sends it before the routes, `lps route pull` writes the site's value back, `lps route diff` and `lps diff` report a difference, and `lps validate` checks the format. The plugin's **Settings** tab only shows it (see [Admin UI](/routes/admin-ui/#route-namespace)). The rules:

- Format: lowercase letters, digits, and hyphens, followed by a version segment, e.g. `acme/v1` or `my-agency/v2`. Anything else is rejected.
- `loopress/v1` is reserved for Loopress's own management endpoints and cannot be chosen. `lps route push` refuses it, and a malformed value, before writing anything.
>>>>>>> Stashed changes
- Changing it changes every route's URL on the next request, with no redirect from the old URL. Update your consumers first.

## Using your own Composer dependencies

If the site also uses [Composer](/composer/) to manage site-wide PHP dependencies, those packages are available to `use` in your REST route files directly, no manual `require` needed (unlike in [code snippets](/composer/using-in-snippets/), where you still load the autoloader yourself):

```php
<?php

declare(strict_types=1);

use GuzzleHttp\Client;

class Webhook
{
    public function post(): array
    {
        $client = new Client();
        // ...
        return ['ok' => true];
    }
}
```

A corrupted or missing `wp-content/loopress/vendor/autoload.php` is caught and logged once, before any REST route file loads, the rest of the routes still register normally. A single package missing from an otherwise intact `vendor/` isn't caught at boot: the route registers, and the `Error` thrown by the undefined class when `get()` runs is caught by the same dispatch-time guard as any other exception in a verb method (see [Failure isolation](#failure-isolation) below). It is logged as a `Loopress routes/:` line and that request answers with a 500.

### Sharing code between REST route files (and snippets)

`wp-content/loopress/lib/` is for code reused across several REST route files, permission checks, formatters, anything that isn't a route itself. Classes there are autoloaded under the `LoopressLib\` namespace, the same `use`-and-go behavior as a Composer dependency:

```php
// wp-content/loopress/lib/SharedChecks.php
<?php

declare(strict_types=1);

namespace LoopressLib;

use WP_REST_Request;

final class SharedChecks
{
    public static function requireApiKey(WP_REST_Request $request): bool
    {
        return hash_equals((string) get_option('my_api_key'), (string) $request->get_param('api_key'));
    }
}
```

```php
use Loopress\Api\Attribute\Permission;
use LoopressLib\SharedChecks;

#[Permission(callback: [SharedChecks::class, 'requireApiKey'])]
class Webhook { /* ... */ }
```

`lib/` is never scanned for routes, it's a plain autoload target, not another `routes/`. In a [code snippet](/composer/using-in-snippets/), where the autoloader isn't loaded automatically, `require_once` the Composer autoloader first, the same one step already needed there for any Composer dependency.

## Failure isolation

A single bad REST route file can never take down the site or the rest of its REST API. Each file is loaded independently, and any of these problems skip **that file only**, with a line in the PHP error log prefixed `Loopress routes/:` explaining why:

- A parse error or fatal error while loading the file
- A file that doesn't declare exactly one class (zero, or more than one)
- A class name that is already taken by WordPress core, another plugin, or another REST route file
- A file over the 512 KB size limit, or a whole `routes/` directory over 8 MB total (a last-resort guard against a runaway directory; both are adjustable with the `loopress_max_file_bytes` and `loopress_max_files_total_bytes` filters). A push that would take the directory over the total is refused with a 413 and nothing is written. A file skipped this way is not returned by `lps route pull`.

Every other REST route file keeps working, and so does everything else on the site. A throwing `permission()` is a different, narrower failure mode, not a load failure: the file still loads and the route stays registered, only the individual request that hit the throw is denied, see [Authentication and permissions](#authentication-and-permissions).

<<<<<<< Updated upstream
A skipped file also shows up as a warning in the plugin's **REST routes** admin tab (see [In wp-admin](/routes/#in-wp-admin)), with the same reason as the error log, so you don't have to go looking for it there. The warning clears itself the next time the file loads cleanly, nothing to dismiss manually.
=======
A skipped file also shows up as a warning in the plugin's **REST routes** admin tab (see [Admin UI](/routes/admin-ui/)), with the same reason as the error log, so you don't have to go looking for it there. The warning clears itself the next time the file loads cleanly, nothing to dismiss manually.
>>>>>>> Stashed changes

Most of these never make it that far: `lps route push` rejects the same problems immediately, before anything is written, so they surface as a CLI error at push time instead of a log line discovered later:

- **Invalid PHP syntax**: checked with PHP's own parser on the server, which needs no `exec` and no PHP CLI binary, then with `php -l` where it can run. The parser only parses: an error it accepts, such as a method declared twice, gets through where `php -l` cannot run, and is a fatal error the isolation above does not catch. See [what it can't catch](/safety/#what-it-cant-catch).
- **Zero or more than one class declared.**
- **A class name collision**, checked against WordPress core, every other active plugin, and every other `routes/` file already on the site.

## Where files live on the server

Pushed files are stored in `wp-content/loopress/api/`, one `{filename}.php` per route. Details that matter operationally:

- **Direct access is blocked.** `wp-content/` is publicly reachable over HTTP, so on push the plugin injects a standard `ABSPATH` guard right after the `declare` line. A direct browser request to the file exits immediately; the code only runs through the REST API. The guard is stripped again when the CLI pulls or lists files, so your local copies stay exactly as you wrote them.
- **Directory listing is blocked** by an empty `index.php` at the root of `wp-content/loopress/api/`, which is why a root `routes/index.php` route is refused.
<<<<<<< Updated upstream
- **Writes are atomic.** Files are written to a temp file and renamed, so a REST request arriving mid-push never loads a half-written file. A batch push swaps the whole directory in with a rename, keeping the previous one as `api.old-*` until the swap ends. If PHP dies between the two steps, leaving no `api/` folder, the next REST request puts the previous files back and logs it.
- **Removal goes through the product.** Because these files sit outside the plugin directory, deactivating the plugin does not delete them. Use [`lps route rm <slug>`](/routes/#commands) to remove one, or [`lps route push --prune`](/routes/#lps-route-push) to remove every route absent locally. Uninstalling the plugin (deleting it, not just deactivating) removes the whole `wp-content/loopress/` tree, REST route files included.

You never need to touch this directory: the CLI is the only intended writer, and [`lps route pull`](/routes/#commands) reconstructs your local directory from it at any time.
=======
- **Writes are atomic.** Files are written to a temp file and renamed, so a REST request arriving mid-push never loads a half-written file.
- **Removal goes through the product.** Because these files sit outside the plugin directory, deactivating the plugin does not delete them. Use [`lps route rm <slug>`](/routes/cli/#lps-api-rm) to remove one, or [`lps route push --prune`](/routes/cli/#lps-api-push) to remove every route absent locally. Uninstalling the plugin (deleting it, not just deactivating) removes the whole `wp-content/loopress/` tree, REST route files included.

You never need to touch this directory: the CLI is the only intended writer, and [`lps route pull`](/routes/cli/) reconstructs your local directory from it at any time.
>>>>>>> Stashed changes

## Related

- [Composer Packages in a WordPress REST API Route](/blog/composer-packages-wordpress-rest-api-route/)
- [Ship a Custom WordPress Endpoint Without Writing a Plugin](/blog/custom-wordpress-endpoint-without-writing-a-plugin/)
- [When a WordPress REST Route Shouldn't Return JSON](/blog/wordpress-rest-api-route-without-json/)
- [Query ACF Fields with GraphQL, in Your Own API Route](/cookbook/search-and-data-services/graphql-wordpress-rest-api-route/)
- [Verify Stripe Webhook Signatures in a WordPress REST Route](/cookbook/auth-and-security/stripe-webhook-signature-verification-wordpress-rest-api/)
- [Serve WordPress Posts as Markdown for LLMs and AI Search](/cookbook/content-and-data/markdown-export-for-llms-html-to-markdown-wordpress-rest-api/)
- [Import a CSV into WordPress with a REST Route and League CSV](/cookbook/documents-and-files/csv-import-league-csv-wordpress-rest-api/)
- [Rendering a WordPress Post as a Downloadable PDF](/cookbook/documents-and-files/post-to-pdf-dompdf-wordpress-rest-api/)
- [Exporting WooCommerce Orders to XLSX with PhpSpreadsheet](/cookbook/documents-and-files/spreadsheet-export-phpspreadsheet-wordpress-rest-api/)
- [Headless WordPress Draft Preview with Signed JWT Links](/cookbook/auth-and-security/headless-draft-preview-php-jwt-wordpress-rest-api/)
- [Headless WordPress Sitemap for a Next.js or Astro Frontend](/cookbook/content-and-data/headless-sitemap-generation-wordpress-rest-api/)
- [iCal Calendar Feed for WordPress Events with eluceo/ical](/cookbook/documents-and-files/ical-calendar-feed-eluceo-ical-wordpress-rest-api/)
- [Ticket QR Code Generation in a WordPress REST API Route](/cookbook/documents-and-files/qr-code-generation-wordpress-rest-api/)
