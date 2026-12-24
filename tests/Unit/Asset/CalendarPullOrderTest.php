<?php

declare(strict_types=1);

namespace Semitexa\PlatformUi\Tests\Unit\Asset;

use PHPUnit\Framework\Attributes\Test;
use PHPUnit\Framework\TestCase;

/**
 * A calendar whose feed pauses reads its events with a GET. The feed may be live
 * again before that GET answers, and the older answer must not cover the newer events.
 *
 * node runs the shipped calendar-runtime.js (tests/Support/calendar-pull-harness.mjs).
 */
final class CalendarPullOrderTest extends TestCase
{
    #[Test]
    public function an_answer_older_than_what_is_shown_is_dropped(): void
    {
        self::assertSame([[], ['Pulled']], $this->shows([['pull' => true], ['answer' => 'Pulled']]));
        self::assertSame(
            [[], ['Live'], ['Live']],
            $this->shows([['pull' => true], ['live' => 'Live'], ['answer' => 'Late']]),
            'the feed came back first',
        );
        self::assertSame(
            [[], [], ['First'], ['Second']],
            $this->shows([['pull' => true], ['pull' => true], ['answer' => 'First'], ['answer' => 'Second']]),
        );
        self::assertSame(
            [[], [], [], ['Only']],
            $this->shows([['pull' => true], ['pull' => true], ['fail' => true], ['answer' => 'Only']]),
            'the newer pull failed: the older one is all there is',
        );
        self::assertSame(
            [[], [], [], ['Only']],
            $this->shows([['pull' => true], ['pull' => true], ['error' => 500], ['answer' => 'Only']]),
            'an error page is not a month without events',
        );
    }

    /**
     * @param list<array<string, string|int|true>> $steps
     */
    private function shows(array $steps): mixed
    {
        $js = __DIR__ . '/../../../src/Application/Static/js/';
        $process = proc_open(
            ['node', __DIR__ . '/../../Support/calendar-pull-harness.mjs'],
            [['pipe', 'r'], ['pipe', 'w'], ['pipe', 'w']],
            $pipes,
        );
        self::assertIsResource($process);
        fwrite($pipes[0], json_encode(['runtime' => $js . 'calendar-runtime.js', 'dates' => $js . 'calendar-dates.js', 'steps' => $steps], JSON_THROW_ON_ERROR));
        fclose($pipes[0]);
        $out = (string) stream_get_contents($pipes[1]);
        $err = (string) stream_get_contents($pipes[2]);
        self::assertSame(0, proc_close($process), $err);

        return json_decode($out, true, 512, JSON_THROW_ON_ERROR);
    }
}
