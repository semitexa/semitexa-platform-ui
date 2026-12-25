<?php

declare(strict_types=1);

namespace Semitexa\PlatformUi\Tests\Unit\Refresh;

use PHPUnit\Framework\Attributes\Test;
use PHPUnit\Framework\Attributes\TestWith;
use PHPUnit\Framework\TestCase;
use Semitexa\PlatformUi\Application\Service\Component\UiComponentMetadataFactory;
use Semitexa\PlatformUi\Application\Service\Component\UiComponentRegistry;
use Semitexa\PlatformUi\Application\Service\Event\UiEventManifestBuilder;
use Semitexa\PlatformUi\Application\Service\Event\UiRefreshAuthorizerInterface;
use Semitexa\PlatformUi\Application\Service\Primitive\Builtin\ButtonPrimitive;
use Semitexa\PlatformUi\Application\Service\Refresh\UiRefreshFinisher;
use Semitexa\PlatformUi\Application\Service\State\UiComponentStates;
use Semitexa\PlatformUi\Application\Service\Submit\InMemoryUiFormSubmitCsrfTokenStore;
use Semitexa\PlatformUi\Application\Service\Submit\UiFormSubmitCsrfTokenStore;
use Semitexa\PlatformUi\Attribute\UiOn;
use Semitexa\PlatformUi\Attribute\UiPart;
use Semitexa\PlatformUi\Domain\Contract\UiPartDataProviderInterface;
use Semitexa\PlatformUi\Domain\Exception\UiInteractionUnprocessableException;
use Semitexa\PlatformUi\Domain\Model\Component\UiComponentMetadata;
use Semitexa\PlatformUi\Domain\Model\Component\UiExternalHandlerMetadata;
use Semitexa\PlatformUi\Domain\Model\Component\UiPartContext;
use Semitexa\PlatformUi\Domain\Model\Event\UiInteractionEvent;
use Semitexa\PlatformUi\Domain\Model\Event\UiResponsePatch;
use Semitexa\PlatformUi\Tests\Support\KeptStatics;
use Semitexa\PlatformUi\Tests\Support\MemoryStateStore;
use Semitexa\Ssr\Application\Service\UiEvent\SignedContext;
use Semitexa\Ssr\Application\Service\UiEvent\SignedContextBinding;
use Semitexa\Ssr\Attribute\AsComponent;
use Twig\Markup;

/**
 * A component with events carries a token that can only draw it again: the
 * same component, instance and props, for the same subject and session. A
 * wrapper, a stateful component, or one drawn outside a session gets none.
 * One that its props do not draw (its manifest says `data-ui-renew`) has its
 * events signed again instead. The dispatcher side is pinned in
 * UiEffectVocabularyTest and ExpiredFormTest.
 */
final class UiRefreshFinisherTest extends TestCase
{
    private const INTERACTIVE = '<div class="ui-x" data-ui-component-instance-id="uci_1"><button data-ui-part="go">Go</button>'
        . '<script type="application/json" data-ui-event-manifest="uci_1">{}</script></div>';

    private ?string $previousSecret = null;
    private ?string $previousEnv = null;
    /** @var array{session: mixed, t: string}|null */
    private ?array $previousBinding = null;
    private KeptStatics $statics;

    protected function setUp(): void
    {
        $secret = getenv('APP_SECRET');
        $this->previousSecret = $secret === false ? null : $secret;
        $env = getenv('APP_ENV');
        $this->previousEnv = $env === false ? null : $env;
        putenv('APP_SECRET=platform-ui-test-secret');
        putenv('APP_ENV=dev');
        $this->previousBinding = SignedContextBinding::snapshot();
        SignedContextBinding::bind('session-A', 'default');

        $this->statics = KeptStatics::of(UiComponentRegistry::class, UiComponentStates::class, UiFormSubmitCsrfTokenStore::class);
        $factory = new UiComponentMetadataFactory();
        UiComponentRegistry::register($factory->fromClass(RefreshButtonFixture::class));
        UiComponentRegistry::register($factory->fromClass(RefreshStatefulFixture::class));
    }

    protected function tearDown(): void
    {
        $this->statics->putBack();
        SignedContextBinding::restore($this->previousBinding);
        putenv($this->previousSecret === null ? 'APP_SECRET' : 'APP_SECRET=' . $this->previousSecret);
        putenv($this->previousEnv === null ? 'APP_ENV' : 'APP_ENV=' . $this->previousEnv);
    }

    #[Test]
    public function an_interactive_root_carries_a_token_naming_what_it_was_drawn_from(): void
    {
        $html = (new UiRefreshFinisher())->finish('refresh.button', RefreshButtonFixture::class, 'uci_1', ['instanceId' => 'uci_1', 'label' => 'Go'], self::INTERACTIVE);

        self::assertSame(1, preg_match('/^<div class="ui-x"[^>]* data-ui-refresh="([^"]+)"/', $html, $m), $html);
        $token = html_entity_decode($m[1]);
        $claims = SignedContext::verify($token);
        self::assertIsArray($claims);
        self::assertEquals(['rf' => 'refresh.button', 'i' => 'uci_1', 'pr' => ['label' => 'Go'], 'who' => ''], array_intersect_key($claims, ['rf' => 1, 'i' => 1, 'pr' => 1, 'who' => 1, 'sub' => 1]));
        self::assertSame([true, false], [isset($claims['rf']), isset($claims['rn'])], 'drawn again, not signed again');
        self::assertArrayNotHasKey('p', $claims, 'it names no part, so it is never an event context');
        self::assertArrayNotHasKey('e', $claims);
        self::assertGreaterThan(time() + SignedContext::DEFAULT_TTL_SECONDS, $claims['exp']);

        SignedContextBinding::bind('session-B', 'default');
        self::assertNull(SignedContext::verify($token), 'another session cannot use it');
    }

    /**
     * @param array<string, mixed> $carried what each context carries beside its part, event and config
     * @param array<string, mixed> $props
     */
    #[Test]
    #[TestWith([['pr' => ['title' => 'Order']], ['title' => 'Order']])]
    #[TestWith([['pl' => ['title', 'when']], ['title' => 'Order', 'when' => new \DateTimeImmutable('2026-12-25')]])]
    public function events_its_props_do_not_draw_are_signed_again_with_what_they_were_signed_with(array $carried, array $props): void
    {
        UiComponentRegistry::registerExternal(new UiExternalHandlerMetadata('refresh.button', RefreshButtonFixture::class, 'stop', 'hover', RefreshDataFixture::class));
        $config = ['go.click' => ['a' => 'orders.save', 'f' => [['n' => 'name', 'l' => 'Name <b>"it\'s"</script>']]]];
        $drawn = $this->manifest(renew: true, config: $config, props: $props, ttl: 120);

        $token = $this->token($drawn);
        $again = UiRefreshFinisher::redraw($token, static fn (): string => self::fail('it must not be drawn again'));

        self::assertSame([[UiResponsePatch::OP_REPLACE, 'uci_1', 'event-manifest']], array_map(static fn (UiResponsePatch $patch): array => [$patch->op, $patch->targetInstance, $patch->targetName], $again->patches));
        $signed = $this->contexts((string) $again->patches[0]->value);
        self::assertEquals($this->contexts($drawn), $signed);
        $bound = ['c' => 'refresh.button', 'i' => 'uci_1', 'sub' => 'page_session_1', 'dp' => RefreshDataFixture::class] + $carried;
        self::assertEquals([
            ['p' => 'go', 'e' => 'click', 'cfg' => $config['go.click'], 'life' => 120] + $bound,
            ['p' => 'stop', 'e' => 'click', 'life' => 120] + $bound,
            ['p' => 'stop', 'e' => 'hover', 'life' => 120] + $bound,
        ], $signed);
    }

    #[Test]
    public function a_form_signed_again_gets_a_one_time_token_nobody_has_spent(): void
    {
        $store = new InMemoryUiFormSubmitCsrfTokenStore();
        UiFormSubmitCsrfTokenStore::setActive($store);
        $spent = $store->issue(600);
        $store->consume($spent->id, $spent->raw);
        $token = $this->token($this->manifest(renew: true, config: ['go.click' => ['a' => 'orders.save', 's' => ['k' => $spent->id, 't' => $spent->raw]]]));

        $config = $this->contexts((string) UiRefreshFinisher::redraw($token, null)->patches[0]->value)[0]['cfg'];

        self::assertSame('orders.save', $config['a']);
        self::assertTrue($store->consume($config['s']['k'], $config['s']['t']));
    }

    #[Test]
    public function state_the_server_keeps_is_still_there_after_its_events_are_signed_again(): void
    {
        $store = new MemoryStateStore();
        UiComponentStates::use($store);
        $manifest = $this->manifest(renew: true, props: ['rows' => str_repeat('r', 2000)]);
        $token = $this->token($manifest);
        self::assertSame([true, false], [isset($token['st']), isset($token['pr'])], 'props kept on the server never go into the page');
        $kept = $store->items;
        self::assertCount(1, $kept);

        $signed = $this->contexts((string) UiRefreshFinisher::redraw($token, null)->patches[0]->value);

        self::assertSame([array_key_first($kept), array_key_first($kept)], array_column($signed, 'st'));
        self::assertEquals($this->contexts($manifest), $signed, 'its key alone, though it was read');
        self::assertSame($kept, $store->items);

        $store->items = [];
        $this->expectExceptionObject(new UiInteractionUnprocessableException('state_expired', 'This view has expired. Reload the page.'));
        UiRefreshFinisher::redraw($token, null);
    }

    /** What the page was drawn with has nowhere to be kept, and once there is a place, an event has saved newer. */
    #[Test]
    #[TestWith([2000, 'pr'])]
    #[TestWith([5000, 'pl'])]
    public function what_an_event_saved_stays_when_the_page_was_drawn_without_a_store(int $bytes, string $carried): void
    {
        $manifest = $this->manifest(renew: true, props: ['rows' => str_repeat('r', $bytes)]);
        $token = $this->token($manifest);
        self::assertSame([true, false], [isset($token[$carried]), isset($token['st'])]);
        $store = new MemoryStateStore();
        UiComponentStates::use($store);
        $key = (string) UiComponentStates::persist(RefreshButtonFixture::class, 'uci_1', ['rows' => str_repeat('n', $bytes)]);
        $newer = $store->items;
        self::assertSame([$key], array_keys($newer));

        $signed = $this->contexts((string) UiRefreshFinisher::redraw($token, null)->patches[0]->value);

        self::assertEquals($this->contexts($manifest), $signed);
        self::assertSame($newer, $store->items);
    }

    /** A server from before it knows `rf` alone, and would draw the component without what stood in it. */
    #[Test]
    public function the_token_to_sign_again_goes_by_another_name_than_the_one_to_draw(): void
    {
        $token = $this->token($this->manifest(renew: true));
        self::assertSame(['refresh.button', false], [$token['rn'], isset($token['rf'])]);

        unset($token['ev']);
        $again = UiRefreshFinisher::redraw($token, static fn (): string => self::fail('it must not be drawn again'));
        self::assertSame('event-manifest', $again->patches[0]->targetName);
    }

    /** A page open since before an update carries the token to draw whatever the component. */
    #[Test]
    public function what_its_props_do_not_draw_is_not_drawn_for_a_page_from_before_that_was_known(): void
    {
        $asked = ['rf' => 'refresh.button', 'i' => 'uci_1', 'who' => '', 'pr' => ['title' => 'Order']];
        $draws = static fn (string $manifest): \Closure => static fn (string $name, array $props): string => $name . json_encode($props) . $manifest;

        $plain = $this->manifest(renew: true, instance: 'uci_2') . $this->manifest(renew: false);
        $patch = UiRefreshFinisher::redraw($asked, $draws($plain))->patches[0];
        self::assertSame([UiResponsePatch::OP_MORPH, 'uci_1', 'refresh.button{"instanceId":"uci_1","title":"Order"}' . $plain], [$patch->op, $patch->targetInstance, $patch->value]);

        $this->expectExceptionObject(new UiInteractionUnprocessableException('state_expired', 'This view has expired. Reload the page.'));
        UiRefreshFinisher::redraw($asked, $draws($this->manifest(renew: true)));
    }

    /** The state is read first, for the authorizer to be told of it; an event may save newer before the answer. */
    #[Test]
    public function what_is_saved_while_the_events_are_signed_again_stays(): void
    {
        $store = new MemoryStateStore();
        UiComponentStates::use($store);
        $token = $this->token($this->manifest(renew: true, props: ['rows' => str_repeat('r', 2000)]));
        $key = (string) $token['st'];
        $meanwhile = new class(static fn () => $store->put($key, ['rows' => 'newer'], 60)) implements UiRefreshAuthorizerInterface {
            public function __construct(private readonly \Closure $save)
            {
            }

            public function authorizeRefresh(UiComponentMetadata $component, string $instanceId, array $props): bool
            {
                ($this->save)();

                return true;
            }
        };

        $signed = $this->contexts((string) UiRefreshFinisher::redraw($token, null, $meanwhile)->patches[0]->value);

        self::assertSame([$key, $key], array_column($signed, 'st'));
        self::assertSame([$key => ['rows' => 'newer']], $store->items);
    }

    /** Else the page's token would name one state and its events another, which outlives it. */
    #[Test]
    public function a_new_secret_leaves_the_state_under_the_key_the_page_was_given(): void
    {
        $store = new MemoryStateStore();
        UiComponentStates::use($store);
        $token = $this->token($this->manifest(renew: true, props: ['rows' => str_repeat('r', 2000)]));
        $kept = $store->items;
        $previous = getenv('APP_SECRET_PREVIOUS');
        putenv('APP_SECRET=platform-ui-new-secret');
        putenv('APP_SECRET_PREVIOUS=platform-ui-test-secret');
        try {
            $signed = $this->contexts((string) UiRefreshFinisher::redraw($token, null)->patches[0]->value);
        } finally {
            putenv($previous === false ? 'APP_SECRET_PREVIOUS' : 'APP_SECRET_PREVIOUS=' . $previous);
        }

        self::assertSame([$token['st'], $token['st']], array_column($signed, 'st'));
        self::assertSame($kept, $store->items);
    }

    /** Content in a slot comes before the component's own manifest, and may look like one. */
    #[Test]
    public function only_what_was_signed_for_the_instance_is_signed_again(): void
    {
        $own = $this->manifest(renew: true, config: ['go.click' => ['a' => 'orders.save']], props: ['title' => 'Order']);
        $anothers = str_replace('data-ui-event-manifest="uci_2"', 'data-ui-event-manifest="uci_1"', $this->manifest(renew: true, config: ['go.click' => ['a' => 'orders.delete']], props: ['title' => 'Another'], instance: 'uci_2'));
        $lookalikes = ['<div data-ui-event-manifest="uci_1">text</div>', '<script data-ui-event-manifest="uci_1" data-ui-renew>{"ctx":"sc1.x.y"}</script>', $anothers];

        foreach ([...$lookalikes, implode('', $lookalikes)] as $slot) {
            $token = $this->token($slot . $own);
            self::assertSame([['go.click' => ['a' => 'orders.save']], ['title' => 'Order']], [$token['ev'], $token['pr']], $slot);
        }

        $drawn = '<div data-ui-component-instance-id="uci_1">' . $anothers . '</div>';
        self::assertSame($drawn, (new UiRefreshFinisher())->finish('refresh.button', RefreshButtonFixture::class, 'uci_1', ['title' => 'Order'], $drawn), 'nothing of its own to sign again: it asks for a reload, and is not drawn again');

        $form = $this->manifest(renew: true, instance: 'uci_2');
        $token = $this->token($form . $this->manifest(renew: false));
        self::assertSame([false, ['a prop' => 'of the page']], [isset($token['ev']), $token['pr']], 'a form in a component\'s own template speaks for itself only');
    }

    /** @param array<string, mixed>|null $slots */
    #[Test]
    #[TestWith([null, false])]
    #[TestWith([[], false])]
    #[TestWith([['body' => '', 'footer' => null, 'aside' => []], false])]
    #[TestWith([['body' => " \n "], false])]
    #[TestWith([['body' => '', 'footer' => '0'], true])]
    #[TestWith([['body' => '<p>Text</p>'], true])]
    #[TestWith([['body' => ['component' => 'x']], true])]
    public function a_component_with_something_in_its_slots_is_not_drawn_by_its_props(?array $slots, bool $has): void
    {
        self::assertSame($has, UiRefreshFinisher::hasSlotContent($slots));
        $markup = is_string($slots['body'] ?? null) ? ['body' => new Markup($slots['body'], 'UTF-8')] + $slots : $slots;
        self::assertSame($has, UiRefreshFinisher::hasSlotContent($markup), 'the same as Twig gives it');
    }

    #[Test]
    public function what_cannot_or_must_not_be_redrawn_gets_no_token(): void
    {
        $finisher = new UiRefreshFinisher();
        $plain = '<div class="ui-x">Static</div>';
        $wrapper = '<section data-ui-component-instance-id="uci_9">' . self::INTERACTIVE . '</section>';

        self::assertSame($plain, $finisher->finish('refresh.button', RefreshButtonFixture::class, 'uci_1', [], $plain));
        self::assertSame($wrapper, $finisher->finish('refresh.button', RefreshButtonFixture::class, 'uci_9', [], $wrapper), 'a child\'s manifest is not its own');
        self::assertSame(self::INTERACTIVE, $finisher->finish('other.unknown', '', 'uci_1', [], self::INTERACTIVE), 'not a platform-ui component');
        self::assertSame(self::INTERACTIVE, $finisher->finish('refresh.stateful', RefreshStatefulFixture::class, 'uci_1', [], self::INTERACTIVE), 'server-kept state stays on the server');
        self::assertSame(self::INTERACTIVE, $finisher->finish('refresh.button', RefreshButtonFixture::class, 'uci_1', ['rows' => str_repeat('r', 2000)], self::INTERACTIVE));
        self::assertSame(self::INTERACTIVE, $finisher->finish('refresh.button', RefreshButtonFixture::class, 'uci_1', ['when' => new \DateTimeImmutable()], self::INTERACTIVE), 'an object cannot be signed back');

        SignedContextBinding::clear();
        self::assertSame(self::INTERACTIVE, $finisher->finish('refresh.button', RefreshButtonFixture::class, 'uci_1', [], self::INTERACTIVE), 'drawn outside a session: bound to no one');
    }

    /**
     * The manifest as the page carries it, by the real builder.
     *
     * @param array<string, array<string, mixed>> $config
     * @param array<string, mixed> $props
     */
    private function manifest(bool $renew, array $config = [], array $props = [], ?int $ttl = null, string $instance = 'uci_1'): string
    {
        $metadata = UiComponentRegistry::get('refresh.button');
        self::assertNotNull($metadata);

        return (new UiEventManifestBuilder())->build($metadata, $instance, $ttl, $config, 'page_session_1', RefreshDataFixture::class, UiComponentRegistry::externalBindingsFor('refresh.button'), $props)->toScriptHtml($renew);
    }

    /**
     * What the token on the root of a component with this manifest says.
     *
     * @return array<string, mixed>
     */
    private function token(string $manifest): array
    {
        $html = (new UiRefreshFinisher())->finish('refresh.button', RefreshButtonFixture::class, 'uci_1', ['a prop' => 'of the page'], '<div data-ui-component-instance-id="uci_1">' . $manifest . '</div>');
        self::assertSame(1, preg_match('/^<div [^>]* data-ui-refresh="([^"]+)"/', $html, $m), $html);
        $claims = SignedContext::verify(html_entity_decode($m[1]));
        self::assertNotNull($claims);

        return $claims;
    }

    /** @return list<array<string, mixed>> the claims of every context in a manifest, with its life for its dates */
    private function contexts(string $manifest): array
    {
        self::assertSame(1, preg_match('#^<script [^>]*>(.*)</script>$#s', $manifest, $m), $manifest);
        $events = json_decode($m[1], true, 512, JSON_THROW_ON_ERROR)['events'];

        return array_map(static function (array $event): array {
            $claims = SignedContext::verify($event['ctx']) ?? self::fail('a context that does not verify');
            $claims['life'] = $claims['exp'] - $claims['iat'];

            return array_diff_key($claims, ['exp' => 1, 'iat' => 1, 'sb' => 1, 'tn' => 1, 'lc' => 1]);
        }, $events);
    }
}

#[AsComponent(name: 'refresh.button', template: '@platform-ui/components/runtime/field.html.twig')]
#[UiPart(name: 'go', uses: ButtonPrimitive::class)]
#[UiPart(name: 'stop', uses: ButtonPrimitive::class)]
final class RefreshButtonFixture
{
    #[UiOn(part: 'go', event: 'click')]
    public function onGo(UiInteractionEvent $event): void
    {
    }

    #[UiOn(part: 'stop', event: 'click')]
    public function onStop(UiInteractionEvent $event): void
    {
    }
}

final class RefreshDataFixture implements UiPartDataProviderInterface
{
    public function provide(UiPartContext $context): array
    {
        return [];
    }
}

#[AsComponent(name: 'refresh.stateful', template: '@platform-ui/components/runtime/field.html.twig')]
#[UiPart(name: 'go', uses: ButtonPrimitive::class)]
final class RefreshStatefulFixture
{
    #[\Semitexa\PlatformUi\Attribute\UiState]
    public int $count = 0;

    #[UiOn(part: 'go', event: 'click')]
    public function onGo(UiInteractionEvent $event): void
    {
    }
}
