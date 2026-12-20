import type { ActionProposal, BrowserSession } from 'agentlane/platform';
import type { PortTemplate } from 'agentlane/port';

declare const session: BrowserSession;
declare const proposal: ActionProposal;
const returning = [
  { name: 'price', type: 'number', role: 'heading', prefix: 'Price' },
  { name: 'label', type: 'string', role: 'text', required: false },
] as const;
const receipt = await session.execute(proposal, { returning });
if (receipt.returned) {
  const price: number = receipt.returned.price;
  const label: string | null = receipt.returned.label;
  // @ts-expect-error Fields are immutable.
  receipt.returned.price = 3;
  // @ts-expect-error No undeclared field.
  receipt.returned.details;
}
const plain = await session.execute('show');
// @ts-expect-error A plain action cannot export fields.
plain.returned;
const template: PortTemplate = {
  method: 'execute',
  input: { id: 'show', returning },
  uses: 1,
};
