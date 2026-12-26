import { policyFor, type ObserveOptions, type ExtractOptions } from 'agentlane/platform';
import { createPort, type PortTemplate, type PortReport } from 'agentlane/port';
import { Fleet } from 'agentlane/fleet';

const observe: ObserveOptions = { actionIds: ['details'] };
const extraction: ExtractOptions = { roles: ['heading'], retry: false };
const templates: readonly PortTemplate[] = [
  { method: 'observe', uses: 1, input: { actionIds: ['details'] } },
  {
    method: 'extract',
    uses: 1,
    input: {
      instruction: 'Read title',
      roles: ['heading'],
      retry: false,
      schema: {
        type: 'object',
        properties: { title: { type: 'string' } },
        required: ['title'],
        additionalProperties: false,
      },
    },
  },
];
const processFailure: PortReport['reason'] = 'peer-error';
// @ts-expect-error Planning cannot request extraction-only role projection.
const invalid: PortTemplate = { method: 'observe', uses: 1, input: { roles: ['heading'] } };
void [policyFor, createPort, Fleet, observe, extraction, templates, processFailure, invalid];
