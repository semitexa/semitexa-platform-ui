<?php

declare(strict_types=1);

namespace Semitexa\PlatformUi\Tests\Integration;

use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\Attributes\Test;
use PHPUnit\Framework\TestCase;
use Psr\Container\ContainerInterface;
use Semitexa\Core\Auth\AuthenticatableInterface;
use Semitexa\Core\Discovery\ClassDiscovery;
use Semitexa\Core\Log\LoggerInterface;
use Semitexa\Core\Log\StaticLoggerBridge;
use Semitexa\Core\Tool\AppAccessInterface;
use Semitexa\Core\Tool\AppAccessSubject;
use Semitexa\Core\Tool\AppAccessSubjectSourceInterface;
use Semitexa\Core\Tool\AppCatalog;
use Semitexa\Core\Tool\AppSiteState;
use Semitexa\Core\Tool\AsApp;
use Semitexa\Core\Tool\PartOfApp;
use Semitexa\Platform\User\Application\Service\CurrentAppAccess;
use Semitexa\Platform\User\Application\Service\RequestSite;
use Semitexa\PlatformUi\Application\Component\Builtin\FormComponent;
use Semitexa\PlatformUi\Application\Component\Builtin\GridComponent;
use Semitexa\PlatformUi\Application\Service\Access\FixedVisitor;
use Semitexa\PlatformUi\Application\Service\Access\UiAppAccess;
use Semitexa\PlatformUi\Application\Service\Access\UiPermissions;
use Semitexa\PlatformUi\Application\Service\Component\UiComponentMetadataFactory;
use Semitexa\PlatformUi\Application\Service\Component\UiComponentRegistry;
use Semitexa\PlatformUi\Application\Service\Event\InMemoryUiReplayStore;
use Semitexa\PlatformUi\Application\Service\Event\UiInteractionDispatcher;
use Semitexa\PlatformUi\Application\Service\Event\UiPatchValidator;
use Semitexa\PlatformUi\Application\Service\Event\UiPayloadFieldGuard;
use Semitexa\PlatformUi\Application\Service\Grid\UiGridActionInterface;
use Semitexa\PlatformUi\Application\Service\Grid\UiGridActions;
use Semitexa\PlatformUi\Application\Service\Primitive\Builtin\InputPrimitive;
use Semitexa\PlatformUi\Application\Service\Submit\SignedContextOnlyUiFormSubmitSecurityPolicy;
use Semitexa\PlatformUi\Application\Service\Submit\UiFormSubmitActionAuthorizer;
use Semitexa\PlatformUi\Application\Service\Submit\UiFormSubmitActionInterface;
use Semitexa\PlatformUi\Application\Service\Submit\UiFormSubmitActionRegistry;
use Semitexa\PlatformUi\Application\Service\Submit\UiFormSubmitSecurityPolicy;
use Semitexa\PlatformUi\Attribute\HandlesUiEvent;
use Semitexa\PlatformUi\Attribute\UiOn;
use Semitexa\PlatformUi\Attribute\UiPart;
use Semitexa\PlatformUi\Domain\Contract\UiEventHandlerInterface;
use Semitexa\PlatformUi\Domain\Exception\UiInteractionForbiddenException;
use Semitexa\PlatformUi\Domain\Model\Event\UiEventContext;
use Semitexa\PlatformUi\Domain\Model\Event\UiEventResponse;
use Semitexa\PlatformUi\Domain\Model\Event\UiFormSubmitActionContext;
use Semitexa\PlatformUi\Domain\Model\Event\UiFormSubmitActionResult;
use Semitexa\PlatformUi\Domain\Model\Event\UiInteractionEvent;
use Semitexa\PlatformUi\Domain\Model\Event\UiInteractionResult;
use Semitexa\PlatformUi\Domain\Model\Grid\UiGridAction;
use Semitexa\PlatformUi\Domain\Model\Grid\UiGridActionContext;
use Semitexa\PlatformUi\Domain\Model\Grid\UiGridActionResult;
use Semitexa\PlatformUi\Tests\Support\KeptStatics;
use Semitexa\Ssr\Application\Service\UiEvent\SignedContext;
use Semitexa\Ssr\Attribute\AsComponent;

/**
 * The gate asks what the site says of an app at the door of each route. A form, a grid's action and
 * a component's event come by platform-ui's route, which is part of no app, so a window opened
 * before the site turned the app off went on writing.
 */
final class AnActionOfAClosedAppTest extends TestCase implements AppAccessInterface
{
    /** What the actions below did. */
    public static int $written = 0;

    private ?AppSiteState $state = null;

    private CurrentAppAccess $apps;

    private KeptStatics $kept;

    private string|false $secretBefore = false;

    protected function setUp(): void
    {
        $this->secretBefore = getenv('APP_SECRET');
        putenv('APP_SECRET=platform-ui-closed-app-test');
        $this->kept = KeptStatics::of(
            StaticLoggerBridge::class,
            CurrentAppAccess::class,
            UiAppAccess::class,
            UiPermissions::class,
            UiComponentRegistry::class,
            UiGridActions::class,
            UiFormSubmitActionRegistry::class,
            UiFormSubmitActionAuthorizer::class,
            UiFormSubmitSecurityPolicy::class,
        );
        self::$written = 0;
        CurrentAppAccess::useCatalog(new AppCatalog(classes: [ClosedAppFixture::class]));
        UiFormSubmitSecurityPolicy::setActive(new SignedContextOnlyUiFormSubmitSecurityPolicy());
        $apps = new CurrentAppAccess();
        (new \ReflectionProperty($apps, 'access'))->setValue($apps, $this);
        (new \ReflectionProperty($apps, 'site'))->setValue($apps, new RequestSite());
        UiAppAccess::use($this->apps = $apps);
    }

    protected function tearDown(): void
    {
        $this->kept->putBack();
        putenv($this->secretBefore === false ? 'APP_SECRET' : 'APP_SECRET=' . $this->secretBefore);
    }

    /** @return iterable<string, array{?AppSiteState, bool}> what the site says, and whether a visitor's action runs */
    public static function states(): iterable
    {
        yield 'nothing' => [null, true];
        yield 'on' => [AppSiteState::On, true];
        yield 'off' => [AppSiteState::Off, false];
        yield 'for some, and not for this one' => [AppSiteState::Restricted, false];
    }

    #[Test]
    #[DataProvider('states')]
    public function a_form_writes_only_while_the_site_has_its_app(?AppSiteState $state, bool $runs): void
    {
        $this->state = $state;
        $answer = $this->submit(new AppFormFixture());

        self::assertSame($runs ? 1 : 0, self::$written);
        self::assertSame($runs ? 'Written.' : 'This application is not open to you here.', $answer->patches[0]->value, 'the form says it where it says everything');
        self::assertSame($runs ? 'valid' : 'invalid', $answer->patches[1]->value);
        $action = $answer->debug['action'] ?? null;
        self::assertIsArray($action);
        self::assertSame(
            $runs ? ['name' => 'closed-app.form', 'accepted' => true] : ['name' => 'closed-app.form', 'invoked' => false, 'detail' => 'app_closed'],
            array_filter(['name' => $action['name'] ?? null, 'accepted' => $action['accepted'] ?? null, 'invoked' => $action['invoked'] ?? null, 'detail' => $action['detail'] ?? null], static fn (mixed $said): bool => $said !== null),
        );
    }

    #[Test]
    #[DataProvider('states')]
    public function so_does_a_grid(?AppSiteState $state, bool $runs): void
    {
        $this->state = $state;
        UiGridActions::add(new AppGridFixture());
        $props = ['actionHandler' => 'closed-app.grid', 'serverActions' => [(new UiGridAction('archive', 'Archive', ['row']))->toProps()]];

        $answer = (new GridComponent())->onAction(new UiInteractionEvent(
            'platform.grid', 'uci_grid_000000001', 'action', 'invoke', null,
            ['value' => ['op' => 'archive', 'scope' => 'row', 'ids' => ['a']]], time(), time() + 60, ['pr' => $props],
        ));

        self::assertSame($runs ? 1 : 0, self::$written);
        self::assertSame($runs ? 'Archived.' : 'This application is not open to you here.', $answer->patches[0]->value);
    }

    /** The answer is about who is signed in: an owner opens what the site turned off, a guest does not. */
    #[Test]
    public function the_visitor_is_the_one_the_site_is_asked_about(): void
    {
        $this->state = AppSiteState::Off;
        $visitor = new FixedVisitor();
        $visitor->setUser(new class implements AuthenticatableInterface, AppAccessSubjectSourceInterface {
            public function getId(): string
            {
                return 'boss';
            }

            public function getAuthIdentifierName(): string
            {
                return 'id';
            }

            public function getAuthIdentifier(): string
            {
                return 'boss';
            }

            public function appAccessSubject(?string $siteId): AppAccessSubject
            {
                return AppAccessSubject::owner('boss');
            }
        });
        UiPermissions::use($visitor, null);
        // As the worker's start sets it up: the question comes from the container each time.
        $container = $this->createStub(ContainerInterface::class);
        $container->method('get')->willReturnMap([[CurrentAppAccess::class, $this->apps]]);
        UiAppAccess::resolveFrom($container);

        $this->submit(new AppFormFixture());
        self::assertSame(1, self::$written);

        $visitor->setUser(null);
        $this->submit(new AppFormFixture());
        self::assertSame(1, self::$written);
    }

    /** @return iterable<string, array{class-string, bool, ?AppSiteState, bool}> */
    public static function components(): iterable
    {
        foreach (self::states() as $says => [$state, $runs]) {
            yield "a component of the app, the site says: {$says}" => [AppComponentFixture::class, false, $state, $runs];
            yield "a handler of the app, the site says: {$says}" => [PlainComponentFixture::class, true, $state, $runs];
        }
        yield 'a component of no app' => [PlainComponentFixture::class, false, AppSiteState::Off, true];
    }

    /** @param class-string $component */
    #[Test]
    #[DataProvider('components')]
    public function so_does_a_component_with_an_event_of_its_own(string $component, bool $external, ?AppSiteState $state, bool $runs): void
    {
        $this->state = $state;
        foreach ([AppComponentFixture::class, PlainComponentFixture::class] as $class) {
            UiComponentRegistry::register((new UiComponentMetadataFactory())->fromClass($class));
        }
        UiComponentRegistry::registerExternalFromClass(AppHandlerFixture::class);
        $dispatcher = new UiInteractionDispatcher(new UiPayloadFieldGuard(), new UiPatchValidator(), new InMemoryUiReplayStore(), productionLike: false, handlerResolver: static fn (string $class): object => new $class());
        $name = $component === AppComponentFixture::class ? 'platform.test-closed-app' : 'platform.test-no-app';
        $signed = SignedContext::sign(['c' => $name, 'i' => 'uci_closed_app_0001', 'p' => 'field', 'e' => $external ? 'clear' : 'save']);

        try {
            $dispatcher->dispatch($signed, 'ui_evt_closed_app_0001', []);
            $refusal = null;
        } catch (UiInteractionForbiddenException $e) {
            $refusal = [$e->reason, $e->getMessage()];
        }

        self::assertSame($runs ? null : ['app_closed', 'This application is not open to you here.'], $refusal);
        self::assertSame($runs ? 1 : 0, self::$written);
    }

    /** An action of many apps, or of none, asks for itself; the site is not asked at all. */
    #[Test]
    public function an_action_that_names_no_app_is_as_it_was(): void
    {
        $this->state = AppSiteState::Off;
        UiAppAccess::use(null);

        $this->submit(new NoAppFormFixture());
        $this->submit(new SaysNoAppFormFixture());

        self::assertSame(2, self::$written);
    }

    /** A subclass is of its parent's app unless it says otherwise, though PHP does not hand down an attribute. */
    #[Test]
    public function a_subclass_is_of_the_app_its_parent_names(): void
    {
        $this->state = AppSiteState::Off;

        self::assertTrue(UiAppAccess::refuses(SubclassFormFixture::class));
        self::assertFalse(UiAppAccess::refuses(FreedSubclassFormFixture::class));
        self::assertTrue(UiAppAccess::refuses(ClosedAppFixture::class), 'the app itself');
    }

    /** An app nobody can answer for is closed: the mistake is in the code, and the log names the class. */
    #[Test]
    public function an_action_whose_app_cannot_be_asked_about_is_refused(): void
    {
        self::assertTrue(UiAppAccess::refuses(LostAppFormFixture::class), 'its #[PartOfApp] names a class that is no app');

        UiAppAccess::use(null);
        self::assertTrue(UiAppAccess::refuses(AppFormFixture::class), 'nobody to ask');

        $container = $this->createStub(ContainerInterface::class);
        $container->method('get')->willThrowException(new \RuntimeException('no database'));
        UiAppAccess::resolveFrom($container);
        self::assertTrue(UiAppAccess::refuses(AppFormFixture::class), 'and nobody who answers');
        self::assertFalse(UiAppAccess::refuses(NoAppFormFixture::class));
    }

    /** The log names the class; one that cannot be written to does not turn the refusal into an error. */
    #[Test]
    public function the_refusal_is_logged_and_does_not_hang_on_the_log(): void
    {
        $logger = $this->createMock(LoggerInterface::class);
        $logger->expects(self::once())->method('error')
            ->with(self::anything(), self::callback(static fn (array $context): bool => $context['class'] === LostAppFormFixture::class && is_string($context['error']) && str_contains($context['error'], 'which is no app')))
            ->willThrowException(new \RuntimeException('the disk is full'));
        StaticLoggerBridge::set($logger);

        self::assertTrue(UiAppAccess::refuses(LostAppFormFixture::class));
    }

    /** A catalog that cannot be read closes what names an app, and nothing else. */
    #[Test]
    public function an_action_that_says_it_is_of_no_app_does_not_wait_for_the_catalog(): void
    {
        CurrentAppAccess::useCatalog(new AppCatalog(new class extends ClassDiscovery {
            public function findClassesWithAttribute(string $attributeClass): array
            {
                throw new \RuntimeException('no class map');
            }
        }));

        self::assertTrue(UiAppAccess::refuses(AppFormFixture::class));
        self::assertFalse(UiAppAccess::refuses(SaysNoAppFormFixture::class));
        self::assertFalse(UiAppAccess::refuses(FreedSubclassFormFixture::class));
        self::assertTrue(UiAppAccess::refuses(UnreadableFormFixture::class), 'its #[PartOfApp] says nothing at all');
    }

    public function siteState(string $app, string $tenantId): ?AppSiteState
    {
        return $app === 'Closed' ? $this->state : null;
    }

    public function granted(string $app, string $tenantId, string $accountId): bool
    {
        return false;
    }

    private function submit(UiFormSubmitActionInterface $action): UiInteractionResult
    {
        UiFormSubmitActionRegistry::setDiscovered([$action->name() => static fn (): UiFormSubmitActionInterface => $action]);

        return (new FormComponent())->onSubmit(new UiInteractionEvent(
            'platform.form', 'uci_form_closed_0001', 'form', 'submit', null, [], time(), time() + 60, config: ['a' => $action->name()],
        ));
    }
}

#[AsApp(name: 'Closed', title: 'Closed', entry: '/os/app/closed')]
final class ClosedAppFixture
{
}

#[PartOfApp(ClosedAppFixture::class)]
class AppFormFixture implements UiFormSubmitActionInterface
{
    public function name(): string
    {
        return 'closed-app.form';
    }

    public function handle(UiFormSubmitActionContext $context): UiFormSubmitActionResult
    {
        AnActionOfAClosedAppTest::$written++;

        return UiFormSubmitActionResult::accepted('Written.');
    }
}

final class SubclassFormFixture extends AppFormFixture
{
}

#[PartOfApp(null)]
final class FreedSubclassFormFixture extends AppFormFixture
{
}

final class NoAppFormFixture implements UiFormSubmitActionInterface
{
    public function name(): string
    {
        return 'no-app.form';
    }

    public function handle(UiFormSubmitActionContext $context): UiFormSubmitActionResult
    {
        AnActionOfAClosedAppTest::$written++;

        return UiFormSubmitActionResult::accepted('Written.');
    }
}

#[PartOfApp(null)]
final class SaysNoAppFormFixture implements UiFormSubmitActionInterface
{
    public function name(): string
    {
        return 'says-no-app.form';
    }

    public function handle(UiFormSubmitActionContext $context): UiFormSubmitActionResult
    {
        AnActionOfAClosedAppTest::$written++;

        return UiFormSubmitActionResult::accepted('Written.');
    }
}

#[PartOfApp] // @phpstan-ignore arguments.count
final class UnreadableFormFixture
{
}

#[PartOfApp(NoAppFormFixture::class)]
final class LostAppFormFixture
{
}

#[PartOfApp(ClosedAppFixture::class)]
final class AppGridFixture implements UiGridActionInterface
{
    public function name(): string
    {
        return 'closed-app.grid';
    }

    public function handle(UiGridActionContext $context): UiGridActionResult
    {
        AnActionOfAClosedAppTest::$written++;

        return UiGridActionResult::done('Archived.', 1);
    }
}

#[AsComponent(name: 'platform.test-closed-app', template: '@platform-ui/components/runtime/field.html.twig')]
#[UiPart(name: 'field', uses: InputPrimitive::class)]
#[PartOfApp(ClosedAppFixture::class)]
final class AppComponentFixture
{
    #[UiOn(part: 'field', event: 'save')]
    public function onSave(UiInteractionEvent $event): UiInteractionResult
    {
        AnActionOfAClosedAppTest::$written++;

        return UiInteractionResult::ack();
    }
}

#[AsComponent(name: 'platform.test-no-app', template: '@platform-ui/components/runtime/field.html.twig')]
#[UiPart(name: 'field', uses: InputPrimitive::class)]
final class PlainComponentFixture
{
    #[UiOn(part: 'field', event: 'save')]
    public function onSave(UiInteractionEvent $event): UiInteractionResult
    {
        AnActionOfAClosedAppTest::$written++;

        return UiInteractionResult::ack();
    }
}

#[HandlesUiEvent(component: PlainComponentFixture::class, part: 'field', event: 'clear')]
#[PartOfApp(ClosedAppFixture::class)]
final class AppHandlerFixture implements UiEventHandlerInterface
{
    public function handle(object $payload, UiEventContext $context): UiEventResponse
    {
        AnActionOfAClosedAppTest::$written++;

        return UiEventResponse::patch(state: ['cleared' => true]);
    }
}
