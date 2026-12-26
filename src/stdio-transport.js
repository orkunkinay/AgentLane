import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { CoordinationError } from '../extension/errors.js';

export function exactFields(shape) {
  // Dropping misspelled fields can turn an intended hover into a click, or
  // an attachment into typing. Keep unknown field names out of diagnostics.
  return z.strictObject(shape, {
    error: (issue) =>
      issue.code === 'unrecognized_keys'
        ? 'Unexpected argument. Use only the fields in the tool schema. Request not dispatched.'
        : undefined,
  });
}

// These tools publish one flat MCP schema. Accept exactly the fields for
// the chosen frame action before the adapter can consume the observation.
export function frameInputFields(shape, byAction, message) {
  return exactFields(shape).refine(
    ({ action, frame, ...fields }) => {
      const required = byAction[action];
      return (
        required.length === Object.keys(fields).length &&
        required.every((key) => fields[key] !== undefined)
      );
    },
    { message },
  );
}

export function coordinationFailure(error) {
  if (!(error instanceof CoordinationError)) throw error;
  return {
    isError: true,
    content: [{ type: 'text', text: error.message }],
    structuredContent: error.details,
  };
}

export class ProcessStdioTransport extends StdioServerTransport {
  #output;
  #stop;
  #closed = false;
  #outputFailed = false;
  #writes = new Set();

  constructor(stop, input = process.stdin, output = process.stdout) {
    super(input, output);
    this.#output = output;
    this.#stop = stop;
  }

  async start() {
    await super.start();
    this.#output.on('error', this.#failOutput);
    this.#output.once('close', () => {
      this.#failOutput();
      this.#output.off('error', this.#failOutput);
    });
  }

  #failOutput = (error) => {
    if (this.#closed || this.#outputFailed) return;
    this.#outputFailed = true;
    this.#rejectWrites(error ?? Error('The MCP response stream closed.'));
    if (error && error.code !== 'EPIPE' && error.code !== 'ERR_STREAM_DESTROYED')
      console.error('The MCP response stream failed.', error);
    Promise.resolve()
      .then(this.#stop)
      .catch((failure) =>
        console.error('Could not close the MCP connection after output failed.', failure),
      );
  };

  #rejectWrites(error) {
    for (const finish of this.#writes) finish(error);
  }

  async send(message) {
    if (this.#closed || this.#outputFailed) throw Error('The MCP response stream is closed.');
    const json = JSON.stringify(message) + '\n';
    // A write callback settles on both success and failure. A broken pipe never drains.
    await new Promise((resolve, reject) => {
      const finish = (error) => {
        if (!this.#writes.delete(finish)) return;
        if (error) reject(error);
        else resolve();
      };
      this.#writes.add(finish);
      try {
        this.#output.write(json, (error) => {
          if (error) this.#failOutput(error);
          finish(error);
        });
      } catch (error) {
        this.#failOutput(error);
      }
    });
  }

  async close() {
    if (this.#closed) return;
    this.#closed = true;
    this.#rejectWrites(Error('The MCP connection closed before the response was written.'));
    // Leave the error listener in place while outstanding writes complete.
    await super.close();
  }
}
