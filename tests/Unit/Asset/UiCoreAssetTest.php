<?php

declare(strict_types=1);

namespace Semitexa\PlatformUi\Tests\Unit\Asset;

use PHPUnit\Framework\Attributes\Test;
use PHPUnit\Framework\TestCase;

/**
 * Static safety pins for ui-core.js — the shared client core every
 * platform-ui runtime depends on for HTML-escaping and CSRF plumbing.
 * The core MUST load before every other runtime (assets.json priority),
 * MUST be the single place that knows the CSRF cookie/header contract,
 * and — like every runtime — must never open an HTML/JS injection channel.
 */
final class UiCoreAssetTest extends TestCase
{
    private const CORE_PATH =
        __DIR__ . '/../../../src/Application/Static/js/ui-core.js';

    private const ASSETS_JSON_PATH =
        __DIR__ . '/../../../src/Application/Static/assets.json';

    private static function coreSource(): string
    {
        $source = file_get_contents(self::CORE_PATH);
        self::assertIsString($source);

        return $source;
    }

    /** @return array<string, array<string, mixed>> */
    private static function overrides(): array
    {
        $manifest = json_decode((string) file_get_contents(self::ASSETS_JSON_PATH), true);
        self::assertIsArray($manifest);
        self::assertIsArray($manifest['overrides'] ?? null);

        return $manifest['overrides'];
    }

    #[Test]
    public function the_request_limit_is_read_under_the_shadow_host_name_too(): void
    {
        // semitexa/ssr writes `request-max` on a shadow host and
        // `semitexa-request-max` everywhere else; the file check needs either.
        self::assertStringContainsString(
            'document.querySelector(\'meta[name="request-max"], meta[name="semitexa-request-max"]\')',
            self::coreSource(),
        );
    }

    #[Test]
    public function the_core_exists_at_the_documented_path(): void
    {
        self::assertFileExists(
            self::CORE_PATH,
            'ui-core.js must exist at the documented path.',
        );
    }

    #[Test]
    public function the_core_is_a_global_module_body_asset(): void
    {
        $override = self::overrides()['js/ui-core.js'] ?? null;
        self::assertIsArray(
            $override,
            'ui-core.js must be declared as an override in assets.json.',
        );
        self::assertSame('global', $override['scope']);
        self::assertSame('body', $override['position']);
        // The core is an ES module (its ESM exports are the migration path
        // for every runtime) and the import-map anchor for bare imports.
        self::assertSame('module', $override['attributes']['type'] ?? null);
        self::assertSame('platform-ui/core', $override['specifier'] ?? null);
    }

    #[Test]
    public function the_core_exposes_the_esm_surface(): void
    {
        // Dual-mode during the migration: the window shim for classic
        // runtimes AND named ESM exports for module runtimes. Both must
        // expose the same helpers.
        $source = self::coreSource();

        foreach (['esc', 'withCsrf', 'fetchJson', 'openFeedChannel', 'onReady'] as $name) {
            self::assertStringContainsString(
                'export const ' . $name,
                $source,
                "ui-core.js must export {$name} as a named ESM export.",
            );
        }
    }

    #[Test]
    public function the_core_loads_before_every_other_js_runtime(): void
    {
        $overrides = self::overrides();
        $corePriority = $overrides['js/ui-core.js']['priority'] ?? null;
        self::assertIsInt($corePriority);

        foreach ($overrides as $asset => $override) {
            if ($asset === 'js/ui-core.js' || !str_starts_with($asset, 'js/')) {
                continue;
            }
            self::assertIsInt($override['priority'] ?? null, "{$asset} must declare a priority.");
            self::assertLessThan(
                $override['priority'],
                $corePriority,
                "ui-core.js must load before {$asset} — every runtime depends on SemitexaUi.core.",
            );
        }
    }

    #[Test]
    public function the_core_owns_the_csrf_contract(): void
    {
        $source = self::coreSource();

        self::assertStringContainsString(
            'XSRF-TOKEN',
            $source,
            'ui-core.js must read the double-submit XSRF-TOKEN cookie.',
        );
        self::assertStringContainsString(
            'X-CSRF-Token',
            $source,
            'ui-core.js must echo the token back as the X-CSRF-Token header on unsafe methods.',
        );
    }

    #[Test]
    public function the_core_exports_the_shared_helpers(): void
    {
        $source = self::coreSource();

        foreach (['esc:', 'readCsrfToken:', 'withCsrf:', 'fetchJson:', 'openFeedChannel:', 'onReady:'] as $key) {
            self::assertStringContainsString(
                $key,
                $source,
                "ui-core.js must export {$key} on SemitexaUi.core.",
            );
        }
    }

    #[Test]
    public function the_core_extends_the_namespace_instead_of_replacing_it(): void
    {
        self::assertStringContainsString(
            'window.SemitexaUi = window.SemitexaUi || {}',
            self::coreSource(),
            'ui-core.js must extend the shared SemitexaUi namespace, never replace it.',
        );
    }

    #[Test]
    public function the_core_never_opens_an_injection_channel(): void
    {
        $source = self::coreSource();

        self::assertStringNotContainsString('innerHTML', $source);
        self::assertDoesNotMatchRegularExpression('/\beval\s*\(/', $source);
        self::assertDoesNotMatchRegularExpression('/\bnew\s+Function\s*\(/', $source);
        self::assertStringNotContainsString('document.write', $source);
    }

    #[Test]
    public function every_write_path_delegates_csrf_to_the_core(): void
    {
        // CsrfListener rejects authenticated unsafe requests without the
        // X-CSRF-Token header. Every runtime that POSTs must therefore route
        // its headers through the core — a bare Content-Type-only header
        // object on a fetch is exactly the hole this pin exists to prevent
        // (collab shipped one until the pre-push review caught it).
        $jsDir = \dirname(self::CORE_PATH);
        foreach (['grid-runtime-v2.js', 'form-collab-runtime.js', 'calendar-runtime.js', 'event-runtime.js'] as $file) {
            $source = (string) file_get_contents($jsDir . '/' . $file);
            self::assertDoesNotMatchRegularExpression(
                "/headers:\\s*\\{\\s*'Content-Type':\\s*'application\\/json'\\s*\\}/",
                $source,
                "{$file} must not POST with a bare Content-Type header — wrap it in core.withCsrf().",
            );
        }
    }

    #[Test]
    public function the_core_owns_the_declarative_form_behaviours(): void
    {
        // data-ui-inert-form / data-ui-confirm replaced the inline
        // onsubmit sprinkles across playground templates; the delegated
        // listener must stay in the core so the attributes keep working.
        $source = self::coreSource();

        self::assertStringContainsString('data-ui-inert-form', $source);
        self::assertStringContainsString('data-ui-confirm', $source);
    }

    #[Test]
    public function no_feed_opens_its_own_event_source(): void
    {
        // verify:accept-test-change ui-core no longer owns a dedicated EventSource at all: every feed rides the page's one KISS stream (feeds design step 6)
        // Frames travel only on KISS, the page's one stream, which
        // event-runtime owns. A feed runtime — or the shared channel itself —
        // that opens a stream of its own is a second door.
        $jsDir = \dirname(self::CORE_PATH);
        foreach (['ui-core.js', 'grid-runtime-v2.js', 'form-collab-runtime.js', 'calendar-runtime.js'] as $file) {
            self::assertStringNotContainsString(
                'new EventSource(',
                (string) file_get_contents($jsDir . '/' . $file),
                "{$file} must take live feeds from SemitexaUi.core.openFeedChannel, which rides KISS.",
            );
        }
        self::assertStringContainsString('mgr.subscribe({ feed: opts.feed, patches:', self::coreSource());
    }

    #[Test]
    public function every_feature_runtime_boots_through_the_one_element_lifecycle(): void
    {
        // tk-cm-client-core: one MutationObserver, one boot, one teardown rule.
        // Each runtime used to carry its own (five observers, three different
        // re-scan events), so a deferred block booted a grid but not a calendar.
        self::assertSame(1, substr_count(self::coreSource(), 'new MutationObserver('));
        $jsDir = \dirname(self::CORE_PATH);
        foreach ([
            'grid-runtime-v2.js' => "mount('[data-ui-grid-v2]'",
            'form-collab-runtime.js' => 'mount(MANIFEST_SELECTOR',
            'calendar-runtime.js' => "mount('[data-ui-calendar]'",
            'date-field-runtime.js' => "mount('[data-ui-date-field]'",
            'event-runtime.js' => "mount('script[type=\"application/json\"][data-ui-event-manifest]'",
        ] as $file => $mountCall) {
            $source = (string) file_get_contents($jsDir . '/' . $file);
            self::assertStringContainsString($mountCall, $source, "{$file} must boot through core.mount");
            self::assertStringNotContainsString('new MutationObserver(', $source, "{$file} must not observe the DOM itself");
            self::assertStringNotContainsString('semitexa:navigation:committed', $source, "{$file} must not re-scan on its own events");
        }
    }

    #[Test]
    public function every_runtime_delegates_escaping_to_the_core(): void
    {
        // No runtime may keep a private HTML-escape copy — drift between
        // copies is how the pre-core duplication started.
        $jsDir = \dirname(self::CORE_PATH);
        foreach ((array) glob($jsDir . '/*.js') as $file) {
            if (basename((string) $file) === 'ui-core.js') {
                continue;
            }
            $source = (string) file_get_contents((string) $file);
            self::assertDoesNotMatchRegularExpression(
                '/function\s+esc(?:Html|apeHtml)?\s*\(/',
                $source,
                basename((string) $file) . ' must use SemitexaUi.core.esc instead of a private escape helper.',
            );
        }
    }
}
