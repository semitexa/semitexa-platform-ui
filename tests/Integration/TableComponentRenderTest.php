<?php

declare(strict_types=1);

namespace Semitexa\PlatformUi\Tests\Integration;

use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\Attributes\Test;
use PHPUnit\Framework\TestCase;
use Semitexa\PlatformUi\Application\Component\Builtin\TableComponent;
use Semitexa\PlatformUi\Application\Service\Component\UiComponentMetadataFactory;
use Semitexa\PlatformUi\Application\Service\Component\UiComponentRegistry;
use Twig\Environment as TwigEnvironment;
use Twig\Loader\FilesystemLoader;
use Twig\Markup;
use Twig\TwigFunction;

final class TableComponentRenderTest extends TestCase
{
    private TwigEnvironment $twig;

    /** @var list<string> the assets the template asked for */
    private array $required = [];

    protected function setUp(): void
    {
        UiComponentRegistry::reset();
        UiComponentRegistry::register(
            (new UiComponentMetadataFactory())->fromClass(TableComponent::class),
        );

        $loader = new FilesystemLoader();
        $loader->addPath(\dirname(__DIR__, 2) . '/resources/twig', 'platform-ui');
        $this->twig = new TwigEnvironment($loader, [
            'cache' => false,
            'strict_variables' => false,
            'autoescape' => 'html',
        ]);
        $this->twig->addFunction(new TwigFunction('asset_require', function (string $key): string {
            $this->required[] = $key;

            return '';
        }));
        $this->twig->addFunction(new TwigFunction(
            'slot',
            static function (array $context, string $name): Markup {
                $slots = $context['_slots'] ?? [];
                $value = is_array($slots) ? ($slots[$name] ?? null) : null;
                return new Markup($value === null ? '' : (string) $value, 'UTF-8');
            },
            ['needs_context' => true, 'is_safe' => ['html']],
        ));
    }

    protected function tearDown(): void
    {
        UiComponentRegistry::reset();
    }

    /**
     * @param array<string, mixed> $props
     * @param array<string, mixed> $slots
     */
    private function render(array $props = [], array $slots = []): string
    {
        return $this->twig->render(
            '@platform-ui/components/runtime/table.html.twig',
            array_merge($props, [
                '_component' => ['name' => 'platform.table', 'class' => TableComponent::class],
                '_slots' => $slots,
            ]),
        );
    }

    /**
     * @return array<string, mixed>
     */
    private function sampleProps(): array
    {
        return [
            'columns' => [
                ['key' => 'name', 'label' => 'Name'],
                ['key' => 'total', 'label' => 'Total', 'align' => 'end'],
            ],
            'rows' => [
                ['name' => 'Alice', 'total' => '12'],
                ['name' => 'Bob', 'total' => '7'],
            ],
        ];
    }

    #[Test]
    public function registers_toolbar_and_empty_slots(): void
    {
        $meta = UiComponentRegistry::get('platform.table');
        self::assertNotNull($meta);
        $slots = array_keys($meta->slots);
        sort($slots);
        self::assertSame(['empty', 'toolbar'], $slots);
    }

    #[Test]
    public function renders_headers_from_columns_and_cells_by_key(): void
    {
        $html = $this->render($this->sampleProps());

        self::assertStringContainsString('data-ui-component="platform.table"', $html);
        self::assertStringContainsString('<th scope="col" ui-pin="start-1"><div ui-pin-box>Name</div></th>', $html);
        self::assertStringContainsString('<th scope="col" ui-align="end">Total</th>', $html);
        self::assertStringContainsString('<td ui-pin="start-1"><div ui-pin-box>Alice</div></td>', $html);
        self::assertStringContainsString('<td ui-align="end">12</td>', $html);
        self::assertStringContainsString('<td ui-pin="start-1"><div ui-pin-box>Bob</div></td>', $html);
    }

    #[Test]
    public function header_falls_back_to_key_when_no_label(): void
    {
        $html = $this->render([
            'columns' => [['key' => 'sku']],
            'rows' => [['sku' => 'X-1']],
        ]);
        self::assertStringContainsString('<th scope="col">sku</th>', $html);
    }

    #[Test]
    public function caption_renders_when_provided(): void
    {
        $html = $this->render($this->sampleProps() + ['caption' => 'Q1 totals']);
        self::assertStringContainsString('<caption>Q1 totals</caption>', $html);
    }

    #[Test]
    public function empty_slot_shows_when_no_rows_and_spans_all_columns(): void
    {
        $html = $this->render(
            ['columns' => [['key' => 'a', 'label' => 'A'], ['key' => 'b', 'label' => 'B']], 'rows' => []],
            ['empty' => '<em data-test="none">Nothing here</em>'],
        );

        self::assertStringContainsString('ui-table="empty" colspan="2"', $html);
        self::assertStringContainsString('data-test="none"', $html);
    }

    #[Test]
    public function missing_cell_value_renders_empty_not_error(): void
    {
        $html = $this->render([
            'columns' => [['key' => 'a', 'label' => 'A'], ['key' => 'missing', 'label' => 'M']],
            'rows' => [['a' => 'x']],
        ]);
        self::assertStringContainsString('<div ui-pin-box>x</div></td>', $html);
        self::assertStringContainsString('<td></td>', $html);
    }

    #[Test]
    public function numeric_zero_cell_value_is_not_suppressed(): void
    {
        // Regression: Twig's `default` filter treats 0 as empty; the runtime
        // uses `?? ''` so a genuine zero renders.
        $html = $this->render([
            'columns' => [['key' => 'count', 'label' => 'Count']],
            'rows' => [['count' => 0]],
        ]);
        self::assertStringContainsString('<td>0</td>', $html);
    }

    #[Test]
    public function toolbar_slot_renders_above_the_table(): void
    {
        $html = $this->render(
            $this->sampleProps(),
            ['toolbar' => '<input data-test="search">'],
        );
        $toolbar = strpos($html, 'data-test="search"');
        $table = strpos($html, '<table');
        self::assertNotFalse($toolbar);
        self::assertNotFalse($table);
        self::assertLessThan($table, $toolbar, 'toolbar renders before the table');
    }

    /**
     * @param list<array<string, mixed>> $columns
     * @param list<string>               $pins    the `ui-pin` of each column, '' for none
     */
    #[Test]
    #[DataProvider('pinnedColumns')]
    public function the_first_column_and_the_actions_stay_unless_a_column_says_otherwise(array $columns, array $pins, string $box): void
    {
        $html = $this->render(['columns' => $columns, 'rows' => [array_fill_keys(array_column($columns, 'key'), 'x')]]);

        $table = new \DOMDocument();
        $table->loadHTML($html, \LIBXML_NOERROR);
        $xpath = new \DOMXPath($table);
        $pinsOf = static fn (string $cells): array => array_map(
            static fn (\DOMNode $cell): string => $cell instanceof \DOMElement ? $cell->getAttribute('ui-pin') : '',
            iterator_to_array($xpath->query($cells) ?: [], false),
        );
        self::assertSame($pins, $pinsOf('//thead/tr/th'));
        self::assertSame($pins, $pinsOf('//tbody/tr/td'), 'a cell is pinned as its column');
        self::assertCount(2 * count(array_filter($pins)), $xpath->query('//*[@ui-pin]/div[@ui-pin-box]') ?: [], 'what a pinned cell holds is in its box');

        $scroll = $xpath->query('//div[@ui-table="scroll"]')?->item(0);
        self::assertInstanceOf(\DOMElement::class, $scroll);
        self::assertTrue($scroll->hasAttribute('ui-pins'), 'said with nothing to pin too: a live update may bring the columns');
        self::assertSame($box, $scroll->getAttribute('ui-pins'));
        self::assertSame(['platform-ui:js:pinned-columns'], $this->required);
    }

    /** @return iterable<string, array{list<array<string, mixed>>, list<string>, string}> */
    public static function pinnedColumns(): iterable
    {
        $columns = static fn (string ...$said): array => array_map(
            static fn (string $one): array => array_combine(['key', 'pin'], explode(':', $one) + [1 => null]),
            array_values($said),
        );

        yield 'the first, and no last one without actions' => [$columns('name', 'city', 'total'), ['start-1', '', ''], ''];
        yield 'the first and the actions' => [$columns('name', 'city', 'actions'), ['start-1', '', 'end-1'], ''];
        yield 'the checkboxes with the first' => [$columns('select', 'name', 'city', 'actions'), ['start-1', 'start-2', '', 'end-1'], 'select'];
        yield 'each where it says' => [$columns('no:none', 'name:start', 'city', 'status:end', 'total:end'), ['', 'start-1', '', 'end-2', 'end-1'], ''];
        yield 'another one joins the first' => [$columns('name', 'city:start', 'total'), ['start-1', 'start-2', ''], ''];
        yield 'the first does not stay, and nobody takes its place' => [$columns('name:none', 'city', 'actions'), ['', '', 'end-1'], ''];
        yield 'the checkboxes do not stay alone' => [$columns('select', 'name:none', 'city', 'actions'), ['', '', '', 'end-1'], ''];
        yield 'the checkboxes with the one that stays instead of the first' => [$columns('select', 'id:none', 'name:start', 'city'), ['start-1', '', 'start-2', ''], 'select'];
        yield 'the actions scroll away' => [$columns('name', 'city', 'actions:none'), ['start-1', '', ''], ''];
        yield 'the checkboxes scroll away, and the first stays' => [$columns('select:none', 'name', 'city', 'actions'), ['', 'start-1', '', 'end-1'], ''];
        yield 'the checkboxes told to stay, as they do' => [$columns('select:start', 'name', 'city'), ['start-1', 'start-2', ''], 'select'];
        yield 'nothing stays' => [$columns('name:none', 'city'), ['', ''], ''];
        yield 'the only column' => [$columns('name'), [''], ''];
        yield 'no column yet' => [[], [], ''];
    }

    /** The Workbench shows its source to copy, and where it is copied to nobody gives it `props`. */
    #[Test]
    public function the_wide_example_works_where_it_is_copied_to(): void
    {
        $given = [];
        $this->twig->addFunction(new TwigFunction('icon', static fn (): string => ''));
        $this->twig->addFunction(new TwigFunction('component', static function (string $name, array $props) use (&$given): string {
            $given[$name] = $props;

            return '';
        }));

        $this->twig->render('@platform-ui/examples/table-wide.html.twig');

        self::assertSame(['columns', 'rows'], array_keys($given['platform.table'] ?? []));
        self::assertSame(4, \count($given['platform.table']['rows']));
    }
}
