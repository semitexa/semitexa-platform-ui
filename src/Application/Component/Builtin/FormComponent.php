<?php

declare(strict_types=1);

namespace Semitexa\PlatformUi\Application\Component\Builtin;

use Semitexa\PlatformUi\Application\Service\Access\UiAppAccess;
use Semitexa\PlatformUi\Application\Service\Validation\UiFieldValue;

use Semitexa\PlatformUi\Application\Service\I18n\UiWords;
use Semitexa\PlatformUi\Application\Service\Primitive\Builtin\FormRootPrimitive;
use Semitexa\PlatformUi\Application\Service\Submit\UiFormSubmitActionAuthorizer;
use Semitexa\PlatformUi\Application\Service\Submit\UiFormSubmitActionInterface;
use Semitexa\PlatformUi\Application\Service\Submit\UiFormSubmitActionRegistry;
use Semitexa\PlatformUi\Application\Service\Submit\UiFormSubmitLifecycle;
use Semitexa\PlatformUi\Application\Service\Submit\UiFormSubmitSecurityPolicy;
use Semitexa\PlatformUi\Application\Service\Validation\UiFieldRuleParser;
use Semitexa\PlatformUi\Application\Service\Validation\UiFieldRuleRegistry;
use Semitexa\PlatformUi\Application\Service\Validation\UiFieldRuleRegistryInterface;
use Semitexa\PlatformUi\Application\Service\Validation\UiFieldValidationContext;
use Semitexa\PlatformUi\Application\Service\Validation\UiFieldValidator;
use Semitexa\PlatformUi\Domain\Model\Event\UiFieldValidationResult;
use Semitexa\PlatformUi\Application\Service\Validation\UiFormSubmitConfigParser;
use Semitexa\PlatformUi\Application\Service\Validation\UsesUiFieldRuleRegistry;
use Semitexa\PlatformUi\Attribute\AsUiContract;
use Semitexa\PlatformUi\Attribute\UiOn;
use Semitexa\PlatformUi\Attribute\UiPart;
use Semitexa\PlatformUi\Attribute\UiSlot;
use Semitexa\PlatformUi\Domain\Model\Contract\UiExample;
use Semitexa\PlatformUi\Domain\Model\Contract\UiProp;
use Semitexa\PlatformUi\Domain\Model\Contract\UiPropType;
use Semitexa\PlatformUi\Domain\Exception\UiFieldValidationRuleException;
use Semitexa\PlatformUi\Domain\Exception\UiFormSubmitActionAuthorizationException;
use Semitexa\PlatformUi\Domain\Exception\UiFormSubmitActionException;
use Semitexa\PlatformUi\Domain\Exception\UiFormSubmitSecurityPolicyException;
use Semitexa\PlatformUi\Domain\Exception\UiInteractionUnprocessableException;
use Semitexa\PlatformUi\Domain\Model\Event\UiFormSubmitActionAuthorizationContext;
use Semitexa\PlatformUi\Domain\Model\Event\UiFormSubmitActionContext;
use Semitexa\PlatformUi\Domain\Model\Event\UiFormSubmitConfig;
use Semitexa\PlatformUi\Domain\Model\Event\UiFormSubmitSecurityContext;
use Semitexa\PlatformUi\Domain\Model\Event\UiFormSubmitResult;
use Semitexa\PlatformUi\Domain\Model\Event\UiInteractionEvent;
use Semitexa\PlatformUi\Domain\Model\Event\UiInteractionResult;
use Semitexa\PlatformUi\Domain\Model\Event\UiResponsePatch;
use Semitexa\Ssr\Attribute\AsComponent;

/**
 * Minimal composition container for grouping Platform UI fields and
 * surfacing a *client-local* aggregate of their server-validated state.
 *
 * Submit pipeline (this slice):
 *
 *   - Declares a `form` UiPart bound to FormRootPrimitive — metadata
 *     only, the template renders the actual `<form>` tag directly so
 *     the content slot, the form-status target, and the submit button
 *     all live in one natural subtree.
 *   - Declares `#[UiOn(part: 'form', event: 'submit')]` so the dispatcher
 *     can route a verified submit ctx to onSubmit().
 *   - When the template is rendered with a `fields` prop, the parsed
 *     UiFormSubmitConfig is signed into `cfg.f` of the submit ctx.
 *     Tampering breaks the HMAC; the client cannot add, remove, or
 *     retarget a field definition through the request payload (the
 *     payload field guard rejects `payload.form.rules` /
 *     `payload.form.cfg` etc.).
 *   - onSubmit() runs `UiFieldValidator` against the SIGNED rule list
 *     for each signed field, using the CLIENT-SUBMITTED
 *     `payload.form.values` as the values map. This is the
 *     authoritative final validation the cross-field input-change
 *     path explicitly defers to.
 *
 * After the action, {@see UiFormSubmitLifecycle} projects its field errors,
 * reset / redirect, the `ui-form:*` DOM event and re-arms the form with a
 * fresh one-time token.
 *
 *   - No raw submitted values are echoed in the response debug —
 *     even non-sensitive shapes stay out of operator logs.
 *
 * Aggregation runtime (previous slice) is untouched: the form root
 * still carries `data-ui-form-aggregate="1"` and the client-local
 * aggregate updates as fields validate during input.change.
 */
#[AsComponent(
    name: 'platform.form',
    template: '@platform-ui/components/runtime/form.html.twig',
    cacheable: true,
)]
#[UiPart(
    name: 'form',
    uses: FormRootPrimitive::class,
)]
#[UiSlot(
    name: 'content',
    description: 'Caller-provided form body — typically a sequence of FieldComponents whose validation responses feed the form-level aggregate.',
)]
#[AsUiContract(
    summary: 'A form whose fields the server validates as they change and again on submit, then hands to a named #[AsFormSubmitAction].',
    props: [
        new UiProp('title', nullable: true),
        new UiProp('description', nullable: true, description: 'Muted text under the title.'),
        new UiProp('ariaLabel', nullable: true, description: 'Accessible name when there is no visible title.'),
        new UiProp('main', UiPropType::Boolean, default: false, description: 'The form a page or a window is about, beside other content: its buttons stay at the bottom of the area it stands in.'),
        new UiProp('showStatus', UiPropType::Boolean, default: true, description: 'Render the live form-status line.'),
        new UiProp('statusInitialMessage', nullable: true, description: 'Status text before any interaction (default "No fields validated yet.", in the language of the page).'),
        new UiProp('showSubmit', UiPropType::Boolean, default: false),
        new UiProp('submitText', nullable: true, description: 'Label of the submit button (default "Submit", in the language of the page).'),
        new UiProp('submitTone', default: 'brand', values: ['neutral', 'brand', 'info', 'success', 'warning', 'danger'], description: 'danger for a form that deletes.'),
        new UiProp('busy', UiPropType::Boolean, default: false, description: 'Render as a submit in flight: aria-busy and a loading button.'),
        new UiProp('autoFields', UiPropType::Boolean, default: false, description: 'Sign the fields rendered in the content slot as the submit definition.'),
        new UiProp('fields', UiPropType::Array, nullable: true, description: 'A manual submit definition; not with autoFields.'),
        new UiProp('submitAction', nullable: true, description: 'The #[AsFormSubmitAction] run after validation; an unknown name fails the render.'),
    ],
    // No example names a submitAction: a submit here validates and stops, so
    // a preview never writes anything.
    examples: [
        new UiExample('default', 'Validated as you type', [], template: '@platform-ui/examples/form-default.html.twig'),
        new UiExample('error', 'Refused submit', [], template: '@platform-ui/examples/form-error.html.twig'),
        new UiExample('success', 'Saved', [], template: '@platform-ui/examples/form-success.html.twig'),
        new UiExample('busy', 'Submitting', [], template: '@platform-ui/examples/form-busy.html.twig'),
        new UiExample('disabled', 'Read only', [], template: '@platform-ui/examples/form-disabled.html.twig'),
    ],
    previewSafe: true,
    agent: false,
    extraProps: 'Server-owned context for the submit action, e.g. which record an edit form edits; signed into the page, so the browser cannot change it.',
)]
final class FormComponent implements UsesUiFieldRuleRegistry
{
    /**
     * Same bridge FieldComponent uses — UiInteractionDispatcher fills
     * this with the container-bound rule registry before onSubmit() runs.
     * Null falls back to the static UiFieldRuleRegistry holder, which
     * lazy-defaults to DefaultUiFieldRuleRegistry.
     */
    private ?UiFieldRuleRegistryInterface $ruleRegistry = null;

    public function withFieldRuleRegistry(UiFieldRuleRegistryInterface $registry): static
    {
        $this->ruleRegistry = $registry;
        return $this;
    }

    /**
     * Authoritative final validation for the submit demo.
     *
     * Reads the signed list of field definitions out of `cfg.f` and
     * runs every signed rule against the client-submitted
     * `payload.form.values` snapshot. Returns a form-level summary
     * — `setText` on the form-status target plus `setAttribute` for
     * `ui-state` on the form root — and a safe-to-log debug
     * projection with per-field state + message but never values.
     */
    #[UiOn(part: 'form', event: 'submit')]
    public function onSubmit(UiInteractionEvent $event): UiInteractionResult
    {
        $config = $this->resolveSignedConfig($event);
        // A form with no fields but a signed action is a confirmation — the
        // delete button of an edit dialog — and goes on to its action with
        // nothing to validate. Without an action there is nothing to do.
        if ($config->isEmpty() && $config->actionName === null) {
            // Template rendered without a `fields` prop. Still emit
            // a friendly summary so the demo round-trips, but pin
            // the no-config case in debug so misconfigurations
            // surface during dev rather than silently passing.
            $emptyResult = self::summaryOf([]);
            return UiInteractionResult::patch(
                patches: $emptyResult->toPatches($event->instanceId),
                debug: [
                    'instance' => $event->instanceId,
                    'submit'   => $emptyResult->toDebug(),
                    'reason'   => 'no_signed_fields',
                ],
            );
        }

        $registry = $this->ruleRegistry ?? UiFieldRuleRegistry::getActive();
        $parser   = new UiFieldRuleParser($registry);
        $validator = new UiFieldValidator();
        // A confirmation form (no signed fields) validates nothing, so it
        // passes nothing on: a form whose fields were never signed (a missing
        // `autoFields: true`) must not hand its action values no rule checked.
        $formValues = $config->isEmpty() ? [] : $event->formValues;

        $perField = [];
        /** @var list<array{def: \Semitexa\PlatformUi\Domain\Model\Event\UiFormSubmitFieldDefinition, result: \Semitexa\PlatformUi\Domain\Model\Event\UiFieldValidationResult}> $fieldOutcomes */
        $fieldOutcomes = [];
        foreach ($config->fields as $def) {
            try {
                $rules = $parser->resolveFromWire($def->rules);
            } catch (UiFieldValidationRuleException $e) {
                // Bad rule in a SIGNED ctx — the parser already ran
                // these at render time, so reaching here means a
                // backwards-incompatible signer change or a tampered
                // ctx that somehow survived HMAC verification. Wrap
                // safely so the response stays opaque.
                throw new UiInteractionUnprocessableException(
                    'invalid_signed_form_field',
                    'Signed form field rule failed to resolve.',
                );
            }

            $submitted    = $formValues[$def->name] ?? null;
            $stringValue  = UiFieldValue::asString($submitted);
            $fieldContext = new UiFieldValidationContext(
                componentName: $event->componentName,
                instanceId:    $def->instanceId ?? $event->instanceId,
                fieldName:     $def->name,
                label:         $def->label,
                required:      $def->required,
                formValues:    $formValues,
                submittedList: is_array($submitted) ? array_values(array_map(static fn ($v): string => is_scalar($v) ? (string) $v : '', $submitted)) : null,
            );

            $result = $validator->validate(
                value:    $stringValue,
                rules:    $rules,
                context:  $fieldContext,
                messages: UiFieldRuleParser::messagesOf($def->rules),
            );

            $perField[] = [
                'name'    => $def->name,
                'state'   => $result->state,
                'message' => $result->message,
            ];
            $fieldOutcomes[] = ['def' => $def, 'result' => $result];
        }

        $summary = $config->isEmpty()
            ? UiFormSubmitResult::nothingToValidate()
            : self::summaryOf($perField);

        // Patch order: per-field patches FIRST. Form-level patches
        // come next — either the validation summary's two patches OR
        // the action result's two patches when an action ran. Action
        // extras (if any) come LAST so an action gets the final word
        // on the visible form-status / ui-state.
        $patches = [];
        $projectedInstances = [];
        foreach ($fieldOutcomes as $outcome) {
            $def    = $outcome['def'];
            $result = $outcome['result'];
            if ($def->instanceId === null) {
                continue;
            }
            // A submit praises nothing: a valid field's message is cleared
            // (an earlier error goes), not set to "Looks good." under every
            // field. The praise belongs to the field the visitor changed,
            // and its own change event says it.
            $projected = $result->isValid() ? UiFieldValidationResult::valid('') : $result;
            foreach ($projected->toPatches($def->instanceId) as $patch) {
                $patches[] = $patch;
            }
            $projectedInstances[] = $def->instanceId;
        }

        $actionResult = null;
        $signedAction = $config->actionName;
        // Carry a stable extra-debug map for the action stage so the
        // response can surface "action was wired but skipped/blocked"
        // outcomes consistently (validation_invalid / action_forbidden
        // / submit_security_failed).
        $actionDenialDebug = null;
        if ($summary->valid && $signedAction !== null) {
            // Authoritative validation passed AND the form template
            // signed an action into cfg.a — resolve, authorize, run
            // security policy, then invoke. Each gate has its own
            // typed exception; FormComponent catches authz/policy
            // failures here so they project as safe form-status
            // patches rather than as raw 4xx responses.
            try {
                $action = UiFormSubmitActionRegistry::getActive()->resolve($signedAction);
            } catch (UiFormSubmitActionException $e) {
                throw new UiInteractionUnprocessableException(
                    'unknown_signed_form_action',
                    'Signed form submit action is not registered.',
                );
            }

            $actionContext = new UiFormSubmitActionContext(
                formInstanceId:       $event->instanceId,
                actionName:           $signedAction,
                dispatchId:           $event->dispatchId,
                values:               $formValues,
                fields:               $config->fields,
                submitResult:         $summary,
                subscriberChannelId:  self::extractSubscriberChannelId($event->claims),
                props:                $event->props(),
            );

            // Gate 1: the site's word on the action's app, then the action
            // authorization. Runs BEFORE the security
            // policy so an unauthorized caller never reaches any
            // CSRF / session token verification — a deny-by-identity
            // failure should not depend on whether the caller managed
            // to produce a CSRF token.
            try {
                if (UiAppAccess::refuses($action::class)) {
                    throw new UiFormSubmitActionAuthorizationException(UiAppAccess::refusal(), 'app_closed');
                }
                UiFormSubmitActionAuthorizer::getActive()->authorize(
                    new UiFormSubmitActionAuthorizationContext(
                        formInstanceId:       $event->instanceId,
                        actionName:           $signedAction,
                        dispatchId:           $event->dispatchId,
                        values:               $formValues,
                        fields:               $config->fields,
                        submitResult:         $summary,
                        submitActionContext:  $actionContext,
                    ),
                );
            } catch (UiFormSubmitActionAuthorizationException $e) {
                $actionDenialDebug = [
                    'name'    => $signedAction,
                    'invoked' => false,
                    'reason'  => 'action_forbidden',
                    'detail'  => $e->reasonCode,
                    'message' => $e->getMessage(),
                ];
                // $summary stays a successful-validation summary;
                // the denial message lands directly in the form-
                // status patch below via $actionDenialDebug.
            }

            // Gate 2: submit security / CSRF / session policy. Skipped
            // if the authorizer already denied — both gates together
            // form a single deny channel.
            if ($actionDenialDebug === null) {
                $securityCfg = $event->config['s'] ?? [];
                if (!is_array($securityCfg)) {
                    $securityCfg = [];
                }
                try {
                    UiFormSubmitSecurityPolicy::getActive()->verify(
                        new UiFormSubmitSecurityContext(
                            formInstanceId: $event->instanceId,
                            actionName:     $signedAction,
                            dispatchId:     $event->dispatchId,
                            fields:         $config->fields,
                            submitResult:   $summary,
                            securityConfig: $securityCfg,
                        ),
                    );
                } catch (UiFormSubmitSecurityPolicyException $e) {
                    $actionDenialDebug = [
                        'name'    => $signedAction,
                        'invoked' => false,
                        'reason'  => 'submit_security_failed',
                        'detail'  => $e->reasonCode,
                        'message' => $e->getMessage(),
                    ];
                    // $summary stays a successful-validation summary;
                // the denial message lands directly in the form-
                // status patch below via $actionDenialDebug.
                }
            }

            // Gate 3: invoke the action. Only runs if neither gate
            // above produced a denial.
            if ($actionDenialDebug === null) {
                $actionResult = $action->handle($actionContext);
            }
        }

        if ($actionResult !== null) {
            // Action ran — its message + accepted/rejected state
            // becomes the form-status text + ui-state attribute.
            $patches[] = new UiResponsePatch(
                op: UiResponsePatch::OP_SET_TEXT,
                targetInstance: $event->instanceId,
                targetPart: null,
                targetName: 'form-status',
                value: $actionResult->message,
            );
            $patches[] = new UiResponsePatch(
                op: UiResponsePatch::OP_SET_ATTRIBUTE,
                targetInstance: $event->instanceId,
                targetPart: null,
                targetName: null,
                value: $actionResult->accepted ? UiFormSubmitResult::STATE_VALID : UiFormSubmitResult::STATE_INVALID,
                attribute: 'ui-state',
            );
            foreach ($actionResult->extraPatches as $extra) {
                $patches[] = $extra;
            }
            // Field errors, reset / redirect, the lifecycle event, re-arm.
            array_push($patches, ...UiFormSubmitLifecycle::afterAction($event, $config, $actionResult));
        } elseif ($actionDenialDebug !== null) {
            // Authorizer or security policy denied the action. Emit
            // the same two form-level patches as a normal action,
            // but with the denial message + ui-state="invalid". No
            // extra patches — denied actions never get to contribute.
            $patches[] = new UiResponsePatch(
                op: UiResponsePatch::OP_SET_TEXT,
                targetInstance: $event->instanceId,
                targetPart: null,
                targetName: 'form-status',
                value: $actionDenialDebug['message'],
            );
            $patches[] = new UiResponsePatch(
                op: UiResponsePatch::OP_SET_ATTRIBUTE,
                targetInstance: $event->instanceId,
                targetPart: null,
                targetName: null,
                value: UiFormSubmitResult::STATE_INVALID,
                attribute: 'ui-state',
            );
            $patches[] = UiResponsePatch::dispatch($event->instanceId, UiFormSubmitLifecycle::EVENT_REJECTED, ['action' => $signedAction]);
        } else {
            foreach ($summary->toPatches($event->instanceId) as $patch) {
                $patches[] = $patch;
            }
            if (!$summary->valid) {
                $patches[] = UiFormSubmitLifecycle::invalid($event, $signedAction);
            }
        }

        // Debug: counts + per-field state/message + form snapshot
        // *shape* (keys only). Never echo submitted values.
        $debug = [
            'instance' => $event->instanceId,
            'submit'   => $summary->toDebug(),
        ];
        if ($formValues !== []) {
            $debug['form'] = [
                'snapshotFields' => array_keys($formValues),
                'snapshotSize'   => count($formValues),
            ];
        }
        if ($projectedInstances !== []) {
            $debug['submit']['projectedFieldInstances'] = $projectedInstances;
        }
        if ($actionResult !== null) {
            $debug['action'] = $actionResult->toDebug() + ['name' => $signedAction];
        } elseif ($actionDenialDebug !== null) {
            // Authorizer or security policy blocked the action.
            // Surface the typed reason + detail token without
            // including raw values or class names.
            $debug['action'] = $actionDenialDebug;
        } elseif ($signedAction !== null) {
            // Signed action exists but validation failed → action
            // intentionally skipped. Surface that fact in debug so
            // operators can correlate "action wired but never ran"
            // without echoing values.
            $debug['action'] = [
                'name'    => $signedAction,
                'invoked' => false,
                'reason'  => 'validation_invalid',
            ];
        }

        return UiInteractionResult::patch(patches: $patches, debug: $debug);
    }

    private function resolveSignedConfig(UiInteractionEvent $event): UiFormSubmitConfig
    {
        $wire = $event->config['f'] ?? null;
        $actionName = $this->extractSignedActionName($event);

        if ($wire === null) {
            return new UiFormSubmitConfig([], $actionName);
        }
        try {
            $config = (new UiFormSubmitConfigParser($this->parser($event)))
                ->parseSignedWire($wire);
        } catch (UiFieldValidationRuleException $e) {
            throw new UiInteractionUnprocessableException(
                'invalid_signed_form_config',
                'Signed form submit configuration could not be read.',
            );
        }
        // Re-wrap so the action name lands on the returned config —
        // the parser returns a fields-only UiFormSubmitConfig and we
        // do not want to widen its signature for action data.
        return new UiFormSubmitConfig($config->fields, $actionName);
    }

    /**
     * Pull the signed action name out of `cfg.a`. The claim survived
     * HMAC verification so it is server-trusted; we still defensively
     * re-check its shape so a future signer change that lands a wrong
     * type at this key cannot reach the registry.
     */
    private function extractSignedActionName(UiInteractionEvent $event): ?string
    {
        $signed = $event->config['a'] ?? null;
        if ($signed === null) {
            return null;
        }
        if (!is_string($signed) || $signed === '') {
            throw new UiInteractionUnprocessableException(
                'invalid_signed_form_action',
                'Signed form submit action name has the wrong shape.',
            );
        }
        if (preg_match(UiFormSubmitActionInterface::NAME_PATTERN, $signed) !== 1) {
            throw new UiInteractionUnprocessableException(
                'invalid_signed_form_action',
                'Signed form submit action name has the wrong shape.',
            );
        }
        return $signed;
    }

    private function parser(UiInteractionEvent $event): UiFieldRuleParser
    {
        $registry = $this->ruleRegistry ?? UiFieldRuleRegistry::getActive();
        return new UiFieldRuleParser($registry);
    }

    /**
     * Safe identifier shape for the canonical SSE subscriber channel id.
     * Mirrors {@see PlatformUiResponseDispatcher}'s pattern so a value
     * that survives this check is acceptable wherever the dispatcher
     * accepts the same claim. Non-string / out-of-shape values fall to
     * `null` so the action receives a clean signal that the originating
     * page never opted into the canonical stream.
     *
     * @param array<string, mixed> $claims
     */
    private static function extractSubscriberChannelId(array $claims): ?string
    {
        $sub = $claims['sub'] ?? null;
        if (!is_string($sub) || $sub === '') {
            return null;
        }
        if (preg_match('/\A[A-Za-z0-9][A-Za-z0-9_-]{0,127}\z/', $sub) !== 1) {
            return null;
        }
        return $sub;
    }

    /**
     * What the checks of the fields came to, said in the language of the page.
     *
     * @param list<array{name: string, state: string, message: ?string}> $perField
     */
    private static function summaryOf(array $perField): UiFormSubmitResult
    {
        $summary = UiFormSubmitResult::fromFieldResults($perField);

        return $summary->saying(UiWords::say(
            match (true) {
                $summary->totalCount === 0 => 'form.empty',
                $summary->invalidCount === 0 => 'form.accepted',
                $summary->invalidCount === 1 => 'form.one_invalid',
                default => 'form.many_invalid',
            },
            $summary->message,
            ['count' => $summary->invalidCount],
        ));
    }
}
