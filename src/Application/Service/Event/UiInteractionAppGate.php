<?php

declare(strict_types=1);

namespace Semitexa\PlatformUi\Application\Service\Event;

use Semitexa\PlatformUi\Application\Service\Access\UiAppAccess;
use Semitexa\PlatformUi\Domain\Exception\UiInteractionForbiddenException;
use Semitexa\PlatformUi\Domain\Model\Component\UiComponentMetadata;
use Semitexa\PlatformUi\Domain\Model\Component\UiExternalHandlerMetadata;

/** Keeps an event from a component, and from a handler of it, that is part of an app the site closed to the visitor. */
final class UiInteractionAppGate
{
    /** @throws UiInteractionForbiddenException app_closed */
    public static function check(UiComponentMetadata $component, ?UiExternalHandlerMetadata $handler): void
    {
        if (UiAppAccess::refuses($component->class) || ($handler !== null && UiAppAccess::refuses($handler->handlerClass))) {
            throw new UiInteractionForbiddenException('app_closed', UiAppAccess::refusal());
        }
    }
}
