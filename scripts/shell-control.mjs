import { ShellQueue } from '../src/shell-queue.js';
const [directory, socket, image, action, id, value] = process.argv.slice(2);
if (
  !directory ||
  !socket ||
  !image ||
  !['list', 'status', 'pause', 'resume', 'cancel', 'priority'].includes(action)
)
  throw Error(
    'Supply queue directory, socket, image ID and list|status|pause|resume|cancel|priority [job ID] [priority].',
  );
const queue = new ShellQueue(directory, socket, image);
try {
  const result =
    action === 'list'
      ? queue.list()
      : action === 'status'
        ? queue.status(id)
        : queue.control(id, action, Number(value));
  console.log(JSON.stringify(result, null, 2));
} finally {
  queue.close();
}
