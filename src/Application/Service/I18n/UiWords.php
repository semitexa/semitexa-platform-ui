<?php

declare(strict_types=1);

namespace Semitexa\PlatformUi\Application\Service\I18n;

use Semitexa\Ssr\Application\Service\Asset\AssetCollectorStore;
use Semitexa\Ssr\Application\Service\I18n\Translator;

/**
 * What the components say by themselves, in the language of the page: a field's check, a form's
 * state, an answer that did not come. The texts are `platform-ui.*` of the language packs
 * (View/locales). A key the page's language has not is said in the site's fallback language
 * (LOCALE_FALLBACK), as every text of the page is, and where that has none either, in the English
 * beside each call.
 *
 * Not for a text the application gives: its own message is said as it is, in every language.
 */
final class UiWords
{
    /** The meta a page gives the event runtime these words in. */
    public const META = 'semitexa-ui-words';

    /** What js/event-runtime.js says of any component, by the same keys. */
    public const PAGE = [
        'not_done' => 'That did not go through. Nothing was changed.',
        'stale' => 'This part of the page is out of date.',
        'reload' => 'Reload',
        'stopped' => 'This page stopped updating. Reload it to see the latest.',
    ];

    /** @param array<string, string|int|float> $values by the bare name: ['count' => 3] for "{count} fields" */
    public static function say(string $key, string $english, array $values = []): string
    {
        $key = 'platform-ui.' . $key;
        $said = Translator::trans($key);
        $filled = [];
        foreach ($values as $name => $value) {
            $filled['{' . $name . '}'] = (string) $value;
        }

        return strtr($said === $key || $said === '' ? $english : $said, $filled);
    }

    /**
     * Gives the page the words its scripts say of any component: one tag in its head, however
     * many ask for it. A page in English is given none: the script has them.
     */
    public static function giveToPage(): void
    {
        $words = [];
        foreach (self::PAGE as $key => $english) {
            $said = self::say('page.' . $key, $english);
            if ($said !== $english) {
                $words[$key] = $said;
            }
        }
        if ($words !== []) {
            $json = json_encode($words, JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE);
            AssetCollectorStore::get()->headTag(self::META, '<meta name="' . self::META . '" content="' . htmlspecialchars($json, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8') . '">');
        }
    }
}
