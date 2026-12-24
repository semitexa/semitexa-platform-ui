<?php

declare(strict_types=1);

namespace Semitexa\PlatformUi\Tests\Unit\Asset;

use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\Attributes\Test;
use PHPUnit\Framework\TestCase;

/**
 * A tab left open over a release put the arriving page in, and the page's new scripts ran on the
 * core the tab was opened with: its components stayed empty until a reload.
 *
 * node runs the shipped navigation.js (tests/Support/navigation-release-harness.mjs).
 */
final class NavigationReleaseTest extends TestCase
{
    private const string ROOT = __DIR__ . '/../../..';

    private const array OPEN_TAB = ['/assets/ui/js/core.js?v=1', '/assets/ui/css/shell.css?v=1', '/toolbar.js'];

    /** @return iterable<string, array{array{js?: list<mixed>, css?: list<mixed>}|null, list<string>}> */
    public static function pagesOfTheSameRelease(): iterable
    {
        $grid = ['src' => '/assets/ui/js/grid.js?v=7', 'type' => 'module'];
        yield 'nothing new' => [['js' => [['src' => '/assets/ui/js/core.js?v=1'], ['src' => '/toolbar.js']], 'css' => [['href' => '/assets/ui/css/shell.css?v=1']]], []];
        yield 'a component this tab has not seen' => [['js' => [['src' => '/assets/ui/js/core.js?v=1'], $grid]], ['/assets/ui/js/grid.js?v=7']];
        yield 'the same version with more in its address' => [['css' => [['href' => '/assets/ui/css/shell.css?v=1&panel=b']]], ['/assets/ui/css/shell.css?v=1&panel=b']];
        yield 'a file of another site under the same path' => [['js' => [['src' => 'https://cdn.test/assets/ui/js/core.js?v=2']]], ['https://cdn.test/assets/ui/js/core.js?v=2']];
        yield 'a file that names no version' => [['js' => [['src' => '/assets/ui/js/core.js']]], ['/assets/ui/js/core.js']];
        yield 'no files' => [[], []];
        yield 'an answer that says nothing of files' => [null, []];
    }

    /**
     * @param array{js?: list<mixed>, css?: list<mixed>}|null $answer
     * @param list<string> $loaded
     */
    #[Test]
    #[DataProvider('pagesOfTheSameRelease')]
    public function a_page_of_the_same_release_is_put_in_with_what_it_needs(?array $answer, array $loaded): void
    {
        self::assertSame(['said' => '2', 'loaded' => $loaded, 'shown' => true, 'left' => [], 'listening' => 0], $this->move($answer));
    }

    /** @return iterable<string, array{array{js?: list<mixed>, css?: list<mixed>}}> */
    public static function pagesOfAnotherRelease(): iterable
    {
        yield 'the core' => [['js' => [['src' => '/assets/ui/js/grid.js?v=8'], ['src' => '/assets/ui/js/core.js?v=2']]]];
        yield 'a stylesheet' => [['js' => [['src' => '/assets/ui/js/core.js?v=1']], 'css' => [['href' => '/assets/ui/css/shell.css?v=2']]]];
        yield 'by its whole address' => [['js' => [['src' => 'https://site.test/assets/ui/js/core.js?v=2']]]];
        yield 'as an older server names a file' => [['js' => ['/assets/ui/js/core.js?v=2']]];
    }

    /** @param array{js?: list<mixed>, css?: list<mixed>} $answer */
    #[Test]
    #[DataProvider('pagesOfAnotherRelease')]
    public function a_page_of_another_release_goes_to_the_browser_before_anything_of_it_runs(array $answer): void
    {
        self::assertSame(['said' => '2', 'loaded' => [], 'shown' => false, 'left' => ['/b'], 'listening' => 0], $this->move($answer));
    }

    /** Nothing both name differs, and the new script asks for a module the tab's import map does not have. */
    #[Test]
    public function a_page_whose_script_cannot_run_in_this_tab_goes_to_the_browser(): void
    {
        $grid = '/assets/ui/js/grid.js?v=7';

        self::assertSame(['said' => '2', 'loaded' => [$grid], 'shown' => false, 'left' => ['/b'], 'listening' => 0], $this->move(['js' => [['src' => $grid, 'type' => 'module']]], [$grid]));
    }

    /** The second click finds the script's tag in the tab already: that is no word yet on whether it ran. */
    #[Test]
    public function a_link_clicked_twice_waits_both_times_for_what_the_page_needs(): void
    {
        $grid = '/assets/ui/js/grid.js?v=7';
        $answer = ['js' => [['src' => $grid, 'type' => 'module']]];

        self::assertSame(['said' => '2', 'loaded' => [$grid], 'shown' => true, 'left' => [], 'listening' => 0], $this->move($answer, again: true));
        self::assertSame(['said' => '2', 'loaded' => [$grid], 'shown' => false, 'left' => ['/b'], 'listening' => 0], $this->move($answer, [$grid], again: true));
    }

    /**
     * @param array{js?: list<mixed>, css?: list<mixed>}|null $answer
     * @param list<string> $unlinked the scripts of the answer that cannot run in the tab
     * @param bool $again the link is clicked once more while the first file is on its way
     * @return array<mixed>
     */
    private function move(?array $answer, array $unlinked = [], bool $again = false): array
    {
        $process = proc_open(['node', self::ROOT . '/tests/Support/navigation-release-harness.mjs'], [['pipe', 'r'], ['pipe', 'w'], ['pipe', 'w']], $pipes);
        self::assertIsResource($process);
        fwrite($pipes[0], json_encode(['script' => realpath(self::ROOT . '/src/Application/Static/js/navigation.js'), 'here' => self::OPEN_TAB, 'answer' => $answer === null ? null : (object) $answer, 'unlinked' => $unlinked, 'again' => $again], JSON_THROW_ON_ERROR));
        fclose($pipes[0]);
        $out = (string) stream_get_contents($pipes[1]);
        $err = (string) stream_get_contents($pipes[2]);
        self::assertSame([0, ''], [proc_close($process), $err]);
        $seen = json_decode($out, true, 512, JSON_THROW_ON_ERROR);
        self::assertIsArray($seen);

        return $seen;
    }
}
