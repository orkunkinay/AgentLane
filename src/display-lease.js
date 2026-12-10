import { lockContainerLease, verifiedContainer } from './container-lease.js';
import {
  destroyContainerLease,
  displayLeaseFormat,
  issueContainerLease,
  publishedContainerGrant,
} from './container-lease-preparation.js';
import { VirtualDisplay } from './virtual-display.js';

export async function issueDisplay(path, engine, image, socket) {
  const display = new VirtualDisplay(engine, image);
  return issueContainerLease(path, displayLeaseFormat, {
    image,
    socket,
    open: async (preparation) => {
      await display.open(preparation);
      return display.name;
    },
    close: () => display.close(),
  });
}

export async function attachDisplay(path, display, socket) {
  if (display.name) throw Error('This connection already owns a display.');
  const db = lockContainerLease(path, false);
  try {
    const record = publishedContainerGrant(db, displayLeaseFormat, {
      image: display.image,
      socket,
    });
    const { id, paused } = await verifiedContainer(
      display.engine,
      record,
      displayLeaseFormat.label,
    );
    display.name = id;
    display.paused = paused;
    display.frame = null;
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function destroyDisplay(path, engine, image, socket) {
  return destroyContainerLease(path, displayLeaseFormat, { engine, image, socket });
}
