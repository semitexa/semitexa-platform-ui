<?php

declare(strict_types=1);

namespace Semitexa\PlatformUi\Application\Service\SkinResolver\Llm;

use Semitexa\Llm\Domain\Contract\LlmProviderInterface;
use Semitexa\Llm\Domain\Model\LlmRequest;

/** Asked by the skins:* commands before they have a model work on a prompt. */
final class ProviderCheck
{
    /** Why the model in use cannot be asked now, for the person at the console; null when it can. */
    public static function problemOf(LlmProviderInterface $llm): ?string
    {
        if ($llm->healthCheck()) {
            return null;
        }

        // What stands in for a connection that cannot be used has no address, asks nobody and says why.
        return $llm->baseUrl() === ''
            ? $llm->complete(new LlmRequest('', ''))->error ?? 'The LLM provider in use cannot be asked.'
            : "LLM provider '{$llm->name()}' at {$llm->baseUrl()} is unreachable.";
    }
}
