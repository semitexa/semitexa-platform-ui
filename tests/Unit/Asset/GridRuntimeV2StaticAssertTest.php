<?php

declare(strict_types=1);

namespace Semitexa\PlatformUi\Tests\Unit\Asset;

use PHPUnit\Framework\Attributes\Test;
use PHPUnit\Framework\TestCase;

/**
 * Static safety pins for grid-runtime-v2.js — the ONLY grid runtime since the
 * One Way Phase 6 sweep deleted grid-runtime.js (v1). These are the
 * non-negotiable invariants the deleted v1 static-assert suite enforced,
 * re-pointed at v2: the runtime renders server data into the DOM, so it must
 * never open an HTML/JS injection channel, and it must stay wired so the
 * `[data-ui-grid-v2]` shells it boots keep working.
 *
 * ⚠️ It is no longer a GLOBAL asset, and that is the point. Being global meant
 * every page in an application downloaded and parsed 54 KB of grid runtime
 * whether or not it had a grid — measured on a consumer's mobile report as part
 * of 2.7 s of main-thread work. It is page-scoped now and required by the one
 * template that emits its markup, which is a stronger wiring than global was:
 * the runtime and the markup cannot arrive apart.
 */
final class GridRuntimeV2StaticAssertTest extends TestCase
{
    private const RUNTIME_PATH =
        __DIR__ . '/../../../src/Application/Static/js/grid-runtime-v2.js';

    private const ASSETS_JSON_PATH =
        __DIR__ . '/../../../src/Application/Static/assets.json';

    private static function runtimeSource(): string
    {
        $source = file_get_contents(self::RUNTIME_PATH);
        self::assertIsString($source);

        return $source;
    }

    #[Test]
    public function the_runtime_exists_at_the_documented_path(): void
    {
        self::assertFileExists(
            self::RUNTIME_PATH,
            'grid-runtime-v2.js must exist at the documented path.',
        );
    }

    #[Test]
    public function the_runtime_is_a_page_scoped_deferred_body_module(): void
    {
        $manifest = json_decode((string) file_get_contents(self::ASSETS_JSON_PATH), true);
        self::assertIsArray($manifest);

        $override = $manifest['overrides']['js/grid-runtime-v2.js'] ?? null;
        self::assertIsArray(
            $override,
            'grid-runtime-v2.js must be declared as an override in assets.json.',
        );
        self::assertSame(
            'page',
            $override['scope'],
            'A page with no grid must not carry the grid runtime. Global scope put it on every one.',
        );
        self::assertSame('body', $override['position']);
        // ES module since the ESM migration — implicitly deferred, executes
        // in document order with the remaining classic deferred runtimes.
        self::assertSame('module', $override['attributes']['type'] ?? null);
    }

    /**
     * The other half of page scope, and the half that makes it safe: something
     * has to ask for the runtime now that nothing hands it out automatically.
     * The template that emits `[data-ui-grid-v2]` is the only thing that knows
     * a grid is on the page, so it is the thing that requires it — and this
     * pins that pairing, because losing it is a grid that renders and never
     * boots.
     */
    #[Test]
    public function the_template_that_emits_the_shell_requires_the_runtime(): void
    {
        $template = __DIR__ . '/../../../resources/twig/components/runtime/grid-v2.html.twig';

        self::assertFileExists($template);

        $source = (string) file_get_contents($template);

        self::assertStringContainsString('data-ui-grid-v2=', $source, 'this is the template that emits the shell');
        self::assertStringContainsString(
            "asset_require('platform-ui:js:grid-runtime-v2')",
            $source,
            'the markup must require the runtime it cannot work without',
        );
    }

    #[Test]
    public function the_legacy_v1_runtime_stays_deleted(): void
    {
        self::assertFileDoesNotExist(
            \dirname(self::RUNTIME_PATH) . '/grid-runtime.js',
            'grid-runtime.js (v1) was deleted in the One Way Phase 6 sweep and must not come back.',
        );

        $manifest = json_decode((string) file_get_contents(self::ASSETS_JSON_PATH), true);
        self::assertIsArray($manifest);
        self::assertArrayNotHasKey(
            'js/grid-runtime.js',
            $manifest['overrides'] ?? [],
            'assets.json must not re-declare the deleted v1 runtime.',
        );
    }

    #[Test]
    public function the_runtime_never_assigns_inner_html(): void
    {
        self::assertStringNotContainsString(
            'innerHTML',
            self::runtimeSource(),
            'grid-runtime-v2.js must never assign innerHTML — use textContent + createElement instead.',
        );
    }

    #[Test]
    public function the_runtime_never_calls_eval_or_equivalents(): void
    {
        $source = self::runtimeSource();

        self::assertDoesNotMatchRegularExpression(
            '/\beval\s*\(/',
            $source,
            'grid-runtime-v2.js must not call eval().',
        );
        self::assertDoesNotMatchRegularExpression(
            '/\bnew\s+Function\s*\(/',
            $source,
            'grid-runtime-v2.js must not use the Function constructor.',
        );
        self::assertStringNotContainsString(
            'document.write',
            $source,
            'grid-runtime-v2.js must not use document.write().',
        );
    }

    #[Test]
    public function the_runtime_renders_via_text_content_and_create_element(): void
    {
        $source = self::runtimeSource();

        self::assertStringContainsString(
            '.textContent',
            $source,
            'grid-runtime-v2.js must render text via textContent.',
        );
        self::assertStringContainsString(
            'createElement(',
            $source,
            'grid-runtime-v2.js must build DOM nodes via createElement.',
        );
    }

    #[Test]
    public function the_runtime_sends_the_csrf_header_on_mutations(): void
    {
        // CSRF plumbing lives in the shared core (UiCoreAssetTest pins the
        // header inside it); the grid imports it — the import graph
        // guarantees the core is initialized, no fail-fast guard needed.
        self::assertMatchesRegularExpression(
            "/import \\{[^}]*withCsrf[^}]*\\} from 'platform-ui\\/core'/",
            self::runtimeSource(),
            'grid-runtime-v2.js must import CSRF header handling from platform-ui/core.',
        );
    }

    #[Test]
    public function link_hrefs_are_guarded_root_relative_with_no_backslash_bypass(): void
    {
        // The ONLY URL-from-data sink. `/\evil.com` normalises to
        // `//evil.com` in browsers, so the guard must reject `\` too.
        self::assertStringContainsString(
            '/^\\/(?![\\/\\\\])/.test(href)',
            self::runtimeSource(),
            'interpolateHref must keep the root-relative guard that also rejects the /\\ backslash bypass.',
        );
    }

    #[Test]
    public function action_routes_are_guarded_before_carrying_the_csrf_token(): void
    {
        $source = self::runtimeSource();

        self::assertStringContainsString(
            '/^\\/(?![\\/\\\\])/.test(route)',
            $source,
            'invokeAction must reject non-root-relative routes before fetching with the CSRF header.',
        );
        self::assertStringContainsString(
            "method !== 'POST' && method !== 'PUT' && method !== 'PATCH' && method !== 'DELETE'",
            $source,
            'invokeAction must allow only mutating verbs.',
        );
    }

    #[Test]
    public function the_grid_subscribes_its_feed_by_name_and_never_posts_to_it(): void
    {
        // verify:accept-test-change the dedicated-stream degrade gate this pinned is gone: feeds ride KISS and are controlled through HUG (feeds design step 6)
        $source = self::runtimeSource();

        self::assertStringContainsString('feed: contract.name', $source, 'the grid subscribes by the contract route name.');
        self::assertStringContainsString('channel.view(currentViewParams())', $source, 'a view change goes through the channel (HUG op: view).');
        self::assertStringNotContainsString('X-Semitexa-Stream-Rehydrate', $source, 'no view-change POST to the feed route.');
        self::assertStringNotContainsString('new EventSource(', $source);
    }

    #[Test]
    public function the_runtime_boots_from_the_v2_shell_marker(): void
    {
        self::assertStringContainsString(
            'data-ui-grid-v2',
            self::runtimeSource(),
            'grid-runtime-v2.js must boot from the [data-ui-grid-v2] shell marker.',
        );
    }

    /** The grid spoke English in every language: its words sat in the script, and no page could replace them. */
    #[Test]
    public function every_word_the_grid_says_is_one_the_page_translates(): void
    {
        $root = \dirname(__DIR__, 3);
        $script = (string) file_get_contents($root . '/src/Application/Static/js/grid-runtime-v2.js');
        $template = (string) file_get_contents($root . '/resources/twig/components/runtime/grid-v2.html.twig');

        self::assertGreaterThan(25, preg_match_all("/\\bword\\('([a-z_]+)', '([^']+)'/", $script, $said, PREG_SET_ORDER));
        $english = array_column($said, 2, 1);
        ksort($english);
        self::assertSame(1, preg_match('/for _word in \[([^\]]+)\]/', $template, $list));
        preg_match_all("/'([a-z_]+)'/", $list[1], $asked);
        sort($asked[1]);
        self::assertSame(array_keys($english), $asked[1], 'the template asks for exactly the words the script says');

        foreach (['en', 'uk'] as $locale) {
            $pack = json_decode((string) file_get_contents("{$root}/src/Application/View/locales/{$locale}.json"), true);
            self::assertIsArray($pack);
            foreach ($english as $key => $text) {
                $translated = $pack['grid.' . $key] ?? null;
                self::assertIsString($translated, "{$locale} {$key}");
                self::assertNotSame('', trim($translated), "{$locale} {$key}");
                if ($locale === 'en') {
                    self::assertSame($text, $translated, $key);
                }
                preg_match_all('/\{\w+\}/', $text, $values);
                foreach ($values[0] as $value) {
                    self::assertStringContainsString($value, $translated, "{$locale} {$key}");
                }
            }
        }

        // word() lives in the function that says it: said outside one, the grid drew nothing.
        foreach (preg_split('/^    function /m', $script) ?: [] as $function) {
            if (preg_match("/\\bword\\('/", $function) === 1) {
                self::assertStringContainsString('var word = wordsOf(root);', $function, substr($function, 0, 40));
            }
        }
    }

    /** The page size stood inside the table: a filter that matched nothing took it away. */
    #[Test]
    public function the_page_size_stays_when_there_are_no_rows(): void
    {
        $script = (string) file_get_contents(\dirname(__DIR__, 3) . '/src/Application/Static/js/grid-runtime-v2.js');

        self::assertStringContainsString("root.appendChild(foot);", $script);
        self::assertStringNotContainsString("tableWrap.appendChild(foot)", $script);
        self::assertStringContainsString("foot.appendChild(sizeLabel);", $script);
    }
}
