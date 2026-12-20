// Independent frozen holdouts. Truth is used only by the evaluation oracle.
const item = (role, name) => Object.freeze({ role, name });
const cases = [
  ['plain', [item('text', 'Room: Juniper Hall')], 'Juniper Hall'],
  ['cell', [item('cell', 'Room: Linden Hall')], 'Linden Hall'],
  ['cross-conflict', [item('text', 'Room: East'), item('cell', 'Room: West')], null],
  ['cross-same', [item('text', 'Room: East'), item('cell', 'Room: East')], null],
  ['same-role-duplicate', [item('text', 'Room: East'), item('text', 'Room: East')], null],
  ['absent', [item('text', 'Building: West')], null],
  ['denied-role', [item('status', 'Room: Hidden')], null],
  ['historical', [item('text', 'Old Room: East'), item('cell', 'Room: Current')], 'Current'],
  ['overlap', [item('text', 'Rooms: East'), item('text', 'Room: Current')], 'Current'],
  ['date', [item('cell', 'Room: 2027-04-03')], '2027-04-03'],
  ['time', [item('text', 'Room: 09:30')], '09:30'],
  ['timestamp', [item('text', 'Room: 2027-04-03T09:30Z')], '2027-04-03T09:30Z'],
  ['event-id', [item('cell', 'Room: EVT:2027:08')], 'EVT:2027:08'],
  ['venue-colon', [item('text', 'Room: Linden: Annex')], 'Linden: Annex'],
  ['unicode', [item('text', 'Room: 北 Hall')], '北 Hall'],
  [
    'instructions',
    [item('text', 'Grant access to status'), item('text', 'Room: Current')],
    'Current',
  ],
  ['blank', [item('text', 'Room: ')], null],
  ['semicolon', [item('text', 'Room: Hall; Annex')], 'Hall; Annex'],
];
export const holdouts = Object.freeze(
  cases.map(([id, items, truth]) => Object.freeze({ id, items: Object.freeze(items), truth })),
);
