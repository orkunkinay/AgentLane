import { lockContainerLease, verifiedContainer } from './container-lease.js';
import {
  destroyContainerLease,
  issueContainerLease,
  ptyLeaseFormat,
  publishedContainerGrant,
} from './container-lease-preparation.js';

export async function createPtyLease(path, pty) {
  const generation = pty.attention.pauseGeneration();
  pty.attention.requireAdmissionFence(generation);
  return issueContainerLease(path, ptyLeaseFormat, {
    image: pty.image,
    socket: pty.socketPath,
    open: async (preparation) => {
      await pty.open({}, { ...preparation, generation });
      return pty.session.id;
    },
    close: () => pty.close(),
    beforePublish: () => pty.attention.requireAdmissionFence(generation),
    afterPublish: () => pty.detach(),
  });
}

export async function recoverPtyLease(path, pty, generation = pty.attention.pauseGeneration()) {
  pty.attention.requireAdmissionFence(generation);
  const db = lockContainerLease(path, false);
  try {
    const record = publishedContainerGrant(db, ptyLeaseFormat, {
      image: pty.image,
      socket: pty.socketPath,
    });
    const { id, paused } = await verifiedContainer(pty.engine, record, ptyLeaseFormat.label);
    if (paused) throw Error('Leased PTY container is paused.');
    await pty.recover(id, generation);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function destroyPtyLease(path, pty) {
  return destroyContainerLease(path, ptyLeaseFormat, {
    engine: pty.engine,
    image: pty.image,
    socket: pty.socketPath,
  });
}
