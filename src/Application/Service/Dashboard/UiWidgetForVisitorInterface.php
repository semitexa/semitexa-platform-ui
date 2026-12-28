<?php

declare(strict_types=1);

namespace Semitexa\PlatformUi\Application\Service\Dashboard;

/**
 * A widget that is not for every visitor who holds its permission: the site turned off the app
 * whose records it shows, say. A dashboard is a page of another app or of none, so nothing on the
 * way to it asks that. Asked at every draw, of a visitor who holds the permission; a widget that
 * says no is left out without a trace: no card, nothing computed, nothing watched.
 */
interface UiWidgetForVisitorInterface
{
    public function isForVisitor(): bool;
}
