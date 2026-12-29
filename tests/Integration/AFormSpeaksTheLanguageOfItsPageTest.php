<?php

declare(strict_types=1);

namespace Semitexa\PlatformUi\Tests\Integration;

use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\Attributes\Test;
use PHPUnit\Framework\TestCase;
use Semitexa\Core\Support\CoroutineLocal;
use Semitexa\Locale\Context\LocaleContextStore;
use Semitexa\PlatformUi\Application\Component\Builtin\FieldComponent;
use Semitexa\PlatformUi\Application\Component\Builtin\FormComponent;
use Semitexa\PlatformUi\Application\Service\Component\UiComponentCatalog;
use Semitexa\PlatformUi\Application\Service\Component\UiComponentMetadataFactory;
use Semitexa\PlatformUi\Application\Service\Component\UiComponentRegistry;
use Semitexa\PlatformUi\Application\Service\Event\UiPageSseSession;
use Semitexa\PlatformUi\Application\Service\I18n\UiWords;
use Semitexa\PlatformUi\Application\Service\Submit\CacheBackedUiFormSubmitSecurityPolicy;
use Semitexa\PlatformUi\Application\Service\Twig\PlatformUiTwigExtension;
use Semitexa\PlatformUi\Application\Service\Validation\Rule\InRule;
use Semitexa\PlatformUi\Application\Service\Validation\Rule\MinLengthRule;
use Semitexa\PlatformUi\Application\Service\Validation\UiFieldValidationContext;
use Semitexa\PlatformUi\Application\Service\Validation\UiFieldValidator;
use Semitexa\PlatformUi\Domain\Exception\UiFormSubmitSecurityPolicyException;
use Semitexa\PlatformUi\Domain\Model\Event\UiFormSubmitResult;
use Semitexa\PlatformUi\Domain\Model\Event\UiFormSubmitSecurityContext;
use Semitexa\PlatformUi\Domain\Model\Event\UiInteractionEvent;
use Semitexa\Ssr\Application\Service\Asset\AssetCollector;
use Semitexa\Ssr\Application\Service\Asset\AssetCollectorStore;
use Semitexa\Ssr\Application\Service\Extension\TwigExtensionCatalog;
use Semitexa\Ssr\Application\Service\Extension\TwigExtensionRegistry;
use Semitexa\Ssr\Application\Service\I18n\Translator;
use Twig\Environment as TwigEnvironment;
use Twig\Loader\FilesystemLoader;
use Twig\TwigFunction;

/**
 * tk-forms-speak-the-page-language: the checks of a form's fields, its button, its status line and what it says of a
 * lost connection were English on a page of any language.
 */
final class AFormSpeaksTheLanguageOfItsPageTest extends TestCase
{
    private const string PACKS = __DIR__ . '/../../src/Application/View/locales';
    private const array FIELDS = [['n' => 'name', 'r' => [['n' => 'required', 'p' => []]]], ['n' => 'mail', 'r' => [['n' => 'email', 'p' => []]]]];
    private const array OF_THE_PROCESS = [LocaleContextStore::class, Translator::class, CoroutineLocal::class, UiComponentRegistry::class, TwigExtensionRegistry::class, AssetCollectorStore::class];

    /** @var array<class-string, array<string, mixed>> what the process has of its own, as this test found it */
    private array $had = [];

    protected function setUp(): void
    {
        foreach (self::OF_THE_PROCESS as $class) {
            $this->had[$class] = (new \ReflectionClass($class))->getStaticProperties();
        }
        // The catalogs and the page's collector are objects others hold: this test fills its own ones.
        UiComponentRegistry::setCatalog(new UiComponentCatalog());
        TwigExtensionRegistry::setCatalog(new TwigExtensionCatalog());
        (new \ReflectionProperty(AssetCollectorStore::class, 'staticFallback'))->setValue(null, null);
        Translator::reset();
        Translator::setPackageLocaleDirs(['platform-ui' => self::PACKS]);
        LocaleContextStore::setSupportedLocales(['en', 'uk']);
        LocaleContextStore::setFallbackLocale('en');
        LocaleContextStore::setLocale('uk');
    }

    protected function tearDown(): void
    {
        foreach ($this->had as $class => $properties) {
            foreach ($properties as $name => $value) {
                (new \ReflectionProperty($class, $name))->setValue(null, $value);
            }
        }
    }

    /** @return iterable<string, array{array<int, mixed>, string, string, 3?: array<string, string>}> the rule, a value it judges, what is said, the form's other values */
    public static function checks(): iterable
    {
        yield 'required' => [['required'], ' ', 'Це поле обов’язкове.'];
        yield 'date' => [['date'], '2026-02-30', 'Введіть правильну дату.'];
        yield 'datetime' => [['datetime'], 'now', 'Введіть правильні дату й час.'];
        yield 'email' => [['email'], 'ann@', 'Введіть правильну адресу електронної пошти.'];
        yield 'in' => [['in', 'red', 'blue'], 'green', 'Виберіть зі списку.'];
        yield 'integer' => [['integer'], '1.5', 'Введіть ціле число.'];
        yield 'max' => [['max', 10], '11', 'Введіть 10 або менше.'];
        yield 'maxLength' => [['maxLength', 3], 'abcd', 'Символів має бути не більше ніж 3.'];
        yield 'min' => [['min', 2], '1', 'Введіть 2 або більше.'];
        yield 'minLength' => [['minLength', 5], 'abcd', 'Символів має бути не менше ніж 5.'];
        yield 'number' => [['number'], 'ten', 'Введіть число.'];
        yield 'number, whole' => [['number', 0], '1.5', 'Введіть ціле число.'];
        yield 'number with a point' => [['number', 2], '1.234', 'Цифр після крапки має бути не більше ніж 2.'];
        yield 'sameAsField' => [['sameAsField', 'other'], 'a', 'Значення мають збігатися.', ['other' => 'b']];
        yield 'sameAsField without the other' => [['sameAsField', 'other'], 'a', 'Спершу заповніть пов’язане поле.'];
        yield 'sameAsField with its own message' => [['sameAsField', 'other', 'Type it twice.'], 'a', 'Type it twice.', ['other' => 'b']];
        yield 'sameAsField with the default one given' => [['sameAsField', 'other', 'Values must match.'], 'a', 'Values must match.', ['other' => 'b']];
        yield 'slug' => [['slug'], 'A b', 'Лише малі латинські літери, цифри та поодинокі дефіси.'];
        yield 'url' => [['url'], 'example.com', 'Введіть повну вебадресу (https://…).'];
        yield 'nothing wrong' => [['required'], 'Ann', 'Усе гаразд.'];
    }

    /**
     * @param array<int, mixed> $rule
     * @param array<string, string> $others
     */
    #[Test]
    #[DataProvider('checks')]
    public function a_field_is_told_of_its_check(array $rule, string $value, string $said, array $others = []): void
    {
        $wire = ['n' => array_shift($rule), 'p' => $rule];

        self::assertSame($said, self::toldOf(['r' => [$wire]], $value, $others));
    }

    /** Not by way of a field, which makes a text of whatever it is sent. */
    #[Test]
    public function a_choice_that_is_no_text_is_told_the_same(): void
    {
        self::assertSame('Виберіть зі списку.', (new UiFieldValidator())->validate([['red']], [new InRule(['red'])], new UiFieldValidationContext('platform.field', 'uci_0123456789abcdef', 'color'))->message);
    }

    /** A rule is pure, as its interface asks: it names its words, and the validator looks them up. */
    #[Test]
    public function a_rule_looks_nothing_up(): void
    {
        $context = new UiFieldValidationContext('platform.field', 'uci_0123456789abcdef', 'name');
        $found = (new MinLengthRule(5))->validate('abcd', $context);

        self::assertSame(['Please enter at least 5 characters.', 'check.min_length', ['count' => 5]], [$found?->message, $found?->messageKey, $found?->messageValues]);
        $rules = glob(\dirname(__DIR__, 2) . '/src/Application/Service/Validation/Rule/*.php') ?: [];
        self::assertNotSame([], $rules);
        foreach ($rules as $rule) {
            $source = (string) file_get_contents($rule);
            self::assertStringContainsString('::invalidSaying(', $source, basename($rule));
            self::assertStringNotContainsString('UiWords', $source, basename($rule));
        }
    }

    /** As every text of a page is: a site in French with Ukrainian for what French lacks. */
    #[Test]
    public function a_word_the_language_lacks_is_said_in_the_fallback_of_the_site(): void
    {
        LocaleContextStore::setSupportedLocales(['en', 'uk', 'fr']);
        LocaleContextStore::setLocale('fr');
        self::assertSame('This field is required.', self::toldOf(['r' => [['n' => 'required', 'p' => []]]], ''));

        LocaleContextStore::setFallbackLocale('uk');
        self::assertSame('Це поле обов’язкове.', self::toldOf(['r' => [['n' => 'required', 'p' => []]]], ''));
        self::assertStringContainsString('<button>Надіслати</button>', self::draw(['showSubmit' => true]));
    }

    #[Test]
    public function the_same_checks_speak_english_on_a_page_in_english(): void
    {
        LocaleContextStore::setLocale('en');

        self::assertSame(
            ['This field is required.', 'Please enter at least 5 characters.', 'Looks good.'],
            [
                self::toldOf(['r' => [['n' => 'required', 'p' => []]]], ''),
                self::toldOf(['r' => [['n' => 'minLength', 'p' => [5]]]], 'abcd'),
                self::toldOf(['r' => [['n' => 'required', 'p' => []]]], 'Ann'),
            ],
        );
    }

    #[Test]
    public function a_message_of_the_application_is_said_as_it_is(): void
    {
        $required = ['n' => 'required', 'p' => []];

        self::assertSame('Tell us your name.', self::toldOf(['r' => [$required + ['m' => 'Tell us your name.']]], ''));
        self::assertSame('Nice to meet you.', self::toldOf(['r' => [$required], 'vm' => 'Nice to meet you.'], 'Ann'));
        self::assertSame('Looks good.', self::toldOf(['r' => [$required], 'vm' => 'Looks good.'], 'Ann'), 'the default one, given');
        self::assertSame('', self::toldOf(['r' => [$required], 'vm' => ''], 'Ann'));
    }

    /** @return iterable<string, array{array<string, string>, string}> */
    public static function submits(): iterable
    {
        yield 'all is well' => [['name' => 'Ann', 'mail' => 'ann@example.test'], 'Усі поля заповнено правильно. Форму прийнято.'];
        yield 'one is not' => [['name' => 'Ann', 'mail' => 'ann'], 'Одне поле потребує уваги.'];
        yield 'two are not' => [['name' => '', 'mail' => 'ann'], 'Полів, що потребують уваги: 2.'];
    }

    /** @param array<string, string> $values */
    #[Test]
    #[DataProvider('submits')]
    public function a_form_says_what_a_submit_came_to(array $values, string $said): void
    {
        self::assertSame($said, self::statusAfter(['f' => self::FIELDS], $values));
    }

    #[Test]
    public function a_form_with_nothing_to_check_says_so(): void
    {
        self::assertSame('У формі немає полів.', self::statusAfter([], []));
    }

    #[Test]
    public function a_refused_token_is_explained(): void
    {
        $this->expectException(UiFormSubmitSecurityPolicyException::class);
        $this->expectExceptionMessage('Перевірка безпеки не пройшла. Перезавантажте форму й спробуйте ще раз.');

        $event = self::event('platform.form', 'form', 'submit', [], []);
        (new CacheBackedUiFormSubmitSecurityPolicy())->verify(new UiFormSubmitSecurityContext(
            formInstanceId: $event->instanceId,
            actionName: 'demo',
            dispatchId: 'd',
            fields: [],
            submitResult: UiFormSubmitResult::nothingToValidate(),
        ));
    }

    /** @return iterable<string, array{string, array<string, string>, string, string}> the language, the props, the button, the status line */
    public static function forms(): iterable
    {
        yield 'no text given at all' => ['uk', [], 'Надіслати', 'Жодного поля ще не перевірено.'];
        yield 'the default one, given' => ['uk', ['submitText' => 'Submit'], 'Submit', 'Жодного поля ще не перевірено.'];
        yield 'its own words' => ['uk', ['submitText' => 'Save the order', 'statusInitialMessage' => 'Paid.'], 'Save the order', 'Paid.'];
        yield 'a status line with nothing in it' => ['uk', ['statusInitialMessage' => ''], 'Надіслати', ''];
        yield 'in English' => ['en', [], 'Submit', 'No fields validated yet.'];
    }

    /** @param array<string, string> $props */
    #[Test]
    #[DataProvider('forms')]
    public function its_button_and_its_status_line_speak_it_too(string $language, array $props, string $button, string $status): void
    {
        LocaleContextStore::setLocale($language);

        $html = self::draw(['showSubmit' => true] + $props);

        self::assertStringContainsString("<button>{$button}</button>", $html);
        self::assertSame(1, preg_match('~data-ui-patch-target="form-status"[^>]*>([^<]*)</div>~', $html, $line));
        self::assertSame($status, $line[1]);
    }

    /** What js/event-runtime.js says as the fields are checked one by one. */
    #[Test]
    public function the_script_is_given_the_words_of_the_status_line(): void
    {
        self::assertSame(1, preg_match('~data-ui-form-words="([^"]*)"~', self::draw([]), $words));

        self::assertSame([
            'pending' => 'Жодного поля ще не перевірено.',
            'one_invalid' => 'Одне поле потребує уваги.',
            'many_invalid' => 'Полів, що потребують уваги: {count}.',
            'one_valid' => 'Одне поле перевірено. Усе гаразд.',
            'all_valid' => 'Перевірено полів: {count}. Усе гаразд.',
        ], json_decode(html_entity_decode($words[1]), true));
    }

    /** @return iterable<string, array{\Closure(): mixed}> */
    public static function partsOfAPage(): iterable
    {
        yield 'its stream alone' => [static fn (): string => UiPageSseSession::meta('live')];
        yield 'a component alone' => [static fn (): string => self::manifest()];
        yield 'two components and a stream' => [static fn (): string => self::manifest() . self::manifest() . UiPageSseSession::meta('live')];
    }

    /** @param \Closure(): mixed $draw */
    #[Test]
    #[DataProvider('partsOfAPage')]
    public function a_page_gives_its_scripts_the_words_of_a_lost_connection_once(\Closure $draw): void
    {
        $draw();
        $head = AssetCollectorStore::get()->takeHeadTags('');

        self::assertSame(1, preg_match_all('~<meta name="semitexa-ui-words" content="([^"]*)">~', $head, $words));
        $given = json_decode(html_entity_decode($words[1][0] ?? ''), true);
        self::assertSame([
            'not_done' => 'Не вдалося. Нічого не змінилося.',
            'stale' => 'Ця частина сторінки застаріла.',
            'reload' => 'Перезавантажити',
            'stopped' => 'Сторінка перестала оновлюватися. Перезавантажте її, щоб побачити нове.',
        ], $given);
    }

    /** One worker draws them one after another. */
    #[Test]
    public function each_page_is_given_the_words_of_its_own_language(): void
    {
        $given = [];
        foreach (['uk', 'en', 'uk'] as $language) {
            LocaleContextStore::setLocale($language);
            AssetCollectorStore::reset();
            UiWords::giveToPage();
            $head = AssetCollectorStore::get()->takeHeadTags('');
            $given[] = [str_contains($head, 'semitexa-ui-words'), str_contains($head, 'Перезавантажити')];
        }

        self::assertSame([[true, true], [false, false], [true, true]], $given, 'one in English is given none');
    }

    /** The English stands beside each call and in the pack: a word changed in one of them only would be said in two ways. */
    #[Test]
    public function the_english_of_the_code_is_the_english_of_the_pack(): void
    {
        $all = static function (): array {
            $said = [];
            foreach (self::checks() as $name => $check) {
                [$rule, $value] = $check;
                $said[$name] = self::toldOf(['r' => [['n' => array_shift($rule), 'p' => $rule]]], $value, $check[3] ?? []);
            }
            foreach (self::submits() as $name => [$values]) {
                $said[$name] = self::statusAfter(['f' => self::FIELDS], $values);
            }
            $said['nothing to check'] = self::statusAfter([], []);
            $said['form'] = preg_replace('~ data-ui-form-words="[^"]*"~', '', self::draw(['showSubmit' => true]));

            return $said;
        };
        LocaleContextStore::setLocale('en');
        $byPack = $all();
        Translator::setPackageLocaleDirs([]);

        self::assertSame($all(), $byPack);
        self::assertEquals(UiWords::PAGE, self::pack('en', 'page.'));
        self::assertSame(array_diff_key(self::pack('en', 'form.'), array_flip(['accepted', 'empty', 'security', 'submit'])), self::scriptSays('word'), 'the other four are said by the server alone');
        self::assertSame(self::pack('en', 'page.'), self::scriptSays('pageWord'));
    }

    #[Test]
    public function every_word_has_its_ukrainian_with_the_same_places_for_values(): void
    {
        foreach (['check.', 'form.', 'page.'] as $group) {
            $english = self::pack('en', $group);
            $ukrainian = self::pack('uk', $group);
            self::assertSame(array_keys($english), array_keys($ukrainian), $group);
            foreach ($ukrainian as $word => $text) {
                self::assertMatchesRegularExpression('/\p{Cyrillic}/u', $text, $group . $word);
                self::assertSame(self::placesIn($english[$word]), self::placesIn($text), $group . $word);
            }
        }
    }

    /** @return array<string, string> the words of one group, by their names in it */
    private static function pack(string $language, string $group): array
    {
        $words = [];
        $all = json_decode((string) file_get_contents(self::PACKS . "/{$language}.json"), true, flags: \JSON_THROW_ON_ERROR);
        foreach (is_array($all) ? $all : [] as $key => $text) {
            if (is_string($text) && str_starts_with((string) $key, $group)) {
                $words[substr((string) $key, \strlen($group))] = $text;
            }
        }
        ksort($words);

        return $words;
    }

    /** @return array<string, string> what js/event-runtime.js says by the function */
    private static function scriptSays(string $by): array
    {
        $script = (string) file_get_contents(\dirname(__DIR__, 2) . '/src/Application/Static/js/event-runtime.js');
        preg_match_all("/(?<![\\w.]){$by}\\('([a-z_]+)', '([^']+)'/", $script, $said);
        $words = array_combine($said[1], $said[2]);
        ksort($words);

        return $words;
    }

    /** @return list<string> */
    private static function placesIn(string $text): array
    {
        preg_match_all('/\{\w+\}/', $text, $places);
        sort($places[0]);

        return $places[0];
    }

    /**
     * @param array<string, mixed> $config
     * @param array<string, string> $others
     */
    private static function toldOf(array $config, string $value, array $others = []): ?string
    {
        $event = self::event('platform.field', 'input', 'change', $config + ['fn' => 'one'], $others, $value);

        return self::textFor('validation-message', (new FieldComponent())->onInputChanged($event)->patches);
    }

    /**
     * @param array<string, mixed> $config
     * @param array<string, string> $values
     */
    private static function statusAfter(array $config, array $values): ?string
    {
        return self::textFor('form-status', (new FormComponent())->onSubmit(self::event('platform.form', 'form', 'submit', $config, $values))->patches);
    }

    /** @param iterable<\Semitexa\PlatformUi\Domain\Model\Event\UiResponsePatch> $patches */
    private static function textFor(string $target, iterable $patches): ?string
    {
        foreach ($patches as $patch) {
            if ($patch->targetName === $target) {
                return is_string($patch->value) ? $patch->value : null;
            }
        }

        return null;
    }

    /**
     * @param array<string, mixed> $config
     * @param array<string, string> $values
     */
    private static function event(string $component, string $part, string $name, array $config, array $values, ?string $value = null): UiInteractionEvent
    {
        return new UiInteractionEvent(
            componentName: $component,
            instanceId: 'uci_0123456789abcdef',
            partName: $part,
            eventName: $name,
            updatesPath: null,
            payload: $value === null ? [] : ['value' => $value],
            issuedAt: time(),
            expiresAt: time() + 300,
            config: $config,
            formValues: $values,
        );
    }

    /** What a component's template prints for its events, by the function it calls. */
    private static function manifest(): string
    {
        UiComponentRegistry::register((new UiComponentMetadataFactory())->fromClass(FormComponent::class));
        (new PlatformUiTwigExtension())->registerFunctions();
        $catalog = (new \ReflectionMethod(TwigExtensionRegistry::class, 'catalog'))->invoke(null);
        self::assertInstanceOf(TwigExtensionCatalog::class, $catalog);
        /** @var array<string, array{callback: \Closure(array<string, mixed>, string): \Stringable}> $functions */
        $functions = (new \ReflectionProperty($catalog, 'functions'))->getValue($catalog); // only these: getFunctions() looks for every package's

        return (string) $functions['ui_event_manifest']['callback'](['_component' => ['name' => 'platform.form']], 'uci_0123456789abcdef');
    }

    /** @param array<string, mixed> $props */
    private static function draw(array $props): string
    {
        $loader = new FilesystemLoader();
        $loader->addPath(\dirname(__DIR__, 2) . '/resources/twig', 'platform-ui');
        // `debug` gives the compiled template a name of its own: under the same one the functions below were called in the next test's environment.
        $twig = new TwigEnvironment($loader, ['cache' => false, 'autoescape' => 'html', 'strict_variables' => false, 'debug' => true]);
        $twig->addFunction(new TwigFunction('trans', Translator::trans(...)));
        $twig->addFunction(new TwigFunction('primitive', static fn (string $name, array $given): string => "<{$name}>" . (is_string($given['text'] ?? null) ? $given['text'] : '') . "</{$name}>", ['is_safe' => ['html']]));
        // Everything else the markup calls (its assets, its slot, its signed events) draws nothing here.
        $twig->registerUndefinedFunctionCallback(static fn (string $name): TwigFunction => new TwigFunction($name, static fn (array $arguments = []): string => '', ['is_variadic' => true]));

        return $twig->render('@platform-ui/components/runtime/form.html.twig', $props);
    }
}
