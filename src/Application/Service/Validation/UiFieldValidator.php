<?php

declare(strict_types=1);

namespace Semitexa\PlatformUi\Application\Service\Validation;

use Semitexa\PlatformUi\Application\Service\I18n\UiWords;
use Semitexa\PlatformUi\Domain\Model\Event\UiFieldValidationResult;

/**
 * Stateless first-failure-wins evaluator over a list of pre-resolved
 * UiFieldValidationRuleInterface objects.
 *
 * Caller responsibility: parse + resolve rules first (via
 * UiFieldRuleParser). The validator does not parse strings — it
 * works on already-resolved rule objects so the parsing security
 * perimeter stays in one place.
 *
 * Behavior:
 *   - With zero rules → returns valid() with no message (silent pass).
 *   - With ≥ 1 rule → runs in order; the first non-null return short-
 *     circuits as the failure result, said in the language of the page.
 *   - All rules return null → returns valid('Looks good.') by default;
 *     callers can override the success message, and it is said as given.
 */
final class UiFieldValidator
{
    public const DEFAULT_SUCCESS_MESSAGE = 'Looks good.';

    /**
     * @param list<UiFieldValidationRuleInterface> $rules
     * @param list<?string> $messages the field's own message for each rule,
     *        in rule order ({@see UiFieldRuleParser::messagesOf()}); null keeps
     *        the rule's built-in one
     */
    public function validate(
        mixed $value,
        array $rules,
        UiFieldValidationContext $context,
        ?string $successMessage = self::DEFAULT_SUCCESS_MESSAGE,
        array $messages = [],
    ): UiFieldValidationResult {
        foreach ($rules as $index => $rule) {
            $result = $rule->validate($value, $context);
            if ($result !== null) {
                $own = $messages[$index] ?? null;

                return is_string($own) && !$result->isValid() ? UiFieldValidationResult::invalid($own) : self::said($result);
            }
        }
        return UiFieldValidationResult::valid($successMessage);
    }

    /** What a rule of the package found, in the language of the page: a rule looks nothing up. */
    private static function said(UiFieldValidationResult $result): UiFieldValidationResult
    {
        return $result->message === null || $result->messageKey === null
            ? $result
            : UiFieldValidationResult::invalid(UiWords::say($result->messageKey, $result->message, $result->messageValues));
    }
}
