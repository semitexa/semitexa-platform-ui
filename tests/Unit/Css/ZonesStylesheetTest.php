<?php

declare(strict_types=1);

namespace Semitexa\PlatformUi\Tests\Unit\Css;

use PHPUnit\Framework\Attributes\Test;
use PHPUnit\Framework\TestCase;

/**
 * css/zones.css: an area filled by what stands in it, a window of the OS first. What a browser makes
 * of it is in tests/E2E/grid-fills-an-area.spec.ts and form-fills-an-area.spec.ts; here is what it may
 * name, and what the files around it have to say the same way.
 */
final class ZonesStylesheetTest extends TestCase
{
    /** The area knows three zones and no table or form (the operator, 2026-12-25): a component names its own parts. */
    #[Test]
    public function the_area_knows_zones_and_no_component(): void
    {
        self::assertGreaterThan(0, preg_match_all('/\[([a-z][a-z-]*)/', self::rules('zones'), $named));

        self::assertSame(['hidden', 'popover', 'role', 'sx-gap', 'sx-padding', 'ui-fill', 'ui-zone', 'ui-zones'], self::each($named[1]));
    }

    #[Test]
    public function a_grid_and_a_form_name_their_parts_by_the_zones_there_are(): void
    {
        preg_match_all('/\[ui-zone="(\w+)"\]/', self::rules('zones'), $there);
        preg_match_all("/'ui-zone': '(\\w+)'/", self::source('src/Application/Static/js/grid-runtime-v2.js'), $grid);
        $markup = self::source('resources/twig/components/runtime/form.html.twig');
        preg_match_all('/ ui-zone="(\w+)"/', $markup, $form);

        self::assertSame(['bottom', 'middle', 'notice', 'top'], self::each($there[1]));
        self::assertSame(['bottom', 'middle', 'top'], self::each($grid[1]));
        self::assertSame(['bottom', 'middle', 'notice', 'top'], self::each($form[1]));

        // And by the words for what may stand beside them. Said by the server, so the first paint is right.
        preg_match_all('/\[ui-zones="(\w+)"\]/', self::rules('zones'), $beside);
        self::assertSame(['alone', 'main'], self::each($beside[1]));
        self::assertStringContainsString(' ui-zones="{{ main|default(false) ? \'main\' : \'alone\' }}"', $markup);
        self::assertMatchesRegularExpression('/ ui-zones(?![="])/', self::source('resources/twig/components/runtime/grid-v2.html.twig'));
    }

    /** Each asks for itself: by a name they shared, one that fills nothing found what it stands in (CodeRabbit on platform-ui#120). */
    #[Test]
    public function what_they_look_like_there_asks_for_the_container_the_area_makes_of_them(): void
    {
        self::assertSame(2, preg_match_all('/container-type: inline-size;/', self::rules('zones')), 'the component, and the bottom of a main one');
        self::assertDoesNotMatchRegularExpression('/container(-name)?:/', self::rules('zones'));
        foreach (['grid' => 'ui-grid', 'form' => 'ui-form'] as $component => $name) {
            self::assertSame(1, preg_match_all('/container-name: ([\w-]+);/', self::rules($component), $named));
            self::assertGreaterThan(0, preg_match_all('/@container ([\w-]+)/', self::rules($component), $asked));
            self::assertSame([[$name], [$name]], [$named[1], self::each($asked[1])]);
        }
    }

    /** They inherit unless they are registered: a dialog in a window would be as high as the window. */
    #[Test]
    public function what_is_said_of_an_area_is_not_said_of_one_inside_it(): void
    {
        preg_match_all('/var\((--fill-[\w-]+)/', self::rules('zones'), $said);
        preg_match_all('/@property (--[\w-]+) \{ syntax: "\*"; inherits: false; \}/', self::rules('zones'), $registered);
        self::assertSame(['--fill-height', '--fill-margin'], self::each($said[1]));
        self::assertSame(['--fill-height', '--fill-margin'], self::each($registered[1]));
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

    /**
     * @param list<string> $names
     *
     * @return list<string> each once, sorted
     */
    private static function each(array $names): array
    {
        $names = array_values(array_unique($names));
        sort($names);

        return $names;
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
