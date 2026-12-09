<?php

declare(strict_types=1);

namespace Loopress\Transport\Service;

use Loopress\Infrastructure\Narrow;
use WP_REST_Request;
use WP_REST_Response;

/**
 * Replays one REST request in process, the way the HTTP server would have dispatched it: same
 * route, same permission callback, same controller and services. What the SSH transport of the
 * CLI calls instead of `wp-json/` (see TransportCommand): a path relative to `wp-json/`, an
 * optional JSON body, and back the status and the JSON body the HTTP response would have carried.
 */
final class RequestReplayer
{
    private const METHODS = ['DELETE', 'GET', 'POST', 'PUT'];

    /**
     * @param mixed $body The decoded JSON body, null for none.
     * @return array{status: int, body: string, total: ?string}
     */
    public function replay(string $method, string $path, mixed $body = null): array
    {
        $method = strtoupper($method);
        if (!in_array($method, self::METHODS, true)) {
            return $this->error(405, 'loopress_transport_method', 'Unsupported method.');
        }

        $route = '/' . ltrim((string) wp_parse_url($path, PHP_URL_PATH), '/');
        $query = (string) wp_parse_url($path, PHP_URL_QUERY);

        $request = new WP_REST_Request($method, $route);
        if ($query !== '') {
            $params = [];
            wp_parse_str($query, $params);
            $request->set_query_params($params);
        }
        if ($body !== null) {
            $request->set_header('Content-Type', 'application/json');
            $request->set_body((string) wp_json_encode($body));
        }

        // Anything a route echoes (a notice with display_errors on, a debug print) would corrupt
        // the protocol on stdout: it is dropped, as the HTTP transport's JSON parser would choke on it too.
        ob_start();
        $server   = rest_get_server();
        $response = rest_ensure_response($server->dispatch($request));
        /** @var WP_REST_Response $response */
        $response = apply_filters('rest_post_dispatch', $response, $server, $request);
        $data     = $server->response_to_data($response, false);
        ob_end_clean();

        $headers = $response->get_headers();

        return [
            'status' => $response->get_status(),
            'body'   => (string) wp_json_encode($data),
            'total'  => isset($headers['X-WP-Total']) ? Narrow::string($headers['X-WP-Total']) : null,
        ];
    }

    /** @return array{status: int, body: string, total: null} */
    private function error(int $status, string $code, string $message): array
    {
        return [
            'status' => $status,
            'body'   => (string) wp_json_encode(['code' => $code, 'message' => $message, 'data' => ['status' => $status]]),
            'total'  => null,
        ];
    }
}
