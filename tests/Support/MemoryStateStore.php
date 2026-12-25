<?php

declare(strict_types=1);

namespace Semitexa\PlatformUi\Tests\Support;

use Semitexa\PlatformUi\Application\Service\State\UiComponentStateStoreInterface;

final class MemoryStateStore implements UiComponentStateStoreInterface
{
    /** @var array<string, array<string, mixed>> */
    public array $items = [];

    public function get(string $key): ?array
    {
        return $this->items[$key] ?? null;
    }

    public function put(string $key, array $props, int $ttlSeconds): void
    {
        $this->items[$key] = $props;
    }

    public bool $shared = true;

    public function isShared(): bool
    {
        return $this->shared;
    }
}
