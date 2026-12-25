<?php

declare(strict_types=1);

namespace Semitexa\PlatformUi\Tests\Integration;

use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\Attributes\Test;
use PHPUnit\Framework\TestCase;
use Semitexa\Locale\Context\LocaleContextStore;
use Semitexa\Ssr\Application\Service\Extension\LocaleTwigExtension;
use Twig\Environment as TwigEnvironment;
use Twig\Loader\FilesystemLoader;
use Twig\TwigFunction;

/**
 * A grid asks for its contract and its rows, a calendar for its events, after the page has come. On a
 * page at /uk/... they asked at addresses without a language, and the labels of the columns and the
 * refusals came in the site's default one.
 */
final class EndpointLanguageRenderTest extends TestCase
{
    /** @var array<string, mixed> the language of the process, as this test found it */
    private array $before = [];

    protected function setUp(): void
    {
        $this->before = (new \ReflectionClass(LocaleContextStore::class))->getStaticProperties();
    }

    protected function tearDown(): void
    {
        foreach ($this->before as $property => $value) {
            (new \ReflectionProperty(LocaleContextStore::class, $property))->setValue(null, $value);
        }
    }

    /** @return iterable<string, array{string, string, string, 3?: bool}> the language of the page, the endpoint as given and as asked, whether addresses carry a language */
    public static function endpoints(): iterable
    {
        yield 'a page in Ukrainian' => ['uk', '/orders/feed', '/uk/orders/feed'];
        yield 'an endpoint that names it already' => ['uk', '/uk/orders/feed', '/uk/orders/feed'];
        yield 'a page in the default language' => ['en', '/orders/feed', '/orders/feed'];
        yield 'a site whose addresses carry none' => ['uk', '/orders/feed', '/orders/feed', false];
        yield 'another site' => ['uk', 'https://other.example/feed', 'https://other.example/feed'];
        yield 'another site, the short way' => ['uk', '//other.example/feed', '//other.example/feed'];
        yield 'another site, as a browser reads it' => ['uk', '/\\other.example/feed', '/\\other.example/feed'];
    }

    #[Test]
    #[DataProvider('endpoints')]
    public function a_grid_asks_its_feed_in_the_language_of_its_page(string $language, string $given, string $asked, bool $prefixed = true): void
    {
        self::pageIn($language, $prefixed);

        $html = self::render('grid-v2', $given);

        self::assertSame(['data-ui-grid-endpoint' => $asked], self::attributes($html, 'data-ui-grid-endpoint'));
    }

    #[Test]
    #[DataProvider('endpoints')]
    public function a_calendar_asks_and_saves_in_the_language_of_its_page(string $language, string $given, string $asked, bool $prefixed = true): void
    {
        self::pageIn($language, $prefixed);

        $html = self::render('calendar', $given);

        self::assertSame(
            ['data-ui-calendar-endpoint' => $asked, 'data-ui-calendar-save' => $asked . '/save', 'data-ui-calendar-delete' => $asked . '/delete'],
            self::attributes($html, 'data-ui-calendar-(?:endpoint|save|delete)'),
        );
    }

    /** On a site in English and Ukrainian, English the default. */
    private static function pageIn(string $language, bool $prefixed): void
    {
        LocaleContextStore::setUrlPrefixEnabled($prefixed);
        LocaleContextStore::setDefaultLocale('en');
        LocaleContextStore::setSupportedLocales(['en', 'uk']);
        LocaleContextStore::setLocale($language);
    }

    private static function render(string $template, string $endpoint): string
    {
        $loader = new FilesystemLoader();
        $loader->addPath(\dirname(__DIR__, 2) . '/resources/twig', 'platform-ui');
        $twig = new TwigEnvironment($loader, ['cache' => false, 'autoescape' => 'html', 'strict_variables' => false]);
        $twig->addFunction(new TwigFunction('locale_url', (new LocaleTwigExtension())->localeUrl(...)));
        // Everything else the markup calls (words, assets, the live channel) draws nothing here.
        $twig->registerUndefinedFunctionCallback(static fn (string $name): TwigFunction => new TwigFunction($name, static fn (array $arguments = []): string => '', ['is_variadic' => true]));

        return $twig->render("@platform-ui/components/runtime/{$template}.html.twig", ['endpoint' => $endpoint]);
    }

    /** @return array<string, string> */
    private static function attributes(string $html, string $name): array
    {
        preg_match_all('~\s(' . $name . ')="([^"]*)"~', $html, $found);

        return array_combine($found[1], array_map(html_entity_decode(...), $found[2]));
    }
}
