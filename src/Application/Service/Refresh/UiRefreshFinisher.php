<?php

declare(strict_types=1);

namespace Semitexa\PlatformUi\Application\Service\Refresh;

use Semitexa\PlatformUi\Application\Service\Access\UiPermissions;
use Semitexa\PlatformUi\Application\Service\Component\UiComponentRegistry;
use Semitexa\PlatformUi\Application\Service\Event\UiEventManifestBuilder;
use Semitexa\PlatformUi\Application\Service\Event\UiLostProps;
use Semitexa\PlatformUi\Application\Service\Event\UiRefreshAuthorizerInterface;
use Semitexa\PlatformUi\Application\Service\State\UiComponentStates;
use Semitexa\PlatformUi\Application\Service\Island\UiIslandInterface;
use Semitexa\PlatformUi\Application\Service\Submit\UiFormSubmitLifecycle;
use Semitexa\PlatformUi\Domain\Exception\UiInteractionForbiddenException;
use Semitexa\PlatformUi\Domain\Exception\UiInteractionNotFoundException;
use Semitexa\PlatformUi\Domain\Exception\UiInteractionUnprocessableException;
use Semitexa\PlatformUi\Domain\Model\Event\UiInteractionResult;
use Semitexa\PlatformUi\Domain\Model\Event\UiResponsePatch;
use Semitexa\Ssr\Application\Service\Component\ComponentRenderFinisherInterface;
use Semitexa\Ssr\Application\Service\Component\ComponentRootAnnotator;
use Semitexa\Ssr\Application\Service\UiEvent\SignedContext;
use Semitexa\Ssr\Application\Service\UiEvent\SignedContextBinding;
use Semitexa\Ssr\Application\Service\UiEvent\UiSseSessionState;

/**
 * Gives an interactive component a way back after its event contexts expire.
 *
 * A component's events are signed for {@see SignedContext::DEFAULT_TTL_SECONDS};
 * a page read for longer than that had its clicks refused and the visitor saw
 * nothing. Its root now carries `data-ui-refresh`: a token naming the
 * component, the instance, the props it was drawn with, the page's KISS
 * session and who it was drawn for. The runtime sends it through HUG like any
 * event; {@see \Semitexa\PlatformUi\Application\Service\Event\UiInteractionDispatcher}
 * answers with the component drawn again — fresh event contexts included — as
 * a morph, and the runtime retries the click once.
 *
 * Its props alone do not draw every component: a form has its fields in a
 * slot, the browser fills a grid with rows. Drawn again they came back empty,
 * and the form's retried submit, with no field left to check or to send, was
 * accepted. The event manifest of such a component says `data-ui-renew`, and
 * its token carries what its events were signed with instead (`ev`): the
 * answer is the manifest signed again, and nothing else on the page changes.
 * What the visitor may do is asked when an event runs, as for any other.
 *
 * The page and the server that answers may be of two releases. The two tokens
 * go by names of their own ({@see self::DRAW}, {@see self::SIGN}), so a server
 * that knows only the first refuses the second; and a component that says
 * `data-ui-renew` is not drawn for a page that still asks for it. Refused, the
 * page keeps what stands in it and says that it is out of date.
 *
 * Either token gives back only what this visitor was already given: the same
 * component with the same props, for the same session (SignedContext binds it)
 * and the same signed-in subject. It is no event's context (it carries no part
 * or event of its own), so it can never stand in for one. Islands keep their
 * own live token.
 */
final class UiRefreshFinisher implements ComponentRenderFinisherInterface
{
    /** A page left open all day can still be clicked. */
    public const TOKEN_TTL_SECONDS = 86400;

    /** The claim that names the component of a token: it is drawn again. */
    public const DRAW = 'rf';

    /** The same, and its events are signed again. */
    public const SIGN = 'rn';

    public function finish(string $componentName, string $componentClass, string $instanceId, array $props, string $html): string
    {
        // Its own manifest, not one of a child's: a wrapper is not redrawn.
        if (!str_contains($html, 'data-ui-event-manifest="' . htmlspecialchars($instanceId, ENT_QUOTES) . '"')
            || UiComponentRegistry::get($componentName) === null
            || ($componentClass !== '' && is_subclass_of($componentClass, UiIslandInterface::class))
        ) {
            return $html;
        }
        // Drawn outside a visitor's session: its token would be bound to no one.
        if (!self::boundToASession()) {
            return $html;
        }
        $renewed = self::signedWith($componentName, $instanceId, $html);
        $what = $renewed ?? self::drawnWith($componentClass, $props);
        if ($what === null || $what === []) {
            return $html;
        }

        $kind = $renewed === null ? self::DRAW : self::SIGN;
        $claims = [$kind => $componentName, 'i' => $instanceId, 'who' => UiPermissions::subjectId()] + $what;
        $pageSession = UiSseSessionState::current();
        if ($pageSession !== null) {
            $claims['sub'] = $pageSession;
        }
        $token = SignedContext::sign($claims, self::TOKEN_TTL_SECONDS);

        return ComponentRootAnnotator::annotateWith($html, ['data-ui-refresh' => $token]);
    }

    /**
     * Whether something stands in the slots of a component, which its props do not draw.
     *
     * @param mixed $slots the `_slots` of its render context
     */
    public static function hasSlotContent(mixed $slots): bool
    {
        foreach (is_array($slots) ? $slots : [] as $content) {
            if (is_string($content) || $content instanceof \Stringable) {
                $content = trim((string) $content);
            }
            if (!in_array($content, ['', null, []], true)) {
                return true;
            }
        }

        return false;
    }

    /**
     * Answer a refresh token sent through HUG: the component drawn again with
     * the props it was drawn with, as a morph of the same instance, or its
     * manifest signed again. Refused once the visitor is no longer who it was
     * drawn for — a page signed out (or in) since must be reloaded instead.
     *
     * @param array<string, mixed> $claims verified refresh claims
     * @param (\Closure(string, array<string, mixed>): string)|null $render draws in the page's KISS session
     */
    public static function redraw(array $claims, ?\Closure $render, ?UiRefreshAuthorizerInterface $authorizer = null): UiInteractionResult
    {
        $componentName = $claims[self::SIGN] ?? $claims[self::DRAW] ?? null;
        $instanceId = is_string($claims['i'] ?? null) ? $claims['i'] : '';
        if ($instanceId === '' || ($claims['who'] ?? null) !== UiPermissions::subjectId()) {
            throw new UiInteractionForbiddenException(
                'refresh_subject_changed',
                'The component was drawn for another visitor; reload the page.',
            );
        }
        $events = isset($claims[self::SIGN]) ? (array) ($claims['ev'] ?? []) : null;
        $metadata = is_string($componentName) ? UiComponentRegistry::get($componentName) : null;
        if ($metadata === null || ($render === null && $events === null)) {
            throw new UiInteractionNotFoundException(
                'unknown_component',
                'Signed component identity does not match any registered Platform UI component.',
            );
        }
        $claims = UiComponentStates::intoClaims($claims, $instanceId);
        /** @var array<string, mixed> $props signed by the finisher as a map */
        $props = is_array($claims['pr'] ?? null) ? $claims['pr'] : [];
        if ($authorizer !== null && !$authorizer->authorizeRefresh($metadata, $instanceId, $props)) {
            throw new UiInteractionForbiddenException(
                'refresh_forbidden',
                'Authorization policy denied drawing this component again; reload the page.',
            );
        }
        if ($events !== null) {
            /** @var array<string, array<string, mixed>> $events */
            $manifest = (new UiEventManifestBuilder())->rebuild(
                $metadata,
                $instanceId,
                $claims,
                array_map(UiFormSubmitLifecycle::withFreshToken(...), $events),
                is_int($claims['ttl'] ?? null) ? $claims['ttl'] : null,
            );

            return UiInteractionResult::patch([
                UiResponsePatch::replace($instanceId, $manifest->toScriptHtml(), null, 'event-manifest'),
            ]);
        }

        $drawn = $render($componentName, ['instanceId' => $instanceId] + $props);
        if (self::signedWith($metadata->name, $instanceId, $drawn) !== null) {
            // The page is of a release that did not know: what stands in it would be gone.
            throw new UiInteractionUnprocessableException('state_expired', 'This view has expired. Reload the page.');
        }

        return UiInteractionResult::patch([UiResponsePatch::morph($instanceId, $drawn)]);
    }

    /**
     * What the component is drawn again with, or null when it cannot or must not be: it works until its
     * contexts expire, then the runtime asks for a reload.
     *
     * @param array<array-key, mixed> $props
     * @return array{pr: array<string, mixed>}|null
     */
    private static function drawnWith(string $componentClass, array $props): ?array
    {
        // State the server keeps (#[UiState], or props too large to ride a
        // context) never goes into the page. Nor do objects or a list.
        if ($componentClass !== '' && UiComponentStates::propertiesOf($componentClass) !== []) {
            return null;
        }
        unset($props['instanceId']);
        $signable = $props === [] ? [] : UiEventManifestBuilder::signableProps($props, UiComponentStates::INLINE_LIMIT_BYTES);

        return $signable === null ? null : ['pr' => $signable];
    }

    /**
     * What this instance's events were signed with, read back from the contexts of a manifest that
     * says `data-ui-renew`: the config of each, how long they live and what they all carry. Null
     * when none says so, empty when nothing in it was signed for this instance: what stands in a
     * slot can look like a manifest, but not carry the instance's own contexts.
     *
     * @return array<string, mixed>|null
     */
    private static function signedWith(string $componentName, string $instanceId, string $html): ?array
    {
        $manifest = 'data-ui-event-manifest="' . preg_quote(htmlspecialchars($instanceId, ENT_QUOTES), '~') . '" data-ui-renew';
        if (preg_match_all('~' . $manifest . '[^>]*>(.*?)</script>~s', $html, $manifests) < 1) {
            return null;
        }
        preg_match_all('/"ctx":"([^"]+)"/', implode('', $manifests[1]), $contexts);
        $config = $common = [];
        foreach ($contexts[1] as $context) {
            $claims = SignedContext::verify($context) ?? [];
            if (($claims['c'] ?? null) !== $componentName || ($claims['i'] ?? null) !== $instanceId) {
                continue;
            }
            if (is_array($claims['cfg'] ?? null) && is_string($claims['p'] ?? null) && is_string($claims['e'] ?? null)) {
                $config[$claims['p'] . '.' . $claims['e']] = $claims['cfg'];
            }
            $common = array_intersect_key($claims, ['sub' => 1, 'dp' => 1, 'pr' => 1, 'st' => 1, UiLostProps::CLAIM => 1]);
            if (is_int($claims['exp'] ?? null) && is_int($claims['iat'] ?? null)) {
                $common['ttl'] = $claims['exp'] - $claims['iat'];
            }
        }

        return $common === [] ? [] : ['ev' => $config] + $common;
    }

    private static function boundToASession(): bool
    {
        $binding = SignedContextBinding::current();

        return $binding !== null && $binding['s'] !== '';
    }
}
