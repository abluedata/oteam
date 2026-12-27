// The only inputs come from Oteam's authenticated panel, never from model output.
const list = async ({entries, spaceId}, spaces) => (spaces ?? await listTaskSpaces()).filter(s =>
  Object.hasOwn(entries, s.name) && (spaceId == null || s.id === spaceId) &&
  (s.ownership === 'agent' || s.ownership === 'agentDelegatedToUser')
);

// Only return a boolean from the page. Do not send observed URLs or DOM text to the host.
function matchesGrant({href, resource}) {
  if (window !== window.top || location.href !== href ||
      document.visibilityState !== 'visible' || document.readyState === 'loading' ||
      document.querySelector('iframe,frame,dialog[open],[role=alertdialog]')) return false;
  if (!resource) return true;
  const markers = [...document.querySelectorAll('[data-resource],[name=resource]')];
  return markers.length > 0 && markers.every(el => {
    if (!el.getClientRects().length || el.closest('[hidden],[inert],[aria-hidden=true]')) return false;
    const css = getComputedStyle(el);
    if (css.visibility !== 'visible' || css.opacity === '0') return false;
    if (el.hasAttribute('data-resource') && el.dataset.resource !== resource) return false;
    return !el.matches('[name=resource]') ||
      (el.matches('input[readonly],select:not([multiple])') && el.value === resource);
  });
}

async function visibleTab(task, entry, resource) {
  const tabs = await task.tabs();
  const active = tabs.filter(t => t.active);
  if (active.length !== 1) return null;
  const [tab] = active;
  if (!tab?.label || tab.openedBy !== 'agent') return null;
  const root = new URL(entry);
  const dest = new URL(tab.url);
  if (!['http:', 'https:'].includes(root.protocol) || dest.origin !== root.origin ||
      dest.username || dest.password) return null;
  let candidate = '';
  let verified = false;
  if (tab.label === 'p1' && dest.href !== root.href) return null;
  if (tab.label !== 'p1') {
    if (!tabs.some(t =>
      t.label === 'p1' && t.url === root.href && t.openedBy === 'agent')) return null;
    if (typeof resource === 'string' && dest.href === root.href) {
      verified = await task.page(tab.label).evaluate(matchesGrant, {href:root.href, resource}) === true;
    }
    const {createHash} = await import('node:crypto');
    // A change of resource or eligibility invalidates an automatic approval, even on a SPA.
    candidate = createHash('sha256')
      .update(JSON.stringify([tab.label, dest.href, verified ? resource : null])).digest('hex');
  }
  return {label: tab.label, url: tab.url, candidate, verified, single:tabs.length === 1, page: task.page(tab.label)};
}

// This function runs in the top document. Repeat every check synchronously with
// the write, even after an earlier successful probe. Never return form data.
function loginForm({href, resource, credentials}) {
  if (window !== window.top || location.protocol !== 'https:' ||
      location.href !== href || document.visibilityState !== 'visible') return false;
  const visible = el => {
    const css = getComputedStyle(el);
    return el.getClientRects().length && css.visibility === 'visible' &&
      css.opacity !== '0' && !el.closest('[inert],[hidden],[aria-hidden=true]');
  };
  const usable = el => visible(el) && !el.matches(':disabled,[readonly]');
  const inputs = [...document.querySelectorAll('input[type=password]')];
  if (inputs.length !== 1 || [...document.querySelectorAll(
    'input[autocomplete~=one-time-code],input[autocomplete~=new-password]'
  )].some(visible)) return false;
  const [pw] = inputs;
  const form = pw.form;
  if (!form || !form.contains(pw) || !usable(pw) || pw.value ||
      form.method !== 'post' || (form.target && form.target !== '_self') ||
      new URL(form.action).origin !== location.origin ||
      [...form.elements].some(el => el.hasAttribute('formaction') ||
        el.hasAttribute('formtarget') || el.hasAttribute('formmethod'))) return false;
  // A shared portal URL does not identify the intended resource.
  const labels = [];
  const marked = form.closest('[data-resource]');
  if (marked) labels.push(marked.dataset.resource);
  for (const field of form.querySelectorAll('[name=resource]')) {
    if (!visible(field) || !field.matches('input[readonly],select:not([multiple])')) return false;
    labels.push(field.value);
  }
  if (!labels.length || !labels[0]?.trim() ||
      labels.some(value => value !== (resource ?? labels[0]))) return false;
  if (!credentials) return true;
  const {username, password} = credentials;
  if (!password || (pw.maxLength >= 0 && pw.maxLength < password.length)) return false;
  const users = [...form.querySelectorAll(
    'input[autocomplete~=username],input[name=username],input[type=email]'
  )].filter(el => el.form === form && el.matches('input[type=text],input[type=email],input:not([type])'));
  if (username && (users.length !== 1 || !visible(users[0]) ||
      (users[0].value ? users[0].value !== username : !usable(users[0])))) return false;
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  const user = username && !users[0].value ? users[0] : null;
  if (user) set.call(user, username);
  set.call(pw, password);
  for (const field of [user, pw]) {
    if (!field) continue;
    field.dispatchEvent(new Event('input', {bubbles: true}));
    field.dispatchEvent(new Event('change', {bubbles: true}));
  }
  return true;
}

async function fillLogin(task, space, tab) {
  const {path, nonce, resource} = input.channel;
  const {entries} = input;
  const target = {href: new URL(entries[space.name]).href, resource};
  if (!resource || tab.label !== 'p1' || tab.candidate || tab.url !== target.href ||
      !await tab.page.evaluate(loginForm, target)) return {};
  const {createConnection} = await import('node:net');
  const socket = createConnection(path);
  const chunks = [];
  try {
    socket.setTimeout(4000, () => socket.destroy());
    socket.write(nonce);
    for await (const chunk of socket) chunks.push(chunk);
  } finally {
    socket.destroy();
  }
  if (!chunks.length) return {};
  const [current] = await list(input);
  if (current?.ownership !== 'agent' || current.id !== space.id) return {};
  const after = await visibleTab(task, entries[space.name]);
  if (!after || after.label !== tab.label || after.url !== target.href) return {};
  const credentials = JSON.parse(Buffer.concat(chunks).toString());
  const filled = await after.page.evaluate(loginForm, {...target, credentials});
  return {filled: filled === true};
}

async function inspect(request, spaces) {
  const {mode, entries, approved} = request;
  const matches = await list(request, spaces);
  if (matches.length !== 1) return {};
  const [space] = matches;
  const key = {space: space.name, space_id: space.id};
  if (space.ownership === 'agentDelegatedToUser') {
    if (mode === 'release') {
      await takeOverTaskSpace(space.id);
      return {changed: true};
    }
    return {...key, state:'manual'};
  }
  if (mode === 'release') return {};
  const task = await useTaskSpace(space.id);
  if (mode === 'take') {
    await task.handOff();
    return {changed: true};
  }
  const hidden = {...key, state:'paused'};
  const resource = request.resources?.[space.name];
  const tab = await visibleTab(task, entries[space.name], resource);
  if (!tab) return hidden;
  if (mode === 'fill') {
    try {
      return await fillLogin(task, space, tab);
    } catch {
      return {};
    }
  }
  const ready = {...key, state:'ready', candidate:tab.candidate};
  // Do not use CDP or snapshot here. Both may invalidate the agent's live refs.
  const sensitive = () => tab.page.evaluate(() =>
    Array.from(document.querySelectorAll('input[type=password],input[autocomplete~=one-time-code],input[autocomplete~=current-password],input[autocomplete~=new-password]'))
      .some(el => el.getClientRects().length > 0)
  );
  if (await tab.page.url() !== tab.url) return hidden;
  if (await sensitive()) {
    const can_fill = tab.label === 'p1' && !tab.candidate &&
      await tab.page.evaluate(loginForm, {href: new URL(entries[space.name]).href});
    return {...hidden, can_fill};
  }
  if (tab.candidate && tab.candidate !== approved) {
    const popup = {...key, state:'popup', candidate:tab.candidate};
    return tab.verified ? {...popup, candidate_url:entries[space.name],
      candidate_resource:resource, sensitive:false} : popup;
  }
  // A transfer exposes the entire space. No extra tab, even a background one, may follow.
  if (tab.single && tab.label === 'p1' && typeof resource === 'string') {
    ready.transferable = await tab.page.evaluate(matchesGrant, {
      href: new URL(entries[space.name]).href, resource
    }) === true;
  }
  if (mode !== 'frame') return ready;
  const fs = await import('node:fs/promises');
  const path = await tab.page.screenshot();
  try {
    const current = (await list(request)).find(s => s.id === space.id);
    if (current?.ownership !== 'agent') return {...key, state:'manual'};
    const after = await visibleTab(task, entries[space.name], resource);
    if (!after || after.url !== tab.url || after.label !== tab.label ||
        after.candidate !== tab.candidate || await sensitive()) return hidden;
    const data = await fs.readFile(path);
    if (data.length > 12 * 1024 * 1024 || data.readUInt32BE(0) !== 0x89504e47) return hidden;
    return {...ready, image:data.toString('base64'), mime:'image/png'};
  } finally {
    await fs.unlink(path);
  }
}

async function readPanel() {
  if (input.mode !== 'states') return inspect(input);
  const spaces = await listTaskSpaces();
  const states = await Promise.all(input.requests.map(async request => {
    if (request.mode !== 'state') return null;
    try {
      return await inspect(request, spaces);
    } catch {
      return null;
    }
  }));
  return {states};
}
console.log('EGO_PANEL ' + JSON.stringify(await readPanel()));
