<?php

declare(strict_types=1);

namespace Semitexa\PlatformUi\Tests\Unit\Css;

use PHPUnit\Framework\Attributes\Test;
use PHPUnit\Framework\TestCase;

/**
 * css/zones.css: an area filled by what stands in it, a window of the OS first. What a browser makes
 * of it is in tests/E2E/grid-fills-an-area.spec.ts; here is what it may name, and what the files
 * around it have to say the same way.
 */
final class ZonesStylesheetTest extends TestCase
{
    /** The area knows three zones and no table or form (the operator, 2026-12-25): a component names its own parts. */
    #[Test]
    public function the_area_knows_zones_and_no_component(): void
    {
        self::assertGreaterThan(0, preg_match_all('/\[([a-z][a-z-]*)/', self::rules('zones'), $named));

        $attributes = array_values(array_unique($named[1]));
        sort($attributes);
        self::assertSame(['hidden', 'popover', 'sx-padding', 'ui-fill', 'ui-zone', 'ui-zones'], $attributes);
    }

    #[Test]
    public function the_grid_names_its_parts_by_the_zones_there_are(): void
    {
        preg_match_all('/\[ui-zone="(\w+)"\]/', self::rules('zones'), $there);
        preg_match_all("/'ui-zone': '(\\w+)'/", self::source('src/Application/Static/js/grid-runtime-v2.js'), $said);

        $there = array_unique($there[1]);
        $said = array_unique($said[1]);
        sort($there);
        sort($said);
        self::assertSame(['bottom', 'middle', 'top'], $there);
        self::assertSame($there, $said);
        self::assertStringContainsString(' ui-zones', self::source('resources/twig/components/runtime/grid-v2.html.twig'), 'said by the server, so the first paint is right');
    }

    #[Test]
    public function what_a_grid_looks_like_there_asks_for_the_container_the_area_makes(): void
    {
        self::assertStringContainsString('container: ui-zones / inline-size;', self::rules('zones'));
        preg_match_all('/@container ([\w-]+)/', self::rules('grid'), $asked);
        self::assertSame(['ui-zones', 'ui-zones'], $asked[1]);
    }

    /**
     * A bundle's minifier writes `flex: 1 1 0` as `flex:1 1 0%`, and a share of a column with no set
     * height is the height of all there is in it: in production the window scrolled whole.
     */
    #[Test]
    public function the_middle_grows_from_a_height_the_minifier_keeps(): void
    {
        self::assertDoesNotMatchRegularExpression('/flex:\s*[\d.]+\s+[\d.]+\s+0/', self::rules('zones'));
        self::assertMatchesRegularExpression('/\[ui-zone="middle"\] \{\s*flex: 1 1 auto;\s*height: 0;/', self::rules('zones'));
    }

    /** The stylesheet without its comments. */
    private static function rules(string $name): string
    {
        return (string) preg_replace('~/\*.*?\*/~s', '', self::source("src/Application/Static/css/{$name}.css"));
    }

    private static function source(string $path): string
    {
        $source = file_get_contents(\dirname(__DIR__, 3) . '/' . $path);
        self::assertIsString($source, $path);

        return $source;
    }
}
