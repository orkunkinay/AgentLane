// Runs as packaged code in an isolated world. Requests contain data only.
export function semanticDocument(request) {
  const denied = request?.mode === 'read' ? null : { performed: false };
  if (
    !request ||
    request.origin !== location.origin ||
    (request.url !== undefined && request.url !== location.href)
  )
    return denied;
  if (request.mode === 'scroll') {
    if (!['up', 'down'].includes(request.direction)) return denied;
    // Only the main document in the owned tab. A scroll event may run page
    // code, so one dispatch always consumes the frame and one action attempt.
    const distance = Math.floor(Math.min(760, innerHeight) * 0.8);
    if (!Number.isSafeInteger(distance) || distance <= 0) return denied;
    const before = scrollY;
    scrollBy({ top: request.direction === 'down' ? distance : -distance, behavior: 'instant' });
    return { performed: true, moved: scrollY !== before };
  }
  const allowedRoles = [
    'button',
    'checkbox',
    'link',
    'textbox',
    'select',
    'heading',
    'text',
    'status',
    'listitem',
    'cell',
  ];
  const projection = request.mode === 'read' ? request.roles : undefined;
  if (
    projection !== undefined &&
    (!Array.isArray(projection) ||
      !projection.length ||
      projection.length > allowedRoles.length ||
      new Set(projection).size !== projection.length ||
      projection.some((role) => !allowedRoles.includes(role)))
  )
    return denied;
  let work = 0,
    exhausted = false;
  const charge = () => {
    if (++work > 32768) {
      exhausted = true;
      return false;
    }
    return true;
  };
  const nearestArticle = (element) => {
    for (let node = element; node; node = node.parentElement) {
      if (!charge()) return null;
      if (node.tagName === 'ARTICLE') return node;
    }
    return null;
  };
  const records = request.mode === 'read' ? request.records : undefined;
  const groupedEmpty = (truncated) => ({
    origin: location.origin,
    items: [],
    groupSizes: [],
    truncated,
  });
  let articles;
  if (records !== undefined) {
    if (
      !records ||
      typeof records !== 'object' ||
      Array.isArray(records) ||
      Object.keys(records).some((k) => !['container', 'limit'].includes(k)) ||
      records.container !== 'article' ||
      !Number.isInteger(records.limit) ||
      records.limit < 1 ||
      records.limit > 16 ||
      !projection?.includes('heading')
    )
      return denied;
    articles = new Map();
    const scan = document.createTreeWalker(document.body || document.documentElement, 1);
    let current = scan.currentNode,
      count = 0;
    while (current && ++count <= 4096 && charge()) {
      if (current instanceof HTMLElement && current.tagName === 'ARTICLE') {
        if (nearestArticle(current.parentElement)) return groupedEmpty(true);
        const rect = current.getBoundingClientRect();
        if (
          rect.width > 0 &&
          rect.height > 0 &&
          rect.bottom > 0 &&
          rect.right > 0 &&
          rect.top < 760 &&
          rect.left < 1100
        ) {
          if (
            rect.top < 0 ||
            rect.left < 0 ||
            rect.bottom > Math.min(760, innerHeight) ||
            rect.right > Math.min(1100, innerWidth)
          )
            return groupedEmpty(true);
          for (let parent = current; parent; parent = parent.parentElement) {
            if (!charge()) return groupedEmpty(true);
            const css = getComputedStyle(parent);
            if (
              parent.matches('[hidden],[inert],[aria-hidden=true]') ||
              css.display === 'none' ||
              css.visibility !== 'visible' ||
              Number(css.opacity) !== 1 ||
              css.clipPath !== 'none' ||
              css.transform !== 'none'
            )
              return groupedEmpty(true);
          }
          for (const [x, y] of [
            [rect.left + 1, rect.top + 1],
            [rect.right - 1, rect.bottom - 1],
            [rect.left + rect.width / 2, rect.top + rect.height / 2],
          ]) {
            const hit = document.elementFromPoint(x, y);
            if (!hit || !current.contains(hit)) return groupedEmpty(true);
          }
          articles.set(current, []);
          if (articles.size > records.limit) return groupedEmpty(true);
        }
      }
      current = scan.nextNode();
    }
    if (current || exhausted) return groupedEmpty(true);
    if (!articles.size) return groupedEmpty(false);
  }
  const key = '__agentlaneSemanticReferences';
  if (!Object.hasOwn(globalThis, key))
    Object.defineProperty(globalThis, key, { value: new WeakMap() });
  const refs = globalThis[key];
  const clean = (s) =>
    (typeof s === 'string' && s.length <= 4096 ? s : '').replace(/\s+/g, ' ').trim();
  const formValue = (form, property) =>
    form instanceof HTMLFormElement
      ? Object.getOwnPropertyDescriptor(HTMLFormElement.prototype, property).get.call(form)
      : undefined;
  const sensitiveInput = (node) =>
    node instanceof HTMLInputElement && /password|cc-|one-time|username/i.test(node.autocomplete);
  // For records, refuse alpha channels in both legacy rgba() and modern
  // slash-alpha notation. Geometry alone cannot establish readable text.
  const opaque = (color) => color && color !== 'transparent' && !/^(?:rgba|hsla)\(|\//i.test(color);
  const visibleText = (root, article) => {
    const bounds = article?.getBoundingClientRect();
    const texts = document.createTreeWalker(root, 4);
    const parts = [];
    let node,
      count = 0;
    while ((node = texts.nextNode())) {
      if (++count > 512 || !charge()) return '';
      if (node.length > 512) return '';
      let visible = true;
      for (let parent = node.parentElement; parent; parent = parent.parentElement) {
        if (!charge()) return '';
        const style = getComputedStyle(parent);
        if (
          parent.matches(
            'input, textarea, [contenteditable]:not([contenteditable=false]), [hidden], [inert], [aria-hidden=true]',
          ) ||
          style.visibility !== 'visible' ||
          style.display === 'none' ||
          Number(style.opacity) === 0
        ) {
          if (articles) exhausted = true;
          visible = false;
          break;
        }
      }
      if (visible) {
        if (articles) {
          if (!bounds) {
            exhausted = true;
            return '';
          }
          for (let p = node.parentElement; p; p = p.parentElement) {
            if (!charge()) return '';
            const css = getComputedStyle(p);
            if (
              Number(css.opacity) !== 1 ||
              css.clipPath !== 'none' ||
              css.transform !== 'none' ||
              parseFloat(css.fontSize) === 0 ||
              css.contentVisibility === 'hidden' ||
              css.webkitTextSecurity !== 'none' ||
              !opaque(css.color) ||
              !opaque(css.webkitTextFillColor) ||
              ((css.overflowX === 'hidden' ||
                css.overflowX === 'clip' ||
                css.overflowY === 'hidden' ||
                css.overflowY === 'clip') &&
                (p.scrollWidth > p.clientWidth || p.scrollHeight > p.clientHeight))
            ) {
              exhausted = true;
              return '';
            }
          }
        }
        const range = document.createRange();
        range.selectNodeContents(node);
        const rect = range.getBoundingClientRect();
        if (articles && node.textContent.trim()) {
          const rects = range.getClientRects();
          if (!rects.length || rects.length > 128 || rect.width <= 0 || rect.height <= 0) {
            exhausted = true;
            return '';
          }
          for (const r of rects) {
            if (!charge()) return '';
            if (
              !bounds ||
              r.left < bounds.left ||
              r.top < bounds.top ||
              r.right > bounds.right ||
              r.bottom > bounds.bottom
            ) {
              exhausted = true;
              return '';
            }
            for (const [x, y] of [
              [r.left + Math.min(1, r.width / 2), r.top + r.height / 2],
              [r.right - Math.min(1, r.width / 2), r.top + r.height / 2],
            ]) {
              const hit = document.elementFromPoint(x, y);
              if (!hit || !node.parentElement.contains(hit)) {
                exhausted = true;
                return '';
              }
            }
          }
        }
        if (
          rect.width > 0 &&
          rect.height > 0 &&
          rect.bottom > 0 &&
          rect.right > 0 &&
          rect.top < 760 &&
          rect.left < 1100
        )
          parts.push(node.textContent);
      }
      if (parts.join(' ').length > 512) return '';
    }
    return parts.join(' ');
  };
  const candidates = [];
  let visited = 0;
  const walker = document.createTreeWalker(document.body || document.documentElement, 1);
  let element = walker.currentNode;
  while (element && visited++ < 4096 && charge()) {
    const tag = element.tagName.toLowerCase();
    const sensitive = element.closest(
      'input[type=password], [contenteditable]:not([contenteditable=false]), textarea, [hidden], [inert], [aria-hidden=true]',
    );
    const type = element instanceof HTMLInputElement ? element.type : '';
    let role =
      tag === 'button'
        ? 'button'
        : tag === 'a' && element.hasAttribute('href')
          ? 'link'
          : tag === 'select'
            ? 'select'
            : type === 'checkbox'
              ? 'checkbox'
              : ['text', 'search'].includes(type)
                ? 'textbox'
                : /^h[1-6]$/.test(tag)
                  ? 'heading'
                  : tag === 'li'
                    ? 'listitem'
                    : ['td', 'th'].includes(tag)
                      ? 'cell'
                      : ['p', 'span'].includes(tag)
                        ? 'text'
                        : null;
    if (sensitiveInput(element)) role = null;
    if (element.getAttribute('role') === 'status' && !(element instanceof HTMLInputElement))
      role = 'status';
    const article = articles && role && projection.includes(role) ? nearestArticle(element) : null;
    const group = article && articles.get(article);
    if (
      group &&
      (sensitive ||
        element.querySelector(
          'input, textarea, [contenteditable]:not([contenteditable=false]), [hidden], [aria-hidden=true]',
        ))
    )
      return groupedEmpty(true);
    if (
      !sensitive &&
      element instanceof HTMLElement &&
      role &&
      (!projection || projection.includes(role)) &&
      (!articles || group) &&
      !element.querySelector(
        'input, textarea, [contenteditable]:not([contenteditable=false]), [hidden], [aria-hidden=true]',
      )
    ) {
      let visible = true;
      for (let ancestor = element; ancestor; ancestor = ancestor.parentElement) {
        if (!charge()) {
          if (articles) exhausted = true;
          visible = false;
          break;
        }
        const css = getComputedStyle(ancestor);
        if (css.visibility !== 'visible' || css.display === 'none' || Number(css.opacity) === 0) {
          if (articles) exhausted = true;
          visible = false;
          break;
        }
      }
      const rect = element.getBoundingClientRect();
      if (
        articles &&
        (rect.top < 0 ||
          rect.left < 0 ||
          rect.bottom > Math.min(760, innerHeight) ||
          rect.right > Math.min(1100, innerWidth))
      )
        return groupedEmpty(true);
      const x = Math.floor(rect.left + rect.width / 2),
        y = Math.floor(rect.top + rect.height / 2);
      const style = getComputedStyle(element);
      const hit = x >= 0 && x < 1100 && y >= 0 && y < 760 ? document.elementFromPoint(x, y) : null;
      if (
        articles &&
        rect.width > 0 &&
        rect.height > 0 &&
        (!visible || !hit || !(hit === element || element.contains(hit)))
      )
        return groupedEmpty(true);
      if (
        visible &&
        rect.width > 0 &&
        rect.height > 0 &&
        style.visibility === 'visible' &&
        style.display !== 'none' &&
        Number(style.opacity) > 0 &&
        hit &&
        (hit === element || element.contains(hit))
      ) {
        // Form values are never read. Grouped reads require rendered text.
        if (element.labels && element.labels.length > 16) {
          element = walker.nextNode();
          continue;
        }
        const label =
          element.getAttribute('aria-label') ||
          (element.labels
            ? Array.from(element.labels)
                .map((l) =>
                  l.querySelector(
                    'input[type=password], textarea, [contenteditable], [hidden], [aria-hidden=true]',
                  )
                    ? ''
                    : visibleText(l),
                )
                .join(' ')
            : '');
        const rendered = articles ? visibleText(element, article) : undefined;
        if (
          articles &&
          element.hasAttribute('aria-label') &&
          clean(element.getAttribute('aria-label')) !== clean(rendered)
        )
          return groupedEmpty(true);
        const name = clean(
          articles
            ? rendered
            : label ||
                (['textbox', 'select', 'checkbox'].includes(role) ? '' : visibleText(element)),
        );
        if (articles && (!name || name.length > 160 || /[\p{Cc}\p{Cf}]/u.test(name)))
          return groupedEmpty(true);
        if (name && name.length <= 160 && !/[\p{Cc}\p{Cf}]/u.test(name)) {
          // Some action semantics can change without changing the pixels.
          // Keep the binding inside this isolated document. Never send URLs,
          // hidden fields or option values to observers or models.
          let options = null;
          if (role === 'select') {
            if (element.options.length > 256) {
              element = walker.nextNode();
              continue;
            }
            options = [];
            for (const o of element.options) {
              if (!charge() || o.label.length > 160 || o.value.length > 2048) {
                exhausted = true;
                break;
              }
              options.push([o.label, o.value, o.disabled, o.parentElement.disabled]);
            }
          }
          const bindingParts = [
            element.getAttribute('type'),
            element.getAttribute('name'),
            element.autocomplete,
            element.readOnly,
            element.disabled,
            element.checked,
            options,
            role === 'link' ? element.href : null,
            element.getAttribute('target'),
            formValue(element.form, 'action'),
            formValue(element.form, 'method'),
            formValue(element.form, 'target'),
            element.getAttribute('formaction'),
            element.getAttribute('formmethod'),
            element.getAttribute('formtarget'),
            document.querySelector('base[target]')?.target,
          ];
          if (exhausted || bindingParts.some((v) => typeof v === 'string' && v.length > 2048)) {
            if (articles) return groupedEmpty(true);
            element = walker.nextNode();
            continue;
          }
          const binding = JSON.stringify(bindingParts);
          if (refs.get(element)?.binding !== binding)
            refs.set(element, {
              binding,
              ref: Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
                b.toString(16).padStart(2, '0'),
              ).join(''),
            });
          const candidate = {
            ref: refs.get(element).ref,
            element,
            role,
            name,
            x,
            y,
            enabled:
              !element.matches(':disabled') && element.getAttribute('aria-disabled') !== 'true',
          };
          if (group) group.push(candidate);
          candidates.push(candidate);
        }
      }
    }
    element = walker.nextNode();
  }
  if (articles) {
    if (exhausted || element || candidates.length > 96) return groupedEmpty(true);
    const groups = [...articles.values()];
    if (groups.some((group) => !group.length)) return groupedEmpty(true);
    return {
      origin: location.origin,
      items: groups.flat().map(({ element, ...item }) => item),
      groupSizes: groups.map((group) => group.length),
      truncated: false,
    };
  }
  if (request.mode === 'read')
    return {
      origin: location.origin,
      items: candidates.slice(0, 96).map(({ element, ...item }) => item),
      truncated: candidates.length > 96 || !!element || exhausted,
    };
  const target = request.target;
  if (exhausted || element || !target || !['click', 'fill', 'select'].includes(request.mode))
    return denied;
  const present = (expected) =>
    candidates.some((c) => c.role === expected.role && c.name === expected.name);
  if ((request.when && !present(request.when)) || (request.expect && present(request.expect)))
    return denied;
  const matches = candidates.filter((c) => c.role === target.role && c.name === target.name);
  if (matches.length !== 1) return denied;
  const c = matches[0],
    control = c.element;
  if (
    !c.enabled ||
    c.ref !== target.ref ||
    c.x !== target.x ||
    c.y !== target.y ||
    !Number.isInteger(target.x) ||
    !Number.isInteger(target.y)
  )
    return denied;
  if (request.mode === 'fill') {
    if (
      c.role !== 'textbox' ||
      control.readOnly ||
      typeof request.value !== 'string' ||
      request.value.length > 2048 ||
      sensitiveInput(control)
    )
      return denied;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(
      control,
      request.value,
    );
    control.dispatchEvent(new Event('input', { bubbles: true }));
    return { performed: true };
  }
  if (request.mode === 'select') {
    if (c.role !== 'select' || typeof request.value !== 'string' || control.options.length > 256)
      return denied;
    const options = Array.from(control.options).filter(
      (o) => clean(o.label) === request.value && !o.disabled && !o.parentElement.disabled,
    );
    if (options.length !== 1) return denied;
    control.selectedIndex = options[0].index;
    control.dispatchEvent(new Event('input', { bubbles: true }));
    control.dispatchEvent(new Event('change', { bubbles: true }));
    return { performed: true };
  }
  if (!['button', 'checkbox', 'link'].includes(c.role)) return denied;
  if (c.role === 'link') {
    const url = new URL(control.href);
    if (
      url.origin !== location.origin ||
      url.href !== request.destination ||
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      control.hasAttribute('download') ||
      control.hasAttribute('ping') ||
      document.querySelector('base[target]') ||
      (control.target && control.target !== '_self')
    )
      return denied;
  } else if (control.form && control.type === 'submit') {
    const dest = control.hasAttribute('formaction')
      ? control.formAction
      : formValue(control.form, 'action');
    const target = control.getAttribute('formtarget') ?? formValue(control.form, 'target');
    if (
      dest !== (request.destination ?? location.href) ||
      (target && target !== '_self') ||
      document.querySelector('base[target]') ||
      new URL(dest).origin !== location.origin
    )
      return denied;
  } else if (request.destination) {
    return denied;
  }
  control.click();
  return { performed: true };
}
