<?php

declare(strict_types=1);

namespace Semitexa\PlatformUi\Tests\Unit\Event;

use PHPUnit\Framework\Attributes\Test;
use PHPUnit\Framework\TestCase;

/**
 * tk-live-page-stops-updating-silently-after-a-429-stream: a live page whose
 * KISS stream the server refused before it connected (a 429 at the per-address
 * cap) pulled its feeds once and never updated again, with only a console
 * error. It now pauses the feeds (they pull), opens the stream again after the
 * server's Retry-After (30 s, then doubling up to 5 min), resumes the feeds on
 * a fresh subscription once it connects, and after six retries stops for good
 * and says so.
 *
 * tk-one-refused-stream-silences-a-page: the same for a stream that had been
 * open (the browser asks again after a break, and gives up at the first 502 or
 * 429 it gets), and for the short stream that brings one answer.
 *
 * node runs the shipped event-runtime.js over a recording DOM
 * (tests/Support/kiss-retry-harness.mjs).
 */
final class EventRuntimeKissRetryAfterRefusalTest extends TestCase
{
    private const HARNESS = __DIR__ . '/../../Support/kiss-retry-harness.mjs';
    private const RUNTIME = __DIR__ . '/../../../src/Application/Static/js/event-runtime.js';

    #[Test]
    public function a_refused_stream_is_opened_again_and_its_feeds_go_live(): void
    {
        $seen = $this->pageSees([
            ['subscribe' => 'grid'],
            ['refuse' => true],
            ['elapse' => 29000],
        ]);
        self::assertSame([['subscribed', false], ['unavailable', true]], $seen['feeds']['grid'], 'the feed pauses and pulls; it is not dropped');
        self::assertCount(1, $seen['streams'], 'nothing reopens before the server\'s Retry-After');
        self::assertSame([1000], $seen['pendingTimeouts'], 'the retry is due at 30 s');

        $seen = $this->pageSees([
            ['subscribe' => 'grid'],
            ['refuse' => true],
            ['elapse' => 30000],
            ['refuse' => true],
            ['elapse' => 60000],
            ['connect' => true],
            ['frame' => 'grid'],
        ]);
        self::assertCount(3, $seen['streams'], 'opened at once, after 30 s, after 60 more');
        self::assertSame(['kiss' => true, 'live' => true, 'deferred' => false, 'closed' => false], $seen['streams'][2]);
        self::assertSame([['subscribed', false], ['unavailable', true], ['resumed']], $seen['feeds']['grid']);
        self::assertCount(2, $seen['hugs'], 'the resumed feed subscribes again');
        self::assertNotSame($seen['hugs'][0]['id'], $seen['hugs'][1]['id'], 'under a new subscription id');
        self::assertSame([30000, 60000], array_column($this->unavailable($seen), 'retryInMs'));
        self::assertSame([], $seen['pendingTimeouts']);
    }

    /** One feed over the limit, or whose first run failed: it alone pulls, until its rows arrive after a reconnect. */
    #[Test]
    public function a_feed_the_server_refuses_pulls_and_is_asked_for_again_on_a_reconnect(): void
    {
        $seen = $this->pageSees([
            ['subscribe' => 'grid'],
            ['subscribe' => 'chart'],
            ['connect' => true],
            ['deny' => ''],
            ['deny' => 'grid'],
            ['deny' => 'grid'],
            ['connect' => true],
            ['deny' => 'grid', 'as' => 'ui.collection.error', 'error' => 'subscribe_failed'],
            ['connect' => true],
            ['connect' => true],
        ]);
        self::assertSame([
            ['subscribed', false], ['unavailable', true], ['unavailable', true],
        ], $seen['feeds']['grid'], 'one pull for each refusal; asked for again is not live yet');
        self::assertSame([['subscribed', false]], $seen['feeds']['chart'], 'the other feed never stopped');
        self::assertSame(['grid', 'chart', 'grid', 'chart', 'grid', 'chart', 'grid', 'chart'], array_column($seen['hugs'], 'feed'));

        $seen = $this->pageSees([
            ['subscribe' => 'grid'],
            ['connect' => true],
            ['deny' => 'grid'],
            ['connect' => true],
            ['frame' => 'grid'],
            ['frame' => 'grid'],
            ['deny' => 'grid', 'as' => 'ui.collection.error', 'error' => 'invalid_pagination'],
        ]);
        self::assertSame(
            [['subscribed', false], ['unavailable', true], ['resumed']],
            $seen['feeds']['grid'],
            'live with its first rows, once; an error of a live feed does not pause it',
        );
    }

    #[Test]
    public function a_refused_feed_goes_live_after_a_navigation_or_a_subscribe_already_on_its_way(): void
    {
        $refusedAndAskedAgain = [['subscribe' => 'grid'], ['connect' => true], ['deny' => 'grid'], ['connect' => true]];
        $live = [['subscribed', false], ['unavailable', true], ['resumed']];

        $seen = $this->pageSees([...$refusedAndAskedAgain, ['swap' => 'sess_next'], ['elapse' => 1000]]);
        self::assertSame([['subscribed', false], ['unavailable', true]], $seen['feeds']['grid'], 'moved to the next page: asked for, not live');
        $seen = $this->pageSees([...$refusedAndAskedAgain, ['swap' => 'sess_next'], ['elapse' => 1000], ['frame' => 'grid'], ['frame' => 'grid']]);
        self::assertSame($live, $seen['feeds']['grid'], 'live there with its first rows');

        $seen = $this->pageSees([['subscribe' => 'grid'], ['connect' => true], ['connect' => true], ['deny' => 'grid'], ['frame' => 'grid'], ['frame' => 'grid']]);
        self::assertSame($live, $seen['feeds']['grid'], 'the first subscribe was refused, the second taken');
        self::assertCount(2, $seen['hugs']);

        $seen = $this->pageSees([['subscribe' => 'grid'], ['connect' => true], ['connect' => true], ['deny' => 'grid'], ['view' => 'grid'], ['leave' => 'grid']]);
        self::assertSame(['subscribe', 'subscribe', 'view', 'unsubscribe'], array_column($seen['hugs'], 'op'), 'the one the server took hears of a new view and of the end');
        self::assertCount(1, array_unique(array_column($seen['hugs'], 'id')));

        $seen = $this->pageSees([
            ['subscribe' => 'grid'], ['connect' => true], ['connect' => true], ['deny' => 'grid'], ['view' => 'grid'],
            ['frame' => 'grid', 'rows' => ['page 1']], ['frame' => 'grid', 'rows' => ['page 2']],
        ]);
        self::assertSame($live, $seen['feeds']['grid']);
        self::assertSame([['page 1'], ['page 2']], $seen['rows']['grid'], 'the answer to the view it sent comes last, and stays');
    }

    /** Its live stream is refused: the rows a drain brings do not make it live, there is nothing to hear the next ones on. */
    #[Test]
    public function rows_over_a_drain_do_not_resume_a_feed_whose_live_stream_was_refused(): void
    {
        $drained = [
            ['subscribe' => 'grid'],
            ['connect' => true],
            ['deny' => 'grid'],
            ['swap' => 'sess_next'],
            ['elapse' => 1],
            ['refuse' => true],
            ['dispatched' => true],
            ['connect' => true],
        ];
        $seen = $this->pageSees([...$drained, ['frame' => 'grid']], null, 'drain');
        self::assertSame([true, true, false], array_column($seen['streams'], 'live'), 'live, live on the next page and refused, then the drain');
        self::assertSame([['subscribed', false], ['unavailable', true], ['unavailable', true]], $seen['feeds']['grid']);

        $seen = $this->pageSees([...$drained, ['deny' => 'grid'], ['frame' => 'grid']], null, 'drain');
        self::assertSame([['subscribed', false], ['unavailable', true], ['unavailable', true], ['unavailable', true]], $seen['feeds']['grid'], 'refused over the drain too, then rows');
    }

    #[Test]
    public function a_retry_opens_the_plain_live_stream_not_the_expired_deferred_one(): void
    {
        // The page's first stream carries its deferred request id, which the
        // server refuses after 120 s whatever the cap: a retry replaying it
        // could never recover (CodeRabbit, platform-ui#108).
        $seen = $this->pageSees([
            ['subscribe' => 'grid'],
            ['refuse' => true],
            ['elapse' => 30000],
        ], 'req-abc');
        self::assertSame([true, false], array_column($seen['streams'], 'deferred'));
        self::assertSame([true, true], array_column($seen['streams'], 'live'));
    }

    #[Test]
    public function a_feed_subscribed_during_the_wait_ends_it_when_its_stream_connects(): void
    {
        // The new feed opens the plain live stream at once; its connect is the
        // session's, so the paused feed resumes and no second stream follows.
        $seen = $this->pageSees([
            ['subscribe' => 'grid'],
            ['refuse' => true],
            ['subscribe' => 'chart'],
            ['connect' => true],
            ['frame' => 'grid'],
            ['elapse' => 400000],
        ], 'req-abc');
        self::assertCount(2, $seen['streams']);
        self::assertFalse($seen['streams'][1]['closed']);
        self::assertSame([['subscribed', false], ['unavailable', true], ['resumed']], $seen['feeds']['grid']);
        self::assertSame([['subscribed', false]], $seen['feeds']['chart']);
        self::assertSame([], $seen['pendingTimeouts']);
    }

    #[Test]
    public function a_drain_reconnecting_during_the_wait_leaves_the_paused_feed_to_the_live_stream(): void
    {
        // A drain page: the feed forces a live stream, which is refused. Two
        // streamed answers open the drain twice, and its second `connected` is
        // a reconnect: it used to mark the paused feed live with no onResumed,
        // and the live connect then found nothing paused to move (Fable).
        $seen = $this->pageSees([
            ['subscribe' => 'grid'],
            ['refuse' => true],
            ['dispatched' => true],
            ['connect' => true],
            ['close' => true],
            ['dispatched' => true],
            ['connect' => true],
            ['elapse' => 30000],
            ['connect' => true],
            ['frame' => 'grid'],
        ], null, 'drain');
        self::assertSame([true, false, false, true], array_column($seen['streams'], 'live'), 'live refused, the drain twice, then the live retry');
        self::assertSame([['subscribed', false], ['unavailable', true], ['resumed']], $seen['feeds']['grid']);
        self::assertCount(2, $seen['hugs']);
        self::assertNotSame($seen['hugs'][0]['id'], $seen['hugs'][1]['id'], 'subscribed again on the live stream, under a new id');
    }

    #[Test]
    public function a_drain_refused_during_the_wait_leaves_the_paused_feed_to_the_live_retry(): void
    {
        // CodeRabbit, platform-ui#108 round 2: the drain's own refusal dropped
        // every feed, the paused one too, so the live retry found none to resume.
        // verify:accept-test-change the refused drain is asked for again now, so one more stream stands between the two live ones
        $seen = $this->pageSees([
            ['subscribe' => 'grid'],
            ['refuse' => true],
            ['dispatched' => true],
            ['refuse' => true],
            ['elapse' => 30000],
            ['connect' => true],
            ['frame' => 'grid'],
        ], null, 'drain');
        self::assertSame([true, false, false, true], array_column($seen['streams'], 'live'), 'live refused, the drain refused and asked for again, then the live retry');
        self::assertSame([['subscribed', false], ['unavailable', true], ['resumed']], $seen['feeds']['grid']);
    }

    #[Test]
    public function after_six_retries_the_feeds_stop_and_the_page_hears_it(): void
    {
        $steps = [['subscribe' => 'grid'], ['refuse' => true]];
        for ($i = 0; $i < 6; $i++) {
            $steps[] = ['elapse' => 300000];
            $steps[] = ['refuse' => true];
        }
        $steps[] = ['elapse' => 600000];
        $seen = $this->pageSees($steps);

        self::assertCount(7, $seen['streams'], 'the first open and six retries, then no more');
        self::assertSame([30000, 60000, 120000, 240000, 300000, 300000, null], array_column($this->unavailable($seen), 'retryInMs'));
        $last = $this->unavailable($seen)[6];
        self::assertFalse($last['retrying']);
        self::assertSame([['subscribed', false], ['unavailable', true], ['unavailable', false]], $seen['feeds']['grid'], 'dropped for good at the end');
        self::assertSame([], $seen['pendingTimeouts']);
    }

    /** Every restart of the application cut the streams, the proxy answered 502 to the first one that came back, and the page stayed as it was. */
    #[Test]
    public function a_live_stream_refused_while_it_comes_back_is_opened_again(): void
    {
        $seen = $this->pageSees([
            ['subscribe' => 'grid'],
            ['connect' => true],
            ['drop' => true],
            ['refuse' => true],
            ['elapse' => 5000],
            ['refuse' => true],
            ['elapse' => 14999],
        ]);
        self::assertSame([5000, 15000], array_column($this->unavailable($seen), 'retryInMs'), 'sooner than one that never connected: a restart is over in seconds');
        self::assertSame([[false, true], [false, true]], array_map(static fn (array $s): array => [$s['deferred'], $s['closed']], $seen['streams']));
        self::assertSame([['subscribed', false], ['unavailable', true]], $seen['feeds']['grid'], 'it pulls meanwhile');

        $seen = $this->pageSees([
            ['subscribe' => 'grid'],
            ['connect' => true],
            ['drop' => true],
            ['refuse' => true],
            ['elapse' => 5000],
            ['connect' => true],
            ['frame' => 'grid'],
            ['elapse' => 900000],
        ]);
        self::assertCount(2, $seen['streams']);
        self::assertSame([['subscribed', false], ['unavailable', true], ['resumed']], $seen['feeds']['grid']);
        self::assertContains('semitexa:ui-sse:reconnected', array_column($seen['heard'], 'type'), 'the parts of the page read their state again');
        self::assertSame([], $seen['pendingTimeouts']);

        $steps = [['connect' => true], ['drop' => true], ['refuse' => true]];
        for ($i = 0; $i < 8; $i++) {
            $steps[] = ['elapse' => 300000];
            $steps[] = ['refuse' => true];
        }
        $seen = $this->pageSees([...$steps, ['elapse' => 900000]]);
        self::assertSame([5000, 15000, 30000, 60000, 120000, 240000, 300000, 300000, null], array_column($this->unavailable($seen), 'retryInMs'));
        self::assertCount(9, $seen['streams']);
    }

    /** A break is the browser's own to mend: a second stream beside it would take one more of the few an address has. */
    #[Test]
    public function a_live_stream_that_breaks_is_left_to_the_browser(): void
    {
        $seen = $this->pageSees([['subscribe' => 'grid'], ['connect' => true], ['drop' => true], ['elapse' => 900000]]);
        self::assertSame([false], array_column($seen['streams'], 'closed'));
        self::assertSame([['subscribed', false]], $seen['feeds']['grid']);
        self::assertSame([], $this->unavailable($seen));

        $seen = $this->pageSees([['subscribe' => 'grid'], ['drop' => true], ['elapse' => 30000]]);
        self::assertSame([true, false], array_column($seen['streams'], 'closed'), 'one that never connected it would ask for every few seconds');
        self::assertSame([30000], array_column($this->unavailable($seen), 'retryInMs'));
    }

    /** The server closes a stream at its age, and the page opens it again at once: its place may be taken by then. */
    #[Test]
    public function a_stream_refused_at_its_age_goes_on_from_its_place(): void
    {
        $seen = $this->pageSees([
            ['connect' => 'k0000a1.7'],
            ['close' => true, 'reason' => 'max_age'],
            ['refuse' => true],
            ['elapse' => 5000],
            ['connect' => 'k0000a2.1'],
        ], 'req-abc');
        self::assertSame([true, true, false], array_column($seen['streams'], 'deferred'));
        self::assertSame([null, 'k0000a1.7', 'k0000a1.7'], $seen['places'], 'the plain stream goes on from where the first one was');
        self::assertContains('semitexa:ui-sse:reconnected', array_column($seen['heard'], 'type'));
    }

    /** Somebody comes back to the tab: they do not sit out what is left of a wait of minutes. */
    #[Test]
    public function a_tab_that_comes_to_the_front_asks_at_once(): void
    {
        $seen = $this->pageSees([['subscribe' => 'grid'], ['refuse' => true], ['visible' => true], ['connect' => true], ['frame' => 'grid']]);
        self::assertSame([true, false], array_column($seen['streams'], 'closed'));
        self::assertSame([['subscribed', false], ['unavailable', true], ['resumed']], $seen['feeds']['grid']);
        self::assertSame([], $seen['pendingTimeouts'], 'and the wait is over');

        $seen = $this->pageSees([['dispatched' => true], ['refuse' => true], ['visible' => true], ['connect' => true], ['close' => true]], null, 'drain');
        self::assertCount(2, $seen['streams']);
        self::assertSame([], $seen['pendingTimeouts']);
    }

    /** CodeRabbit, platform-ui#123: a wait begun anew with each return to the tab never came to its end. */
    #[Test]
    public function a_tab_left_and_opened_again_does_not_put_off_the_end_of_the_waits(): void
    {
        $returns = static fn (int $waits): array => array_merge(...array_fill(0, $waits, [['visible' => true], ['refuse' => true], ['elapse' => 300000], ['refuse' => true]]));

        $seen = $this->pageSees([['subscribe' => 'grid'], ['refuse' => true], ...$returns(6), ['visible' => true], ['elapse' => 900000]]);
        self::assertSame([30000, 60000, 120000, 240000, 300000, 300000, null], array_column($this->unavailable($seen), 'retryInMs'));
        self::assertCount(13, $seen['streams'], 'the first, and two for each wait: the tab\'s and its own');
        self::assertSame([['subscribed', false], ['unavailable', true], ['unavailable', false]], $seen['feeds']['grid']);

        $seen = $this->pageSees([['dispatched' => true], ['refuse' => true], ...$returns(4), ['visible' => true], ['elapse' => 900000]], null, 'drain');
        self::assertSame([500, 2000, 8000, 30000, null], array_column($this->unavailable($seen), 'retryInMs'));
        self::assertCount(9, $seen['streams']);
    }

    /** CodeRabbit, platform-ui#123: told that the page had stopped for good, a person came back to its tab, and it asked again. */
    #[Test]
    public function a_stream_the_server_ends_for_good_is_not_asked_for_again(): void
    {
        $over = [['subscribed', false], ['unavailable', true], ['unavailable', false]];

        $seen = $this->pageSees([
            ['subscribe' => 'grid'], ['connect' => true], ['drop' => true], ['refuse' => true], ['elapse' => 5000], ['end' => true], ['visible' => true], ['elapse' => 900000],
        ]);
        self::assertSame([true, true], array_column($seen['streams'], 'closed'));
        self::assertSame($over, $seen['feeds']['grid']);

        $seen = $this->pageSees([['subscribe' => 'grid'], ['refuse' => true], ['subscribe' => 'chart'], ['end' => true], ['elapse' => 900000]]);
        self::assertSame([true, true], array_column($seen['streams'], 'closed'), 'nor by a wait that still runs');
        self::assertSame($over, $seen['feeds']['grid']);
        self::assertSame([], $seen['pendingTimeouts']);
    }

    /** CodeRabbit, platform-ui#123: a stream a script had attached and taken off again came back by itself. */
    #[Test]
    public function a_refused_stream_is_not_asked_for_again_once_it_is_detached(): void
    {
        $stream = static fn (string $session, string $mode = 'live'): array => ['attach' => '/__semitexa_kiss?session_id=' . $session . '&mode=' . $mode];

        self::assertSame([false, true], $this->closedAfter([$stream('sess_other'), ['connect' => true], ['refuse' => true], ['detach' => true]]), 'the stream of the page, and that of the script');
        self::assertSame([false, true], $this->closedAfter([$stream('sess_other'), $stream('sess_other'), ['connect' => true], ['refuse' => true], ['detach' => true]]), 'attached twice, it is one stream');
        self::assertSame([true], $this->closedAfter([$stream('sess_harness'), ['connect' => true], ['refuse' => true], ['detach' => true]], 'drain'), 'a page without a live stream has no need of it');

        self::assertSame([true, true, false], $this->closedAfter([['refuse' => true], $stream('sess_harness'), ['detach' => true]]), 'a live page has');
        self::assertSame([true, true, false], $this->closedAfter([['subscribe' => 'grid'], ['refuse' => true], $stream('sess_harness'), ['detach' => true]], 'drain'), 'and so has a feed');
        self::assertSame([true, true, false], $this->closedAfter([$stream('sess_other'), ['connect' => true], ['refuse' => true], $stream('sess_other', 'drain'), ['detach' => true]], 'drain'), 'a drain is no live stream');
        self::assertSame([true, false], $this->closedAfter([['refuse' => true], $stream('sess_harness', 'live&by=hand')]), 'left there, it is the one the page waited for');
    }

    /** The answer was only ever sent over that one stream, and every later answer of the page waited for its end. */
    #[Test]
    public function a_refused_drain_is_asked_for_again_and_the_next_answer_opens_one(): void
    {
        $once = [['dispatched' => true], ['connect' => true], ['close' => true], ['dispatched' => true], ['refuse' => true]];
        $seen = $this->pageSees([...$once, ['elapse' => 499]], null, 'drain');
        self::assertCount(2, $seen['streams']);
        self::assertSame([500], array_column($this->unavailable($seen), 'retryInMs'), 'while the form that asked is still held');

        $seen = $this->pageSees([...$once, ['elapse' => 500], ['connect' => true], ['close' => true], ['elapse' => 60000]], null, 'drain');
        self::assertCount(3, $seen['streams'], 'asked for once more, and it came');
        self::assertSame([], $seen['pendingTimeouts']);

        $seen = $this->pageSees([...$once, ['dispatched' => true], ['connect' => true], ['close' => true], ['elapse' => 60000]], null, 'drain');
        self::assertCount(3, $seen['streams'], 'the next answer did not wait, and brought the one before it');
        self::assertSame([], $seen['pendingTimeouts'], 'so nothing is asked for any more');

        $seen = $this->pageSees([['dispatched' => true], ['refuse' => true], ['dispatched' => true], ['elapse' => 500], ['close' => true], ['elapse' => 60000]], null, 'drain');
        self::assertCount(2, $seen['streams'], 'a wait that ends while the next one is open leaves it to that one');

        $seen = $this->pageSees([['dispatched' => true], ['refuse' => true], ['dispatched' => true], ['dispatched' => true], ['elapse' => 500], ['close' => true]], null, 'drain');
        self::assertSame([true, true, false], array_column($seen['streams'], 'closed'), 'and an answer that came while it was open is asked for when it ends');

        $seen = $this->pageSees([...$once, ['dispatched' => true], ['refuse' => true]], null, 'drain');
        self::assertSame([[500], [500]], [$seen['pendingTimeouts'], array_column($this->unavailable($seen), 'retryInMs')], 'one wait for both');

        $seen = $this->pageSees([['dispatched' => true], ['drop' => true], ['elapse' => 500]], null, 'drain');
        self::assertSame([true, false], array_column($seen['streams'], 'closed'), 'one that never reached the server');
    }

    #[Test]
    public function a_drain_refused_every_time_says_that_the_page_is_behind(): void
    {
        $steps = [['dispatched' => true], ['refuse' => true]];
        for ($i = 0; $i < 4; $i++) {
            $steps[] = ['elapse' => 30000];
            $steps[] = ['refuse' => true];
        }
        $seen = $this->pageSees([...$steps, ['elapse' => 900000]], null, 'drain');

        self::assertCount(5, $seen['streams'], 'the first and four more');
        self::assertSame([500, 2000, 8000, 30000, null], array_column($this->unavailable($seen), 'retryInMs'));
        self::assertFalse($this->unavailable($seen)[4]['retrying']);
        self::assertSame(
            ['This page stopped updating. Reload it to see the latest.'],
            array_values(array_filter(array_column($seen['heard'], 'message'))),
            'once, at the end',
        );

        $seen = $this->pageSees([...$steps, ['elapse' => 900000]], null, 'drain', words: ['stopped' => 'Сторінка перестала оновлюватися.']);
        self::assertSame(
            ['Сторінка перестала оновлюватися.'],
            array_values(array_filter(array_column($seen['heard'], 'message'))),
            'in the words the page gives',
        );

        $seen = $this->pageSees([...$steps, ['dispatched' => true], ['refuse' => true]], null, 'drain');
        self::assertCount(6, $seen['streams'], 'the next answer opens one all the same');
        self::assertSame([500], $seen['pendingTimeouts'], 'and waits as the first one did');
    }

    #[Test]
    public function a_refused_drain_takes_no_feed_with_it(): void
    {
        $seen = $this->pageSees([
            ['subscribe' => 'grid'],
            ['connect' => true],
            ['dispatched' => true],
            ['refuse' => true],
            ['elapse' => 500],
            ['connect' => true],
        ], null, 'drain');
        self::assertSame([true, false, false], array_column($seen['streams'], 'live'));
        self::assertSame([false, true, false], array_column($seen['streams'], 'closed'), 'the live stream stays');
        self::assertSame([['subscribed', false]], $seen['feeds']['grid']);
    }

    /** semitexa-twig.js asks for the deferred parts over HTTP when no stream brings them. */
    #[Test]
    public function the_first_drain_of_a_page_is_asked_for_again_only_for_an_answer(): void
    {
        $seen = $this->pageSees([['refuse' => true], ['elapse' => 900000]], 'req-abc', 'drain');
        self::assertSame([true], array_column($seen['streams'], 'deferred'));
        self::assertSame([], $this->unavailable($seen));

        $seen = $this->pageSees([['dispatched' => true], ['refuse' => true], ['elapse' => 500]], 'req-abc', 'drain');
        self::assertSame([true, false], array_column($seen['streams'], 'deferred'), 'the answer waited on it');
        self::assertSame([500], array_column($this->unavailable($seen), 'retryInMs'));
    }

    #[Test]
    public function a_shell_navigation_leaves_a_refused_drain_behind(): void
    {
        $seen = $this->pageSees([
            ['dispatched' => true], ['refuse' => true], ['swap' => 'sess_next'], ['elapse' => 900000],
            ['dispatched' => true], ['close' => true],
        ], null, 'drain');
        self::assertCount(2, $seen['streams'], 'the first one, and one for an answer of the next page');
        self::assertSame([], $seen['pendingTimeouts']);

        $seen = $this->pageSees([['dispatched' => true], ['refuse' => true], ['swap' => 'sess_next'], ['close' => true]], 'req-abc', 'drain');
        self::assertSame([true, true], array_column($seen['streams'], 'deferred'), 'the next page has no answer to ask for');
    }

    /** What a script of the application attached is its own to open again; without a session no feed can ride it. */
    #[Test]
    public function a_stream_attached_by_hand_is_not_opened_again(): void
    {
        foreach (['live' => 'sess_harness', 'drain' => 'sess_other'] as $mode => $session) {
            $seen = $this->pageSees([['connect' => true], ['attach' => '/__semitexa_kiss?session_id=' . $session . '&mode=drain'], ['refuse' => true], ['elapse' => 900000]], 'req-abc', $mode);
            self::assertSame([[true, false], [false, true]], array_map(static fn (array $s): array => [$s['deferred'], $s['closed']], $seen['streams']), $mode);
            self::assertSame([], $this->unavailable($seen), $mode);
        }

        $seen = $this->pageSees([['subscribe' => 'grid'], ['connect' => true], ['attach' => '/__semitexa_kiss?mode=live'], ['refuse' => true]]);
        self::assertSame([['subscribed', false], ['unavailable', false]], $seen['feeds']['grid']);
    }

    #[Test]
    public function a_shell_navigation_cancels_the_old_page_retry(): void
    {
        $seen = $this->pageSees([
            ['subscribe' => 'grid'],
            ['refuse' => true],
            ['swap' => true],
            ['elapse' => 1],
        ]);
        self::assertSame([], $seen['pendingTimeouts'], 'the old page\'s wait is cleared with its streams');
    }

    /** The address of the stream has no language of its own: a feed of a page at /uk/... sent its rows in the site's default one. */
    #[Test]
    public function every_stream_of_a_page_names_the_language_of_that_page(): void
    {
        $seen = $this->pageSees([
            ['subscribe' => 'grid'],
            ['refuse' => true],
            ['elapse' => 30000],
            ['connect' => true],
            ['swap' => 'sess_english', 'locale' => 'en'],
        ], 'req-abc', locale: 'uk');
        self::assertSame(['uk', 'uk', 'en'], $seen['languages'], 'the first with the deferred parts, the one after the wait, and the next page\'s');

        $seen = $this->pageSees([['subscribe' => 'grid'], ['dispatched' => true]], null, 'drain', 'uk');
        self::assertSame(['uk', 'uk'], $seen['languages'], 'the live one a feed needs on a drain page, and a drain');

        $seen = $this->pageSees([['subscribe' => 'grid']], locale: 'uk&mode=drain');
        self::assertSame(['uk&mode=drain'], $seen['languages'], 'it stays one value');
        self::assertSame([true], array_column($seen['streams'], 'live'));

        self::assertSame([null], $this->pageSees([['subscribe' => 'grid']])['languages'], 'a page that names none');
    }

    /**
     * @param array{heard: list<array{type: string, retrying: ?bool, attempts: ?int, retryInMs: ?int, message: ?string}>} $seen
     * @return list<array{type: string, retrying: ?bool, attempts: ?int, retryInMs: ?int, message: ?string}>
     */
    private function unavailable(array $seen): array
    {
        return array_values(array_filter($seen['heard'], static fn (array $e): bool => $e['type'] === 'semitexa:ui-sse:unavailable'));
    }

    /**
     * @param list<array<string, mixed>> $steps
     * @return list<bool> of each stream, half a minute after the last step
     */
    private function closedAfter(array $steps, string $mode = 'live'): array
    {
        return array_column($this->pageSees([...$steps, ['elapse' => 30000]], null, $mode)['streams'], 'closed');
    }

    /**
     * @param list<array<string, mixed>> $steps
     * @param array<string, string> $words what the page gives its scripts in its language
     * @return array{streams: list<array{kiss: bool, live: bool, deferred: bool, closed: bool}>, languages: list<?string>, places: list<?string>, feeds: array<string, list<list<mixed>>>, rows: array<string, list<list<string>>>, hugs: list<array{op: string, feed: string, id: string}>, heard: list<array{type: string, retrying: ?bool, attempts: ?int, retryInMs: ?int, message: ?string}>, pendingTimeouts: list<int>}
     */
    private function pageSees(array $steps, ?string $deferredRequestId = null, string $mode = 'live', ?string $locale = null, array $words = []): array
    {
        // No skip: node is part of the image the framework runs in.
        $node = trim((string) @shell_exec('command -v node 2>/dev/null'));
        self::assertNotSame('', $node, 'node is required to run event-runtime.js; the framework image ships it.');

        $process = proc_open([$node, self::HARNESS], [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes);
        self::assertIsResource($process, 'could not start node');
        fwrite($pipes[0], json_encode(['runtime' => self::RUNTIME, 'core' => dirname(self::RUNTIME) . '/ui-core.js', 'steps' => $steps] + ($words !== [] ? ['words' => $words] : []) + ($deferredRequestId !== null ? ['deferred' => $deferredRequestId] : []) + ($locale !== null ? ['locale' => $locale] : []) + ['mode' => $mode], \JSON_THROW_ON_ERROR));
        fclose($pipes[0]);
        $stdout = (string) stream_get_contents($pipes[1]);
        $stderr = (string) stream_get_contents($pipes[2]);
        fclose($pipes[1]);
        fclose($pipes[2]);
        $exit = proc_close($process);

        $seen = json_decode($stdout, true);
        self::assertTrue($exit === 0 && is_array($seen), "the runtime harness failed (exit {$exit}).\nstdout: {$stdout}\nstderr: {$stderr}");

        // json_decode drops keys a frame did not carry; read them as null.
        $seen['heard'] = array_map(
            static fn (mixed $event): array => (array) $event + ['retrying' => null, 'attempts' => null, 'retryInMs' => null, 'message' => null],
            is_array($seen['heard']) ? $seen['heard'] : [],
        );

        /** @var array{streams: list<array{kiss: bool, live: bool, deferred: bool, closed: bool}>, languages: list<?string>, places: list<?string>, feeds: array<string, list<list<mixed>>>, rows: array<string, list<list<string>>>, hugs: list<array{op: string, feed: string, id: string}>, heard: list<array{type: string, retrying: ?bool, attempts: ?int, retryInMs: ?int, message: ?string}>, pendingTimeouts: list<int>} $seen */
        return $seen;
    }
}
