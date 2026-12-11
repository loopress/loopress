<?php

declare(strict_types=1);

namespace Loopress\RestApi;

use Loopress\Infrastructure\InvalidRequestException;
use Loopress\Infrastructure\NotFoundException;
use Loopress\Infrastructure\StaleRevisionException;
use Loopress\Infrastructure\TooLargeException;
use WP_REST_Response;

// Every resource controller (forms, snippets, menus...) turns the same handful of service-layer
// exceptions into the same `['error' => <message>]` responses: a domain exception maps to a 4xx
// or 5xx the caller picks, and any other \RuntimeException is a 500. This centralises that so
// the envelope shape and the catch-all live in one place instead of being retyped in every
// handler. Kept in Loopress\RestApi (not a Full-only src/ dir, see scripts/build-flavor.cjs) so
// both editions' controllers can use it, same as RequiresManageOptionsCapability.
trait MapsServiceExceptions
{
    /**
     * Runs $handler and converts known exceptions to error responses. $statuses maps an
     * exception class to its HTTP status and is checked in order, so list the most specific
     * classes first (they all extend \RuntimeException). The shared InvalidRequestException (400),
     * NotFoundException (404), StaleRevisionException (412) and TooLargeException (413) are
     * always mapped. Any other \RuntimeException falls through to 500; anything else is rethrown.
     *
     * @param callable(): WP_REST_Response $handler
     * @param array<class-string<\Throwable>, int<100, 599>> $statuses
     */
    private function mapServiceExceptions(callable $handler, array $statuses = []): WP_REST_Response
    {
        try {
            return $handler();
        } catch (\Throwable $e) {
            $statuses += [
                InvalidRequestException::class => 400,
                NotFoundException::class       => 404,
                StaleRevisionException::class  => 412,
                TooLargeException::class       => 413,
            ];
            foreach ($statuses as $class => $status) {
                if ($e instanceof $class) {
                    return new WP_REST_Response(['error' => $e->getMessage()], $status);
                }
            }

            if ($e instanceof \RuntimeException) {
                return new WP_REST_Response(['error' => $e->getMessage()], 500);
            }

            throw $e;
        }
    }
}
