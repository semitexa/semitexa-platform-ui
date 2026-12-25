<?php

declare(strict_types=1);

namespace Semitexa\PlatformUi\Tests\Integration;

use PHPUnit\Framework\Attributes\Test;
use PHPUnit\Framework\Attributes\TestWith;
use PHPUnit\Framework\TestCase;
use Semitexa\PlatformUi\Application\Component\Builtin\FormComponent;
use Semitexa\PlatformUi\Application\Service\Access\UiPermissions;
use Semitexa\PlatformUi\Application\Service\Component\UiComponentMetadataFactory;
use Semitexa\PlatformUi\Application\Service\Component\UiComponentRegistry;
use Semitexa\PlatformUi\Application\Service\Event\AllowAllUiInteractionAuthorizer;
use Semitexa\PlatformUi\Application\Service\Event\UiInteractionAuthorizerInterface;
use Semitexa\PlatformUi\Application\Service\Event\UiRefreshAuthorizerInterface;
use Semitexa\PlatformUi\Application\Service\Refresh\UiRefreshFinisher;
use Semitexa\PlatformUi\Application\Service\Submit\CacheBackedUiFormSubmitSecurityPolicy;
use Semitexa\PlatformUi\Application\Service\Submit\InMemoryUiFormSubmitCsrfTokenStore;
use Semitexa\PlatformUi\Application\Service\Submit\UiFormSubmitActionInterface;
use Semitexa\PlatformUi\Application\Service\Submit\UiFormSubmitActionRegistry;
use Semitexa\PlatformUi\Application\Service\Submit\UiFormSubmitCsrfTokenStore;
use Semitexa\PlatformUi\Application\Service\Submit\UiFormSubmitSecurityPolicy;
use Semitexa\PlatformUi\Application\Service\Twig\PlatformUiTwigExtension;
use Semitexa\PlatformUi\Domain\Model\Component\UiComponentMetadata;
use Semitexa\PlatformUi\Domain\Model\Component\UiExternalHandlerMetadata;
use Semitexa\PlatformUi\Domain\Model\Component\UiOnMetadata;
use Semitexa\PlatformUi\Domain\Model\Event\UiFormSubmitActionContext;
use Semitexa\PlatformUi\Domain\Model\Event\UiFormSubmitActionResult;
use Semitexa\PlatformUi\Domain\Model\Event\UiInteractionEvent;
use Semitexa\PlatformUi\Tests\Support\HugDispatch;
use Semitexa\Ssr\Application\Service\Extension\TwigExtensionRegistry;
use Semitexa\Ssr\Application\Service\UiEvent\SignedContextBinding;

/**
 * A form left open for longer than its event contexts live. The page sends the
 * token on the form's root and has its events signed again, with the fields and
 * the action it was drawn with. Drawn again from its props instead, it came
 * back without its fields: nothing was sent, nothing was checked, and the
 * person read that it was accepted.
 */
final class ExpiredFormTest extends TestCase
{
    private const FORM = 'uci_expired_form_0001';

    private string|false $previousSecret = false;
    private string|false $previousEnv = false;
    /** @var array{session: mixed, t: string}|null */
    private ?array $previousBinding = null;
    /** @var array<string, mixed>|null the Twig functions as they were */
    private ?array $previousFunctions = null;

    protected function setUp(): void
    {
        $this->previousSecret = getenv('APP_SECRET');
        $this->previousEnv = getenv('APP_ENV');
        putenv('APP_SECRET=platform-ui-expired-form-test');
        putenv('APP_ENV=dev');
        $this->previousBinding = SignedContextBinding::snapshot();
        SignedContextBinding::bind('session-A', 'default');
        UiComponentRegistry::reset();
        UiComponentRegistry::register((new UiComponentMetadataFactory())->fromClass(FormComponent::class));
        UiFormSubmitSecurityPolicy::setActive(new CacheBackedUiFormSubmitSecurityPolicy());
        UiFormSubmitCsrfTokenStore::setActive(new InMemoryUiFormSubmitCsrfTokenStore());
        UiFormSubmitActionRegistry::setDiscovered([ExpiredFormAction::NAME => new ExpiredFormAction()]);
        ExpiredFormAction::$got = [];
    }

    protected function tearDown(): void
    {
        if ($this->previousFunctions !== null) {
            (new \ReflectionProperty($this->catalog(), 'functions'))->setValue($this->catalog(), $this->previousFunctions);
        }
        UiPermissions::reset();
        UiComponentRegistry::reset();
        UiFormSubmitActionRegistry::reset();
        UiFormSubmitSecurityPolicy::reset();
        UiFormSubmitCsrfTokenStore::reset();
        SignedContextBinding::restore($this->previousBinding);
        putenv($this->previousSecret === false ? 'APP_SECRET' : 'APP_SECRET=' . $this->previousSecret);
        putenv($this->previousEnv === false ? 'APP_ENV' : 'APP_ENV=' . $this->previousEnv);
    }

    #[Test]
    public function its_submit_goes_through_with_the_fields_and_the_action_it_was_drawn_with(): void
    {
        [$code, $answer] = $this->send($this->token($this->drawn()));

        self::assertSame(200, $code);
        self::assertSame([['replace', self::FORM, 'event-manifest']], array_map(static fn (array $patch): array => [$patch['op'], $patch['target']['instance'], $patch['target']['name'] ?? null], $answer['patches']), 'nothing else on the page changes');
        $context = $this->context($answer['patches'][0]['value']);

        $empty = $this->send($context, ['form' => ['values' => ['name' => '']]])[1];
        self::assertSame(['ui-form:invalid', []], [$this->event($empty), ExpiredFormAction::$got], 'its fields are still checked');
        $sent = $this->send($context, ['form' => ['values' => ['name' => 'Ada']]])[1];
        self::assertSame(['ui-form:accepted', [['name' => 'Ada']]], [$this->event($sent), ExpiredFormAction::$got]);
    }

    #[Test]
    public function a_page_drawn_for_another_visitor_gets_nothing_signed(): void
    {
        $token = $this->token($this->drawn());
        UiPermissions::actAsHolding([]);

        [$code, $answer] = $this->send($token);

        self::assertSame([403, 'refresh_subject_changed'], [$code, $answer['reason']]);
        self::assertArrayNotHasKey('patches', $answer);
    }

    #[Test]
    public function an_application_that_denies_the_form_is_asked_before_its_events_are_signed_again(): void
    {
        $denies = new class implements UiInteractionAuthorizerInterface, UiRefreshAuthorizerInterface {
            /** @var list<array{string, string, array<string, mixed>}> */
            public array $asked = [];

            public function authorize(UiInteractionEvent $event, UiComponentMetadata $component, UiOnMetadata $eventMeta): bool
            {
                return true;
            }

            public function authorizeExternal(UiInteractionEvent $event, UiComponentMetadata $component, UiExternalHandlerMetadata $externalMeta): bool
            {
                return true;
            }

            public function authorizeRefresh(UiComponentMetadata $component, string $instanceId, array $props): bool
            {
                $this->asked[] = [$component->name, $instanceId, $props];

                return false;
            }
        };

        [$code, $answer] = $this->send($this->token($this->drawn()), authorizer: $denies);

        self::assertSame([403, 'refresh_forbidden'], [$code, $answer['reason']]);
        self::assertArrayNotHasKey('patches', $answer);
        self::assertSame([['platform.form', self::FORM, ['title' => 'New person']]], $denies->asked);
    }

    #[Test]
    #[TestWith([null, ['fields' => '<label>Name</label>'], true])]
    #[TestWith([null, ['fields' => ''], false])]
    #[TestWith([true, [], true])]
    #[TestWith([false, ['fields' => '<label>Name</label>'], false])]
    public function a_component_with_something_in_its_slots_needs_not_say_that_its_props_do_not_draw_it(?bool $renew, array $slots, bool $signedAgain): void
    {
        self::assertSame($signedAgain, str_contains($this->drawn($slots, $renew), ' data-ui-renew '));
    }

    #[Test]
    #[TestWith(['form.html.twig'])]
    #[TestWith(['grid-v2.html.twig'])]
    #[TestWith(['command-palette.html.twig'])]
    public function a_component_the_browser_fills_says_it(string $template): void
    {
        self::assertMatchesRegularExpression('/\{\{ ui_event_manifest\([^)]*, renew: true\) \}\}/', (string) file_get_contents(\dirname(__DIR__, 2) . '/resources/twig/components/runtime/' . $template));
    }

    /**
     * The form's root with its manifest, by the function its template calls.
     *
     * @param array<string, mixed> $slots
     */
    private function drawn(array $slots = ['fields' => '<label>Name</label>'], ?bool $renew = null): string
    {
        $functions = new \ReflectionProperty($this->catalog(), 'functions');
        $this->previousFunctions ??= $functions->getValue($this->catalog());
        (new PlatformUiTwigExtension())->registerFunctions();
        $handle = UiFormSubmitCsrfTokenStore::getActive()->issue(600);

        $manifest = $functions->getValue($this->catalog())['ui_event_manifest']['callback'](
            ['_component' => ['name' => 'platform.form'], '_slots' => $slots, '_props' => ['title' => 'New person']],
            self::FORM,
            null,
            ['form.submit' => [
                'f' => [['n' => 'name', 'i' => 'uci_expired_form_name', 'r' => [['n' => 'required']], 'q' => true]],
                'a' => ExpiredFormAction::NAME,
                's' => ['k' => $handle->id, 't' => $handle->raw],
            ]],
            renew: $renew,
        );

        return '<div data-ui-component-instance-id="' . self::FORM . '">' . $manifest . '</div>';
    }

    private function token(string $html): string
    {
        $html = (new UiRefreshFinisher())->finish('platform.form', FormComponent::class, self::FORM, ['title' => 'New person'], $html);
        self::assertSame(1, preg_match('/ data-ui-refresh="([^"]+)"/', $html, $m), $html);

        return html_entity_decode($m[1]);
    }

    /** The one context of a manifest. */
    private function context(string $manifest): string
    {
        self::assertSame(1, preg_match_all('/"ctx":"([^"]+)"/', $manifest, $m), $manifest);

        return $m[1][0];
    }

    /**
     * @param array<string, mixed> $payload
     * @return array{int, array<string, mixed>}
     */
    private function send(string $context, array $payload = [], UiInteractionAuthorizerInterface $authorizer = new AllowAllUiInteractionAuthorizer()): array
    {
        $response = (new HugDispatch())->withAuthorizer($authorizer)->send($context, 'ui_evt_' . bin2hex(random_bytes(16)), $payload);

        return [$response->getStatusCode(), HugDispatch::json($response)];
    }

    /** @param array<string, mixed> $answer */
    private function event(array $answer): ?string
    {
        return array_column(array_filter($answer['patches'] ?? [], static fn (array $patch): bool => $patch['op'] === 'dispatch'), 'value')[0] ?? null;
    }

    private function catalog(): object
    {
        return (new \ReflectionMethod(TwigExtensionRegistry::class, 'catalog'))->invoke(null);
    }
}

final class ExpiredFormAction implements UiFormSubmitActionInterface
{
    public const NAME = 'test.expired';

    /** @var list<array<string, mixed>> the values of every submit that reached it */
    public static array $got = [];

    public function name(): string
    {
        return self::NAME;
    }

    public function handle(UiFormSubmitActionContext $context): UiFormSubmitActionResult
    {
        self::$got[] = $context->values;

        return UiFormSubmitActionResult::accepted('Saved.');
    }
}
