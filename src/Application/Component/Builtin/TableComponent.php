<?php

declare(strict_types=1);

namespace Semitexa\PlatformUi\Application\Component\Builtin;

use Semitexa\Ssr\Attribute\AsComponent;
use Semitexa\PlatformUi\Attribute\UiSlot;
use Semitexa\PlatformUi\Attribute\AsUiContract;
use Semitexa\PlatformUi\Domain\Model\Contract\UiExample;
use Semitexa\PlatformUi\Domain\Model\Contract\UiProp;
use Semitexa\PlatformUi\Domain\Model\Contract\UiPropType;

/**
 * platform.table — a data-driven table.
 *
 * The caller declares `columns` and `rows`; the template renders a semantic
 * `<table>` with a `<thead>` from the columns and a `<tbody>` from the rows
 * (each cell read by the column's `key`). Column `align` maps to a
 * `ui-align` attribute for text alignment.
 *
 * Props:
 *   - columns — list of { key: string, label?: string, align?: 'start'|'center'|'end', pin?: 'start'|'end'|'none' }.
 *   - rows    — list of associative arrays keyed by column key.
 *   - caption — optional <caption> text.
 * Slots:
 *   - toolbar — optional controls rendered above the table (search, filters).
 *   - empty   — shown in place of rows when `rows` is empty.
 *
 * A table wider than its place scrolls sideways between its pinned columns (css/pinned-columns.css):
 * the first one, and the one keyed `actions`. A first column keyed `select`, the checkboxes, stays with
 * the one after it. `pin` on a column says otherwise. On a phone only the first one stays.
 *
 * Styling: css/components.css, `[ui-component="table"]`.
 */
#[AsComponent(
    name: 'platform.table',
    template: '@platform-ui/components/runtime/table.html.twig',
    cacheable: true,
)]
#[UiSlot(name: 'toolbar', description: 'Optional controls rendered above the table (search, filters, actions).')]
#[UiSlot(name: 'empty', description: 'Empty-state content shown when there are no rows.')]
#[AsUiContract(
    summary: 'Display rows of structured data with aligned columns.',
    props: [
        new UiProp('columns', UiPropType::Array, default: [], items: new UiProp('column', UiPropType::Object, properties: [new UiProp('key', required: true), new UiProp('label', nullable: true), new UiProp('align', nullable: true, values: ['start', 'center', 'end']), new UiProp('pin', nullable: true, values: ['start', 'end', 'none'], description: 'Where the column stays when the table scrolls sideways. Unset: the first column and the one keyed actions stay, the others do not. At most four stay at the start, counted from it with the checkboxes, and three at the end, counted from it with the actions; the rest scroll away.')])),
        new UiProp('rows', UiPropType::Array, default: [], items: new UiProp('row', UiPropType::Object), description: 'Each row is keyed by column key; values render as escaped text.'),
        new UiProp('caption', nullable: true, description: 'Also names the scroll region for assistive tech.'),
        new UiProp('density', nullable: true, values: ['compact', 'comfortable']),
        new UiProp('striped', UiPropType::Boolean, default: false),
        new UiProp('hover', UiPropType::Boolean, default: true),
        new UiProp('variant', nullable: true, values: ['plain'], description: 'plain drops the frame.'),
    ],
    examples: [
        new UiExample('customers', 'Customers', ['caption' => 'Customers', 'columns' => [['key' => 'name', 'label' => 'Name'], ['key' => 'email', 'label' => 'Email'], ['key' => 'status', 'label' => 'Status'], ['key' => 'total', 'label' => 'Total', 'align' => 'end']], 'rows' => [['name' => 'Jane Doe', 'email' => 'jane@acme.io', 'status' => 'Active', 'total' => '$1,200.00'], ['name' => 'John Roe', 'email' => 'john@acme.io', 'status' => 'Invited', 'total' => '$0.00'], ['name' => 'Ann Lee', 'email' => 'ann@acme.io', 'status' => 'Suspended', 'total' => '$310.50']]]),
        new UiExample('compact-striped', 'Compact, striped', ['caption' => 'Customers', 'density' => 'compact', 'striped' => true, 'columns' => [['key' => 'name', 'label' => 'Name'], ['key' => 'email', 'label' => 'Email'], ['key' => 'status', 'label' => 'Status'], ['key' => 'total', 'label' => 'Total', 'align' => 'end']], 'rows' => [['name' => 'Jane Doe', 'email' => 'jane@acme.io', 'status' => 'Active', 'total' => '$1,200.00'], ['name' => 'John Roe', 'email' => 'john@acme.io', 'status' => 'Invited', 'total' => '$0.00'], ['name' => 'Ann Lee', 'email' => 'ann@acme.io', 'status' => 'Suspended', 'total' => '$310.50']]]),
        new UiExample('wide', 'Wider than its place', ['caption' => 'Accounts', 'striped' => true], template: '@platform-ui/examples/table-wide.html.twig'),
        new UiExample('pinned', 'Columns that say where they stay', ['caption' => 'Invoices', 'columns' => [['key' => 'line', 'label' => 'No.', 'align' => 'end', 'pin' => 'none'], ['key' => 'number', 'label' => 'Invoice', 'pin' => 'start'], ['key' => 'customer', 'label' => 'Customer'], ['key' => 'address', 'label' => 'Billing address'], ['key' => 'issued', 'label' => 'Issued'], ['key' => 'due', 'label' => 'Due'], ['key' => 'method', 'label' => 'Paid by'], ['key' => 'status', 'label' => 'Status'], ['key' => 'total', 'label' => 'Total', 'align' => 'end', 'pin' => 'end']], 'rows' => [['line' => '1', 'number' => 'INV-2041', 'customer' => 'Acme Industries', 'address' => '14 Harbour Street, Singapore 049315', 'issued' => '4 Jan 2027', 'due' => '18 Jan 2027', 'method' => 'Bank transfer', 'status' => 'Sent', 'total' => '$1,200.00'], ['line' => '2', 'number' => 'INV-2040', 'customer' => 'Northern Lights Logistics', 'address' => '7 Saksahanskoho Street, Kyiv 01033', 'issued' => '2 Jan 2027', 'due' => '16 Jan 2027', 'method' => 'Card', 'status' => 'Paid', 'total' => '$18,600.00']]]),
        new UiExample('empty', 'Empty', ['caption' => 'Invoices', 'columns' => [['key' => 'number', 'label' => 'Number'], ['key' => 'amount', 'label' => 'Amount', 'align' => 'end']], 'rows' => []], ['empty' => 'No invoices yet.']),
    ],
    previewSafe: true,
    // A Workbench preview, not yet a block an AI-composed screen may use.
    agent: false,
)]
final class TableComponent
{
}
