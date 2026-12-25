<?php

declare(strict_types=1);

namespace Semitexa\PlatformUi\Application\Service\Event;

use Semitexa\PlatformUi\Application\Service\Component\UiComponentRegistry;
use Semitexa\PlatformUi\Application\Service\State\UiComponentStates;
use Semitexa\PlatformUi\Domain\Contract\UiPartDataProviderInterface;
use Semitexa\PlatformUi\Domain\Exception\UiComponentRegistryException;
use Semitexa\PlatformUi\Domain\Model\Component\UiComponentMetadata;
use Semitexa\PlatformUi\Domain\Model\Component\UiExternalHandlerMetadata;
use Semitexa\PlatformUi\Domain\Model\Event\UiEventManifest;
use Semitexa\PlatformUi\Domain\Model\Event\UiEventManifestEntry;
use Semitexa\Ssr\Application\Service\UiEvent\SignedContext;
use Semitexa\Ssr\Domain\Contract\DataProviderInterface;

/**
 * Builds a render-time signed UI event manifest from a component's
 * #[UiOn] metadata.
 *
 * Each declared (part, event) pair is signed with SSR's SignedContext
 * substrate (sc1.<base64url-claims>.<base64url-hmac>) so the future
 * runtime can hand the opaque blob back to the server and the server
 * can verify it without trusting client-supplied strings.
 *
 * Signed claim payload (server-only — never exposed verbatim to JS):
 *   {
 *     c:   string,   // component canonical name, e.g. "platform.field"
 *     i:   string,   // per-render instance id, e.g. "uci_<hex>"
 *     p:   string,   // part name, e.g. "input"
 *     e:   string,   // event name, e.g. "change"
 *     u:   ?string,  // updates path (string form) — omitted when null
 *     cfg: ?array,   // optional per-event server-trusted config (see below)
 *     iat: int,      // added by SignedContext
 *     exp: int,      // added by SignedContext
 *   }
 *
 * `cfg` is the per-event configuration map the component contributed
 * at render time — currently used to carry validation rule specs for
 * FieldComponent, but the shape is generic and any component can
 * embed its own safe, JSON-encodable configuration. Because the map
 * is signed, the dispatcher trusts it as server-authored — a tampered
 * config breaks the HMAC, and the client can never inject `cfg` via
 * `payload.cfg` (the payload field guard forbids it).
 *
 * The method name and class FQCN are intentionally NOT in the claim
 * payload — the future dispatcher resolves them on the server via
 * UiComponentRegistry::get($c)->event($p, $e).
 *
 * Stateless and pure. No DOM emission happens here — the caller
 * renders the manifest into the page.
 */
final class UiEventManifestBuilder
{
    /**
     * Safe shape for the optional `sub` (subscriber channel id) claim:
     * starts with an alphanumeric, followed by 0–127 `[A-Za-z0-9_-]`
     * characters. Same family as the legacy dispatchId pattern; the
     * canonical SSE session id ({@see \Semitexa\Ssr\Application\Service\Async\AsyncResourceSseServer::handle()}
     * — `session_id` query param) is opaque to the framework, so the
     * builder enforces the conservative identifier shape rather than
     * trusting any blob the page handler hands in.
     */
    private const SUBSCRIBER_CHANNEL_ID_PATTERN = '/\A[A-Za-z0-9][A-Za-z0-9_-]{0,127}\z/';

    /**
     * @param array<string, array<string, mixed>> $eventConfig Map of
     *        "<part>.<event>" → config payload. Each value is embedded
     *        verbatim as the `cfg` claim on its matching manifest
     *        entry. Empty / unset entries omit `cfg` from the signed
     *        ctx. Caller is responsible for the config being JSON-
     *        encodable and free of secrets / PHP class FQCNs.
     * @param string|null $subscriberChannelId Optional canonical SSE
     *        subscriber channel id (the `session_id` the page intends
     *        to open `/__semitexa_kiss` with). When set, every signed
     *        entry carries an additive `sub` claim that the dispatcher
     *        reads after verification to publish `ui.patch` messages
     *        on that channel. Old ctxs minted without this argument
     *        remain valid — the dispatcher falls back to inline
     *        response patches when `sub` is absent.
     * @param string|null $dataProviderClass Optional FQCN of a class
     *        implementing **either** {@see UiPartDataProviderInterface}
     *        (the platform-ui part-data contract) **or**
     *        {@see DataProviderInterface} (the semitexa-ssr smart-
     *        component contract). Both shapes are accepted because the
     *        canonical UI Interaction layer needs to integrate with
     *        smart-components already built on the SSR data-provider
     *        contract (e.g. LeadsGridComponent's LeadGridDataProvider)
     *        without forcing a contract migration. When set, every
     *        signed entry carries an additive `dp` claim — the
     *        downstream handler reads it to resolve and invoke the
     *        read-side data provider for filter / sort / pagination
     *        flows without trusting any client-supplied class name.
     *        Caller is responsible for passing the FQCN of a class
     *        the application actually authorises to expose as a UI
     *        data source.
     * @param list<UiExternalHandlerMetadata> $externalBindings Optional
     *        list of class-level #[HandlesUiEvent] bindings that target
     *        the component, typically obtained from
     *        {@see \Semitexa\PlatformUi\Application\Service\Component\UiComponentRegistry::externalBindingsFor()}.
     *        Each binding produces one additional manifest entry with a
     *        signed ctx carrying c/i/p/e (no `u` — external bindings do
     *        not own an updates path) plus the same cfg/sub/dp claims as
     *        method-level entries. The builder treats them as a parallel
     *        binding source: the registry already enforces no-collision
     *        across the two sources, so the rendered manifest never
     *        emits two entries for the same (part, event).
     * @param array<string, mixed> $props what the instance is rendered with
     */
    public function build(
        UiComponentMetadata $metadata,
        string $instanceId,
        ?int $ttlSeconds = null,
        array $eventConfig = [],
        ?string $subscriberChannelId = null,
        ?string $dataProviderClass = null,
        array $externalBindings = [],
        array $props = [],
    ): UiEventManifest {
        $bound = self::boundTo($instanceId, $subscriberChannelId, $dataProviderClass);

        // The props this instance was rendered with ride its signed context, so
        // a handler can ask for a re-render (`UiResponsePatch::rerender()`)
        // and the server reproduces the instance without trusting the browser.
        // Only a small, JSON-plain set: anything else leaves `pr` out, and the
        // names of what is lost ride instead, so a re-render can say so.
        // Kept on the server instead when the component has #[UiState] or the
        // props are too large to copy into every context: the contexts then
        // carry the state's key (`st`), and the dispatcher loads it.
        $stateKey = UiComponentStates::persist($metadata->class, $instanceId, $props);
        $ofProps = match (true) {
            $stateKey !== null => ['st' => $stateKey],
            ($signable = self::signableProps($props)) !== null => ['pr' => $signable],
            default => array_filter([UiLostProps::CLAIM => UiLostProps::namesOf($props)]),
        };

        return self::sign($metadata, $instanceId, $ttlSeconds, $eventConfig, $externalBindings, $bound + $ofProps);
    }

    /**
     * The KISS session and the data provider as claims of every context, once both are what they
     * must be.
     *
     * @return array{sub?: string, dp?: string}
     */
    private static function boundTo(string $instanceId, ?string $subscriberChannelId, ?string $dataProviderClass): array
    {
        if ($instanceId === '') {
            throw new UiComponentRegistryException(
                'UiEventManifestBuilder requires a non-empty instance id.',
            );
        }

        $bound = [];
        if ($subscriberChannelId !== null && $subscriberChannelId !== '') {
            if (preg_match(self::SUBSCRIBER_CHANNEL_ID_PATTERN, $subscriberChannelId) !== 1) {
                throw new UiComponentRegistryException(
                    'UiEventManifestBuilder subscriberChannelId must match [A-Za-z0-9][A-Za-z0-9_-]{0,127}.',
                );
            }
            $bound['sub'] = $subscriberChannelId;
        }

        if ($dataProviderClass !== null && $dataProviderClass !== '') {
            if (!class_exists($dataProviderClass) && !interface_exists($dataProviderClass)) {
                throw new UiComponentRegistryException(sprintf(
                    'UiEventManifestBuilder dataProviderClass "%s" is not a loadable class.',
                    $dataProviderClass,
                ));
            }
            $implementsUiPart = is_subclass_of($dataProviderClass, UiPartDataProviderInterface::class);
            $implementsSsr    = is_subclass_of($dataProviderClass, DataProviderInterface::class);
            if (!$implementsUiPart && !$implementsSsr) {
                throw new UiComponentRegistryException(sprintf(
                    'UiEventManifestBuilder dataProviderClass "%s" must implement %s or %s.',
                    $dataProviderClass,
                    UiPartDataProviderInterface::class,
                    DataProviderInterface::class,
                ));
            }
            $bound['dp'] = $dataProviderClass;
        }

        return $bound;
    }

    /**
     * Signs each bound event of the instance, and saves nothing.
     *
     * @param array<string, array<string, mixed>> $eventConfig as in {@see self::build()}
     * @param list<UiExternalHandlerMetadata> $externalBindings
     * @param array<string, mixed> $common the claims every context carries beside its part, event
     *        and config
     */
    private static function sign(
        UiComponentMetadata $metadata,
        string $instanceId,
        ?int $ttlSeconds,
        array $eventConfig,
        array $externalBindings,
        array $common,
    ): UiEventManifest {
        $entries = [];
        foreach ($metadata->events as $event) {
            $claims = [
                'c' => $metadata->name,
                'i' => $instanceId,
                'p' => $event->partName,
                'e' => $event->eventName,
            ];
            if ($event->updatesPath !== null) {
                $claims['u'] = (string) $event->updatesPath;
            }

            $configKey = $event->partName . '.' . $event->eventName;
            if (isset($eventConfig[$configKey]) && $eventConfig[$configKey] !== []) {
                $claims['cfg'] = $eventConfig[$configKey];
            }

            $blob = SignedContext::sign($claims + $common, $ttlSeconds);

            $entries[] = new UiEventManifestEntry(
                part: $event->partName,
                event: $event->eventName,
                signedContext: $blob,
                updatesPath: $event->updatesPath !== null ? (string) $event->updatesPath : null,
                debounceMs: $event->debounceMs,
                throttleMs: $event->throttleMs,
            );
        }

        foreach ($externalBindings as $external) {
            $claims = [
                'c' => $metadata->name,
                'i' => $instanceId,
                'p' => $external->partName,
                'e' => $external->eventName,
            ];

            $configKey = $external->partName . '.' . $external->eventName;
            if (isset($eventConfig[$configKey]) && $eventConfig[$configKey] !== []) {
                $claims['cfg'] = $eventConfig[$configKey];
            }

            $blob = SignedContext::sign($claims + $common, $ttlSeconds);

            $entries[] = new UiEventManifestEntry(
                part: $external->partName,
                event: $external->eventName,
                signedContext: $blob,
                updatesPath: null,
            );
        }

        return new UiEventManifest(
            componentName: $metadata->name,
            instanceId: $instanceId,
            entries: $entries,
        );
    }

    /**
     * The manifest of a rendered instance signed again, from the claims of a
     * verified context: the same instance, KISS session and data provider, and
     * of its props what that context carried, as it is. It only signs: what the
     * server keeps in their place is the renderer's to save and an event's to
     * change, and one handled since may have. For a form armed for its next
     * submit, and for a component whose contexts expired.
     *
     * @param array<string, mixed> $claims
     * @param array<string, array<string, mixed>> $eventConfig as in {@see self::build()}
     */
    public function rebuild(UiComponentMetadata $metadata, string $instanceId, array $claims, array $eventConfig, ?int $ttlSeconds = null): UiEventManifest
    {
        $bound = self::boundTo(
            $instanceId,
            is_string($claims['sub'] ?? null) ? $claims['sub'] : null,
            is_string($claims['dp'] ?? null) ? $claims['dp'] : null,
        );
        // A state already read stands in the claims as props, beside its key.
        $ofProps = array_intersect_key($claims, isset($claims['st']) ? ['st' => 1] : ['pr' => 1, UiLostProps::CLAIM => 1]);

        return self::sign($metadata, $instanceId, $ttlSeconds, $eventConfig, UiComponentRegistry::externalBindingsFor($metadata->name), $bound + $ofProps);
    }

    /** Upper bound for the signed props, JSON-encoded. */
    public const MAX_SIGNED_PROPS_BYTES = 4096;

    /**
     * Props that can ride a signed context: a non-empty map of plain JSON
     * values, small enough. A component's refresh token reuses the rule.
     *
     * @param array<array-key, mixed> $props
     * @return array<string, mixed>|null null when the props cannot ride a signed context
     */
    public static function signableProps(array $props, int $maxBytes = self::MAX_SIGNED_PROPS_BYTES): ?array
    {
        if ($props === [] || array_is_list($props) || !self::isJsonPlain($props)) {
            return null;
        }
        $json = json_encode($props, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        if ($json === false || strlen($json) > $maxBytes) {
            return null;
        }

        /** @var array<string, mixed> $props */
        return $props;
    }

    private static function isJsonPlain(mixed $value): bool
    {
        if (is_array($value)) {
            foreach ($value as $item) {
                if (!self::isJsonPlain($item)) {
                    return false;
                }
            }
            return true;
        }

        return $value === null || is_scalar($value);
    }
}
