import { attentionControl } from '../src/attention-control.js';
console.log(
  attentionControl(process.argv[2]) ? 'Background dispatch paused' : 'Background dispatch enabled',
);
