const { closeSync, constants, fstatSync, lstatSync, openSync } = require('node:fs');
const { join } = require('node:path');

function pinResource(directory, database) {
  const files = [];
  function close() {
    while (files.length) closeSync(files.pop().fd);
  }
  function pin(path, folder) {
    const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
    const file = { path, fd: openSync(path, flags | (folder ? constants.O_DIRECTORY : 0)) };
    files.push(file);
    file.stat = fstatSync(file.fd, { bigint: true });
    return file.stat;
  }
  try {
    const owner = BigInt(process.getuid());
    const folder = pin(directory, true);
    if (!folder.isDirectory() || folder.uid !== owner || (folder.mode & 0o077n) !== 0n)
      throw Error('Select a private resource directory owned by this user.');
    const file = pin(join(directory, database), false);
    if (!file.isFile() || file.uid !== owner || file.nlink !== 1n)
      throw Error('Select a resource database owned by this user.');
  } catch (error) {
    close();
    throw error;
  }
  return {
    close,
    check() {
      for (const { path, stat } of files) {
        const named = lstatSync(path, { bigint: true });
        if (named.dev !== stat.dev || named.ino !== stat.ino)
          throw Error('The selected resource was replaced. Select it again.');
      }
    },
  };
}

function bindResource(value, pin, label) {
  function close() {
    if (!pin) return;
    try {
      value.close();
    } finally {
      pin.close();
      pin = undefined;
    }
  }
  return {
    current() {
      if (pin) {
        try {
          pin.check();
          return value;
        } catch {
          close();
        }
      }
      throw Error('The selected ' + label + ' was replaced. Select it again.');
    },
    close,
  };
}

exports.bindCreatedResource = function bindCreatedResource(directory, database, value, label) {
  try {
    return bindResource(value, pinResource(directory, database), label);
  } catch (error) {
    value.close();
    throw error;
  }
};

exports.openSelection = function openSelection(directory, database, open, isBusy, label) {
  let pin = pinResource(directory, database);
  function close() {
    pin?.close();
    pin = undefined;
  }
  function attempt(initial = false) {
    if (!pin) return;
    let value;
    try {
      pin.check();
      value = open(directory);
      pin.check();
      const selected = bindResource(value, pin, label);
      pin = undefined;
      return selected;
    } catch (error) {
      value?.close();
      if (isBusy(error)) return;
      close();
      if (initial) throw error;
    }
  }
  const value = attempt(true);
  return value
    ? { value }
    : {
        pending: {
          load: () => attempt(),
          close,
          get state() {
            return pin ? 'busy' : 'unavailable';
          },
        },
      };
};
