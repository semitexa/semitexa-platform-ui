<?php

declare(strict_types=1);

namespace Semitexa\PlatformUi\Application\Service\Access;

use Psr\Container\ContainerInterface;
use Semitexa\Core\Container\RequestScopedContainer;
use Semitexa\Core\Log\StaticLoggerBridge;
use Semitexa\Core\Tool\AppAccessDecision;
use Semitexa\Core\Tool\AsApp;
use Semitexa\Core\Tool\PartOfApp;
use Semitexa\Platform\User\Application\Service\CurrentAppAccess;
use Semitexa\PlatformUi\Application\Service\I18n\UiWords;

/**
 * Whether the site refuses the visitor the app that a class is part of ({@see PartOfApp}).
 *
 * semitexa/platform-user asks that at the door of every route. What a page sends through
 * platform-ui comes by one route, which is part of no app: a window opened before the site turned
 * the app off could still write. So a form's action, a grid's action and a component's event ask
 * here before they run.
 *
 * A class that says nothing of an app is nobody's to refuse, and an action that serves many apps
 * (semitexa/crud's) asks for itself. One that names an app nobody can answer for is refused.
 */
final class UiAppAccess
{
    /** @var (\Closure(): CurrentAppAccess)|null */
    private static ?\Closure $apps = null;

    public static function resolveFrom(ContainerInterface $container): void
    {
        self::$apps = static function () use ($container): CurrentAppAccess {
            $apps = RequestScopedContainer::forCurrentExecution($container)->get(CurrentAppAccess::class);

            return $apps instanceof CurrentAppAccess ? $apps : throw new \LogicException('No CurrentAppAccess to ask.');
        };
    }

    /** What the visitor reads then, in the language of the page. */
    public static function refusal(): string
    {
        return UiWords::say('app.closed', 'This application is not open to you here.');
    }

    /** Test seam (null clears). */
    public static function use(?CurrentAppAccess $apps): void
    {
        self::$apps = $apps === null ? null : static fn (): CurrentAppAccess => $apps;
    }

    /** @param class-string $class */
    public static function refuses(string $class): bool
    {
        try {
            $names = self::whichNamesAnApp($class);
            $app = $names === null ? null : CurrentAppAccess::catalog()->appOf($names);
            if ($app === null) {
                return false;
            }
            $apps = self::$apps ?? throw new \LogicException('platform-ui has not started in this process.');

            return $apps()->decide($app, UiPermissions::visitor()) === AppAccessDecision::Refused;
        } catch (\Throwable $e) {
            try {
                StaticLoggerBridge::error('platform-ui', 'Nobody can say whose app this is or whether it is open; it is refused', ['class' => $class, 'error' => $e::class . ': ' . $e->getMessage()]);
            } catch (\Throwable) { // A failing log must not change the answer.
            }

            return true;
        }
    }

    /**
     * The class that names the app $class is part of: itself or the nearest parent, since an attribute
     * is not inherited. Null for one that says nothing or #[PartOfApp(null)]: the catalog of apps, which
     * may fail, is not asked about it.
     *
     * @param class-string $class
     * @return class-string|null
     */
    private static function whichNamesAnApp(string $class): ?string
    {
        for ($of = new \ReflectionClass($class); $of !== false; $of = $of->getParentClass()) {
            if ($of->getAttributes(AsApp::class) !== []) {
                return $of->getName();
            }
            foreach ($of->getAttributes(PartOfApp::class) as $part) {
                return $part->newInstance()->app === null ? null : $of->getName();
            }
        }

        return null;
    }
}
