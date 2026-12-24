<?php

declare(strict_types=1);

namespace Semitexa\PlatformUi\Tests\Unit\Asset;

use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\Attributes\Test;
use PHPUnit\Framework\TestCase;

/**
 * The calendar and the date field said everything in English on a page of another language.
 *
 * node runs the shipped scripts (tests/Support/runtime-words-harness.mjs) at noon of 24 December
 * 2026 with four events that day.
 */
final class RuntimeWordsTest extends TestCase
{
    private const string ROOT = __DIR__ . '/../../..';

    /** @return iterable<string, array{string, string}> */
    public static function components(): iterable
    {
        yield 'calendar' => ['calendar', 'calendar'];
        yield 'date field' => ['date_field', 'date-field'];
    }

    #[Test]
    #[DataProvider('components')]
    public function every_word_a_component_says_is_one_its_page_translates(string $words, string $name): void
    {
        $script = (string) file_get_contents(self::ROOT . "/src/Application/Static/js/{$name}-runtime.js");
        $template = (string) file_get_contents(self::ROOT . "/resources/twig/components/runtime/{$name}.html.twig");
        self::assertGreaterThan(4, preg_match_all("/\\b(?:say|word)\\('([a-z_]+)', '([^']+)'/", $script, $byScript));
        preg_match_all("/\\b_df_words\\.([a-z_]+)\\|default\\('([^']+)'\\)/", $template, $byTemplate);
        $english = array_combine([...$byScript[1], ...$byTemplate[1]], [...$byScript[2], ...$byTemplate[2]]);
        ksort($english);
        self::assertSame(1, preg_match('/for _word in \[([^\]]+)\]/', $template, $list));
        preg_match_all("/'([a-z_]+)'/", $list[1], $asked);
        sort($asked[1]);

        self::assertSame(array_keys($english), $asked[1], 'the template asks for exactly the words that are said');
        self::assertSame($english, self::pack('en', $words));
        $ukrainian = self::pack('uk', $words);
        self::assertSame(array_keys($english), array_keys($ukrainian));
        foreach ($ukrainian as $word => $text) {
            self::assertMatchesRegularExpression('/\p{Cyrillic}/u', $text, $word);
            self::assertSame(preg_match_all('/\{\w+\}/', $english[$word], $values), preg_match_all('/\{\w+\}/', $text, $there), $word);
            self::assertSame($values, $there, $word);
        }
    }

    #[Test]
    public function on_a_ukrainian_page_the_words_and_the_names_of_days_and_months_are_ukrainian(): void
    {
        $said = $this->said('uk', ['calendar' => self::pack('uk', 'calendar'), 'date_field' => self::pack('uk', 'date_field')]);

        self::assertSame([
            'Попередній місяць', '‹', 'Сьогодні', 'Наступний місяць', '›', 'Грудень 2026 р.', '＋ Нова подія',
            'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Нд', 'One', 'Two', 'Three', 'Ще 1',
            'Чт, 24 грудня', 'Увесь день', 'One', 'Two', 'Three', 'Four', '＋ Додати на цей день',
        ], $said['month']);
        $form = ['Назва', 'Увесь день', 'Початок', 'Кінець', 'Місце', 'Нотатки', 'Колір', 'Синій', 'Зелений', 'Бурштиновий', 'Червоний', 'Фіолетовий', 'Сірий'];
        self::assertSame(['Нова подія', ...$form, 'Скасувати', 'Зберегти'], $said['added']);
        self::assertSame(['Змінити подію', ...$form, 'Видалити', 'Скасувати', 'Зберегти'], $said['edited']);
        self::assertSame(['Попередній місяць', '‹', 'Грудень 2026 р.', 'Наступний місяць', '›', 'П', 'В', 'С', 'Ч', 'П', 'С', 'Н', 'Очистити', 'Сьогодні', 'Готово'], $said['picker']);
    }

    /** @return iterable<string, array{?string}> */
    public static function languagesOfNoUse(): iterable
    {
        yield 'none around it' => [null];
        yield 'an empty one' => [''];
        yield 'not a language' => ['not a language'];
        yield 'one the browser does not know' => ['tlh'];
        yield 'English of a place' => ['en-GB'];
    }

    /** What a page of theirs has always looked like: no words, no language. */
    #[Test]
    #[DataProvider('languagesOfNoUse')]
    public function without_words_or_a_language_they_speak_english(?string $language): void
    {
        $said = $this->said($language, []);

        self::assertSame([
            'Previous month', '‹', 'Today', 'Next month', '›', 'December 2026', '＋ New event',
            'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun', 'One', 'Two', 'Three', '+1 more',
            $language === 'en-GB' ? 'Thu 24 December' : 'Thu, December 24', 'All day', 'One', 'Two', 'Three', 'Four', '＋ New on this day',
        ], $said['month']);
        self::assertSame(['New event', 'Title', 'All day', 'Start', 'End', 'Location', 'Notes', 'Colour', 'Blue', 'Green', 'Amber', 'Red', 'Violet', 'Slate', 'Cancel', 'Save'], $said['added']);
        self::assertSame(['Previous month', '‹', 'December 2026', 'Next month', '›', 'M', 'T', 'W', 'T', 'F', 'S', 'S', 'Clear', 'Today', 'Done'], $said['picker']);
    }

    /** A site words them as it likes (translation overrides), and they go into markup. */
    #[Test]
    public function a_word_with_markup_in_it_is_shown_as_it_is_written(): void
    {
        $said = $this->said('uk', ['calendar' => ['today' => 'Now <b>&</b>', 'more' => '"{count}"', 'title' => '<i>'], 'date_field' => ['today' => 'Now <b>&</b>']]);

        self::assertContains('Now &lt;b&gt;&amp;&lt;/b&gt;', $said['month']);
        self::assertContains('&quot;1&quot;', $said['month']);
        self::assertSame('&lt;i&gt;', $said['added'][1]);
        self::assertContains('Now &lt;b&gt;&amp;&lt;/b&gt;', $said['picker']);
    }

    /** @return array<string, string> the words of a component, by their names in the scripts */
    private static function pack(string $locale, string $of): array
    {
        $pack = json_decode((string) file_get_contents(self::ROOT . "/src/Application/View/locales/{$locale}.json"), true, 512, JSON_THROW_ON_ERROR);
        self::assertIsArray($pack);
        $words = [];
        foreach ($pack as $key => $text) {
            if (is_string($key) && str_starts_with($key, $of . '.')) {
                self::assertIsString($text, $key);
                $words[substr($key, strlen($of) + 1)] = $text;
            }
        }
        ksort($words);

        return $words;
    }

    /**
     * @param array<string, array<string, string>> $words
     * @return array{month: list<string>, added: list<string>, edited: list<string>, picker: list<string>} texts and labels in the order they stand
     */
    private function said(?string $language, array $words): array
    {
        // node's own language is a third one: names that are neither the page's nor English were left to the browser.
        $process = proc_open(['node', self::ROOT . '/tests/Support/runtime-words-harness.mjs'], [['pipe', 'r'], ['pipe', 'w'], ['pipe', 'w']], $pipes, null, ['LC_ALL' => 'de_DE.UTF-8'] + getenv());
        self::assertIsResource($process);
        fwrite($pipes[0], json_encode(['js' => realpath(self::ROOT . '/src/Application/Static/js'), 'lang' => $language, 'words' => (object) $words], JSON_THROW_ON_ERROR));
        fclose($pipes[0]);
        $out = (string) stream_get_contents($pipes[1]);
        $err = (string) stream_get_contents($pipes[2]);
        self::assertSame([0, ''], [proc_close($process), $err]);
        /** @var array{month: list<string>, added: list<string>, edited: list<string>, picker: list<string>} $said */
        $said = json_decode($out, true, 512, JSON_THROW_ON_ERROR);

        return $said;
    }
}
