<?php

declare(strict_types=1);

namespace Loopress\Tests\Stubs;

use Psr\Http\Client\ClientExceptionInterface;
use Psr\Http\Client\ClientInterface;
use Psr\Http\Message\RequestInterface;
use Psr\Http\Message\ResponseInterface;

/**
 * Minimal PSR-18 test double: configure a fixed response or exception, then read
 * $lastRequest back to assert what was actually sent.
 */
class FakeHttpClient implements ClientInterface
{
    private ?ResponseInterface $response = null;
    private ?ClientExceptionInterface $exception = null;
    /** @var array<string, ResponseInterface|ClientExceptionInterface> */
    private array $byUrl = [];
    public ?RequestInterface $lastRequest = null;
    /** @var list<string> */
    public array $requestedUrls = [];

    public function willReturn(ResponseInterface $response): void
    {
        $this->response  = $response;
        $this->exception = null;
    }

    public function willThrow(ClientExceptionInterface $exception): void
    {
        $this->exception = $exception;
        $this->response  = null;
    }

    /** A response (or exception) for one URL only, taking precedence over willReturn()/willThrow(). */
    public function willReturnFor(string $url, ResponseInterface|ClientExceptionInterface $result): void
    {
        $this->byUrl[$url] = $result;
    }

    public function sendRequest(RequestInterface $request): ResponseInterface
    {
        $this->lastRequest     = $request;
        $this->requestedUrls[] = (string) $request->getUri();

        $forUrl = $this->byUrl[(string) $request->getUri()] ?? null;
        if ($forUrl instanceof ClientExceptionInterface) {
            throw $forUrl;
        }
        if ($forUrl !== null) {
            return $forUrl;
        }

        if ($this->exception !== null) {
            throw $this->exception;
        }

        return $this->response ?? throw new \LogicException(
            'FakeHttpClient::willReturn()/willThrow() must be called before sendRequest().',
        );
    }
}
