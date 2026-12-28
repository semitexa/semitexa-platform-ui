<?php

declare(strict_types=1);

namespace Semitexa\PlatformUi\Application\Service\Dashboard;

use Semitexa\Core\Log\StaticLoggerBridge;
use Semitexa\PlatformUi\Application\Service\Access\UiPermissions;
use Semitexa\PlatformUi\Attribute\AsDashboardWidget;
use Semitexa\PlatformUi\Domain\Model\Dashboard\UiWidget;

/**
 * The #[AsDashboardWidget] classes by dashboard, discovered at worker boot,
 * each resolved per page view from the request scope. A widget the visitor
 * lacks the permission for (its attribute's, or the one it states itself —
 * UiWidgetPermissionInterface; none means signed in, unless the attribute
 * says `public: true`) is never resolved; one that says it is not for them
 * (UiWidgetForVisitorInterface) is left out as well; a widget that fails is shown as
 * unavailable (and logged) instead of taking the whole page down.
 */
final class UiDashboards
{
    /** @var array<string, list<array{class: class-string, attribute: AsDashboardWidget}>> */
    private static array $widgets = [];

    /** @var (\Closure(class-string): object)|null */
    private static ?\Closure $resolve = null;

    /**
     * @param iterable<class-string>         $classes
     * @param callable(class-string): object $resolve
     */
    public static function discover(iterable $classes, callable $resolve): void
    {
        $widgets = [];
        foreach ($classes as $class) {
            $attributes = (new \ReflectionClass($class))->getAttributes(AsDashboardWidget::class);
            if ($attributes === []) {
                continue;
            }
            if (!is_subclass_of($class, UiDashboardWidgetInterface::class)) {
                throw new \LogicException(sprintf('#[AsDashboardWidget] class %s must implement %s.', $class, UiDashboardWidgetInterface::class));
            }
            $attribute = $attributes[0]->newInstance();
            $widgets[$attribute->dashboard][] = ['class' => $class, 'attribute' => $attribute];
        }
        foreach ($widgets as $dashboard => $list) {
            // A widget is addressed by its short class name: two classes named
            // alike on one dashboard would draw the first one twice.
            $byId = [];
            foreach ($list as $entry) {
                $id = self::idOf($entry['class']);
                if (isset($byId[$id])) {
                    throw new \LogicException(sprintf('Dashboard "%s" has two widgets with the id "%s" (%s and %s); rename one class.', $dashboard, $id, $byId[$id], $entry['class']));
                }
                $byId[$id] = $entry['class'];
            }
        }
        foreach ($widgets as &$list) {
            usort($list, static fn (array $a, array $b): int => [$a['attribute']->order, $a['class']] <=> [$b['attribute']->order, $b['class']]);
        }
        unset($list);
        self::$widgets = $widgets;
        self::$resolve = \Closure::fromCallable($resolve);
    }

    public static function reset(): void
    {
        self::$widgets = [];
        self::$resolve = null;
    }

    /**
     * The widgets of a dashboard the visitor may see, in order, each with what
     * it shows — or `widget: null` when it failed.
     *
     * @return list<array{id: string, wide: bool, widget: ?UiWidget}>
     */
    public static function render(string $dashboard): array
    {
        $out = [];
        foreach (self::visible($dashboard) as $entry) {
            $out[] = ['id' => self::idOf($entry['class']), 'wide' => $entry['attribute']->wide, 'widget' => self::compute($dashboard, $entry['class'])];
        }

        return $out;
    }

    /**
     * The widgets of a dashboard the visitor may see, in order, NOT computed —
     * what the dashboard lays out before each widget is drawn (lazily, all at once).
     *
     * @return list<array{id: string, wide: bool}>
     */
    public static function entries(string $dashboard): array
    {
        return array_map(
            static fn (array $entry): array => ['id' => self::idOf($entry['class']), 'wide' => $entry['attribute']->wide],
            self::visible($dashboard),
        );
    }

    /**
     * One widget of a dashboard, computed now — null when the visitor may not
     * see it, there is no such widget, or it failed (logged).
     */
    public static function widget(string $dashboard, string $id): ?UiWidget
    {
        foreach (self::$widgets[$dashboard] ?? [] as $entry) {
            // Only this one is asked: a page draws its widgets one by one.
            if (self::idOf($entry['class']) === $id && self::isVisible($dashboard, $entry)) {
                return self::compute($dashboard, $entry['class']);
            }
        }

        return null;
    }

    /** @param class-string $class */
    private static function compute(string $dashboard, string $class): ?UiWidget
    {
        try {
            $handler = self::resolve($class);

            return $handler instanceof UiDashboardWidgetInterface ? $handler->widget() : null;
        } catch (\Throwable $e) {
            StaticLoggerBridge::error('platform-ui', 'Dashboard widget failed', [
                'dashboard' => $dashboard,
                'widget' => $class,
                'error' => $e->getMessage(),
            ]);

            return null;
        }
    }

    /** @param class-string $class */
    private static function resolve(string $class): object
    {
        return self::$resolve !== null ? (self::$resolve)($class) : new $class();
    }

    /**
     * One that cannot say is left out: whether its app is on is not known.
     *
     * @param class-string $class
     */
    private static function isForVisitor(string $dashboard, string $class): bool
    {
        if (!is_subclass_of($class, UiWidgetForVisitorInterface::class)) {
            return true;
        }
        try {
            $widget = self::resolve($class);

            return $widget instanceof UiWidgetForVisitorInterface && $widget->isForVisitor();
        } catch (\Throwable $e) {
            StaticLoggerBridge::error('platform-ui', 'Dashboard widget left out: it could not say whether it is for the visitor', [
                'dashboard' => $dashboard,
                'widget' => $class,
                'error' => $e->getMessage(),
            ]);

            return false;
        }
    }

    private static function idOf(string $class): string
    {
        return strtolower((string) preg_replace('/(?<!^)[A-Z]/', '-$0', substr($class, (int) strrpos($class, '\\') + 1)));
    }

    /**
     * What the widgets of a dashboard the visitor may see read
     * (UiWidgetWatchesInterface): the scopes whose writes redraw it.
     *
     * @return list<string>
     */
    public static function watches(string $dashboard): array
    {
        $scopes = [];
        foreach (self::visible($dashboard) as $entry) {
            if (is_subclass_of($entry['class'], UiWidgetWatchesInterface::class)) {
                foreach ($entry['class']::watches() as $scope) {
                    $scopes[] = trim($scope);
                }
            }
        }

        return array_values(array_unique(array_filter($scopes, static fn (string $s): bool => $s !== '')));
    }

    /** @return list<array{class: class-string, attribute: AsDashboardWidget}> */
    private static function visible(string $dashboard): array
    {
        return array_values(array_filter(self::$widgets[$dashboard] ?? [], static fn (array $entry): bool => self::isVisible($dashboard, $entry)));
    }

    /** @param array{class: class-string, attribute: AsDashboardWidget} $entry */
    private static function isVisible(string $dashboard, array $entry): bool
    {
        // No permission means "signed in", as everywhere else
        // (UiPermissions::permits): only a widget that says it is public
        // is drawn for a guest.
        $attribute = $entry['attribute'];
        if (!$attribute->public && !UiPermissions::permits($attribute->permission)) {
            return false;
        }
        if (is_subclass_of($entry['class'], UiWidgetPermissionInterface::class)
            && !UiPermissions::permits($entry['class']::requiredPermission())) {
            return false;
        }

        return self::isForVisitor($dashboard, $entry['class']);
    }
}
