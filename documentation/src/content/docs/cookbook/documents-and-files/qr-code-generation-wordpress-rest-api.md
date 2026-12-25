---
title: QR Code Generation in a WordPress REST Route
description: A Custom API Route renders a scannable QR code for an event ticket on request with endroid/qr-code, so no image file is stored per ticket sold or goes stale.
kind: route
---

A site sells event tickets, one `ticket` custom post per purchase. Each ticket needs a QR code a scanner at the door reads to verify it, encoding a URL like `/verify-ticket/?ticket=482`. The tempting approach is generating a PNG at purchase time and storing it as an attachment, which works until the verification URL scheme changes, a domain migration, an added query parameter, and every previously generated image now encodes a dead link. Generating the QR code from the ticket's current data on every request instead means there's nothing to regenerate, the image is never stale because it's never stored.

## The ticket post type

Tickets are declared as data, not PHP: one [`cpt/`](/custom-post-types/) file for the post type, and one [`meta/`](/post-meta/) file for the key the route's permission check reads, the buyer's user id.

```json title="cpt/ticket.json"
{
  "labels": {
    "name": "Tickets",
    "singular_name": "Ticket",
    "add_new_item": "Add Ticket",
    "search_items": "Search Tickets"
  },
  "public": false,
  "show_ui": true,
  "show_in_rest": true,
  "menu_icon": "dashicons-tickets-alt",
  "supports": ["title"]
}
```

```json title="meta/ticket.json"
{
  "_customer_id": {
    "type": "integer",
    "single": true,
    "description": "The buyer's user id: routes/ticket-qr/[ticket_id].php only answers them, or an admin."
  }
}
```

```bash
lps cpt push
lps meta push
```

Whatever records a sale (a checkout, a form, an import) sets `_customer_id` on the ticket it creates. Declaring the key documents an integer type, but WordPress does not check that type on `update_post_meta()` or `wp post meta update`, so validate the buyer id as an integer before writing it. The value stays content. The key starts with an underscore, so WordPress treats it as protected meta and refuses to write it over REST, which is what you want for an access rule: set it from PHP with `update_post_meta()`, or by hand with `wp post meta update <ticket_id> _customer_id <user_id>`.

## Why this needs a package

A QR code is a specific 2D barcode format with its own encoding rules, error correction levels, module sizing. [`endroid/qr-code`](https://packagist.org/packages/endroid/qr-code) is the standard PHP library for generating one, it turns a string into a PNG (or SVG, WebP, EPS) without the route needing to know anything about the QR spec itself.

## The route

```php title="routes/ticket-qr/[ticket_id].php"
<?php

declare(strict_types=1);

use Endroid\QrCode\Builder\Builder;
use Endroid\QrCode\Writer\PngWriter;

class TicketQr
{
    public function get(WP_REST_Request $request): WP_REST_Response|WP_Error
    {
        $ticketId = (int) $request->get_param('ticket_id');
        $ticket   = get_post($ticketId);

        if ($ticket === null || $ticket->post_type !== 'ticket') {
            return new WP_Error('not_found', 'No ticket with that id.', ['status' => 404]);
        }

        $verifyUrl = add_query_arg('ticket', $ticketId, home_url('/verify-ticket/'));

        $builder = new Builder(
            writer: new PngWriter(),
            data: $verifyUrl,
            size: 300,
            margin: 10,
        );

        $result = $builder->build();

        return new WP_REST_Response([
            'data_uri' => 'data:image/png;base64,' . base64_encode($result->getString()),
        ]);
    }
}
```

```bash
composer require endroid/qr-code:^6.0
lps composer push
```

`Builder` takes named constructor arguments since endroid/qr-code 6 (version 5 used a fluent `Builder::create()->data(...)` chain instead). The `^6.0` constraint matters on most WordPress hosts: 6.1 requires PHP 8.4, while 6.0.x runs on PHP 8.2 and up with the exact same API, and Composer on the server picks whichever one the site's PHP version allows.

The verification URL is built with `add_query_arg()` and `home_url()`, ordinary WordPress functions, the QR code just encodes whatever string they produce. If the domain or the verification path changes later, every ticket's QR code reflects it on the very next scan, nothing was ever baked into a stored image to go stale.

## Now call it

```bash
curl https://your-site.com/wp-json/loopress-api/v1/ticket-qr/482 \
  -u "admin:xxxx xxxx xxxx xxxx xxxx xxxx"
```

```json
{"data_uri": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAABLAAAASwAQMAAAC1..."}
```

## Permission

A ticket's QR code is effectively an entry credential, so it isn't public: the ticket's own owner or a site admin can request it, nobody else.

```php
public function permission(WP_REST_Request $request): bool
{
    if (current_user_can('manage_options')) {
        return true;
    }

    $ticketId = (int) $request->get_param('ticket_id');
    return is_user_logged_in()
        && (string) get_post_meta($ticketId, '_customer_id', true) === (string) get_current_user_id();
}
```

Checked against a real site, with a ticket whose `_customer_id` is a subscriber:

| Caller | Answer |
|---|---|
| The buyer | `200`, a PNG data URI |
| An admin | `200`, the same data URI |
| Another logged-in user | `403` |
| Anonymous | `401` |
| An admin, with an id that is no ticket (missing, a regular post, `abc`) | `404 not_found` |

A non-admin asking for a ticket that does not exist gets the `403`, not the `404`: `permission()` runs first, so the route never confirms which ticket ids exist.

## Showing it to the buyer

The `data_uri` is meant for an `<img>`. A small [Loopress app](/apps/) on a "My ticket" page is enough: the `[loopress_app name="ticket"]` shortcode hands the app the REST URL and a nonce, so its `fetch()` runs as the logged-in visitor and `permission()` above decides, the buyer sees their own ticket and nobody else's.

```tsx title="apps/ticket/src/App.tsx"
const config = (globalThis as { loopressApp_ticket?: { restUrl: string; restNonce: string } }).loopressApp_ticket;

fetch(`${config!.restUrl}loopress-api/v1/ticket-qr/${ticketId}`, {
  headers: { "X-WP-Nonce": config!.restNonce },
})
  .then(async (res) => {
    const body = await res.json();
    setState(res.ok ? { qr: body.data_uri } : { error: body.message });
  });
```

```bash
npm --prefix apps/ticket run build
lps app push ticket
```

The full app (about forty lines of React) is in the [demo project](https://github.com/loopress/cookbook/tree/master/qr-code-generation-wordpress-rest-api/apps/ticket).

## A missing package is scoped to this route

Without `endroid/qr-code` installed, `Builder` and `PngWriter` are undefined classes, an ordinary PHP error on this one request. Loopress only [catches and logs](/routes/routes/#failure-isolation) a corrupted or missing `vendor/autoload.php` itself, not a single package missing from an otherwise intact one, install it through [Composer dependency management](/composer/) before pushing this route.

## What this opens up

The same shape covers a Wi-Fi credential QR code for a venue, a link to a product page printed on packaging, anything where the encoded content is derived from live WordPress data rather than fixed at creation time. It's also a small enough contract, one lookup, one QR build, one permission check, that it's realistic to have an AI coding assistant draft it in a single pass and review the actual diff rather than the idea of it.

## Related docs

- [Writing REST route files](/routes/routes/)
- [Composer packages](/composer/)
