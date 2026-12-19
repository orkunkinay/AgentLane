// Packaged isolated-world functions. Arguments are data and never executable source.
export function attachText(x, y, origin, name, body, binary) {
  if (location.origin !== origin) return false;
  // Kept inside the packaged function because it is serialized in isolation.
  const visible = (element) => {
    if (!element?.isConnected || element.getRootNode() !== document) return false;
    let depth = 0;
    for (let node = element; node; node = node.parentElement) {
      if (++depth > 128 || node.matches('[hidden], [inert], [aria-hidden=true]')) return false;
      const style = getComputedStyle(node);
      if (
        style.display === 'none' ||
        style.visibility !== 'visible' ||
        Number(style.opacity) === 0 ||
        style.contentVisibility === 'hidden' ||
        style.filter !== 'none' ||
        style.clipPath !== 'none' ||
        style.maskImage !== 'none'
      )
        return false;
    }
    const rect = element.getBoundingClientRect();
    return (
      Number.isFinite(x) &&
      Number.isFinite(y) &&
      x >= 0 &&
      y >= 0 &&
      x < innerWidth &&
      y < innerHeight &&
      rect.width > 0 &&
      rect.height > 0 &&
      x >= rect.left &&
      x < rect.right &&
      y >= rect.top &&
      y < rect.bottom
    );
  };
  const input = document.elementFromPoint(x, y);
  if (
    !(input instanceof HTMLInputElement) ||
    input.type !== 'file' ||
    input.matches(':disabled') ||
    input.webkitdirectory ||
    !visible(input)
  )
    return false;
  const transfer = new DataTransfer();
  let bytes = body;
  if (binary) {
    const decoded = atob(body);
    if (decoded.length > 65536 || btoa(decoded) !== body) return false;
    bytes = Uint8Array.from(decoded, (ch) => ch.charCodeAt(0));
  }
  transfer.items.add(
    new File([bytes], name, { type: binary ? 'application/octet-stream' : 'text/plain' }),
  );
  if (
    location.origin !== origin ||
    document.elementFromPoint(x, y) !== input ||
    input.matches(':disabled') ||
    input.webkitdirectory ||
    !visible(input)
  )
    return false;
  input.files = transfer.files;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
}
export function dragWithinDocument(x, y, origin, endX, endY) {
  if (location.origin !== origin) return false;
  const source = document.elementFromPoint(x, y)?.closest('[draggable="true"]');
  const target = document.elementFromPoint(endX, endY);
  if (!source || !target || target instanceof HTMLIFrameElement) return false;
  const transfer = new DataTransfer();
  function event(element, type, clientX, clientY) {
    return element.dispatchEvent(
      new DragEvent(type, {
        clientX,
        clientY,
        dataTransfer: transfer,
        bubbles: true,
        cancelable: true,
      }),
    );
  }
  if (!event(source, 'dragstart', x, y)) return false;
  try {
    event(target, 'dragenter', endX, endY);
    if (event(target, 'dragover', endX, endY)) return false;
    event(target, 'drop', endX, endY);
    return true;
  } finally {
    event(source, 'dragend', endX, endY);
  }
}
export async function downloadText(x, y, origin, binary) {
  if (location.origin !== origin) return false;
  const visible = (element) => {
    if (!element?.isConnected || element.getRootNode() !== document) return false;
    let depth = 0;
    for (let node = element; node; node = node.parentElement) {
      if (++depth > 128 || node.matches('[hidden], [inert], [aria-hidden=true]')) return false;
      const style = getComputedStyle(node);
      if (
        style.display === 'none' ||
        style.visibility !== 'visible' ||
        Number(style.opacity) === 0 ||
        style.contentVisibility === 'hidden' ||
        style.filter !== 'none' ||
        style.clipPath !== 'none' ||
        style.maskImage !== 'none'
      )
        return false;
    }
    const rect = element.getBoundingClientRect();
    return (
      Number.isFinite(x) &&
      Number.isFinite(y) &&
      x >= 0 &&
      y >= 0 &&
      x < innerWidth &&
      y < innerHeight &&
      rect.width > 0 &&
      rect.height > 0 &&
      x >= rect.left &&
      x < rect.right &&
      y >= rect.top &&
      y < rect.bottom
    );
  };
  const hit = document.elementFromPoint(x, y);
  const link = hit?.closest('a[download]');
  if (!link || !visible(hit) || !visible(link)) return false;
  const url = new URL(link.href);
  const name = link.download;
  const current = () =>
    location.origin === origin &&
    link.href === url.href &&
    link.download === name &&
    document.elementFromPoint(x, y)?.closest('a[download]') === link &&
    visible(document.elementFromPoint(x, y)) &&
    visible(link);
  if (
    url.origin !== origin ||
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password
  )
    return false;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4000);
  try {
    if (!current()) return false;
    const response = await fetch(url.href, {
      signal: controller.signal,
      redirect: 'error',
      mode: 'same-origin',
      credentials: 'same-origin',
      cache: 'no-store',
    });
    if (
      !current() ||
      !response.ok ||
      (!binary &&
        response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !==
          'text/plain') ||
      !response.body
    )
      return false;
    const reader = response.body.getReader(),
      decoder = new TextDecoder('utf-8', { fatal: true });
    let bytes = 0,
      text = '';
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.length;
      if (bytes > 65536) return false;
      if (binary) {
        for (const byte of chunk.value) text += String.fromCharCode(byte);
      } else text += decoder.decode(chunk.value, { stream: true });
    }
    if (!current()) return false;
    return {
      name: /^[a-zA-Z0-9][a-zA-Z0-9._ -]{0,99}$/.test(name)
        ? name
        : binary
          ? 'download.bin'
          : 'download.txt',
      bytes,
      ...(binary ? { base64: btoa(text) } : { text: text + decoder.decode() }),
    };
  } finally {
    clearTimeout(timeout);
    controller.abort();
  }
}
export function linkedPage(x, y, origin) {
  if (location.origin !== origin) return false;
  const link = document.elementFromPoint(x, y)?.closest('a[href]');
  if (!link || link.hasAttribute('download')) return false;
  const url = new URL(link.href);
  return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password
    ? url.href
    : false;
}

export function workflowControl(x, y, origin, action, text) {
  if (location.origin !== origin) return false;
  const element = document.elementFromPoint(x, y);
  if (action === 'workflowClick') {
    const button = element?.closest('button');
    if (!(button instanceof HTMLButtonElement) || button.matches(':disabled')) return false;
    button.click();
    return true;
  }
  if (action !== 'workflowFill' || typeof text !== 'string' || text.length > 2048) return false;
  if (
    !(element instanceof HTMLTextAreaElement) &&
    !(element instanceof HTMLInputElement && ['text', 'search'].includes(element.type))
  )
    return false;
  if (element.matches(':disabled') || element.readOnly) return false;
  element.value = text;
  element.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}
