// Input is serialized by main.py. Never print CLI diagnostics or page content.
const { op, name, label, allowed_urls } = input;
const start = performance.now();
const errors = new Set();
function fail(code) {
  errors.add(code);
  throw new Error(code);
}
function allowed(url) {
  return allowed_urls.some(candidate => new URL(candidate).href === url);
}

async function describe(page) {
  return page.evaluate(() => {
    const visible = el => el.getClientRects().length && getComputedStyle(el).visibility === 'visible';
    const login = [...document.querySelectorAll(
      'input[type=password],input[autocomplete=one-time-code],[data-login],input[name*=captcha i]'
    )].some(visible);
    const active = document.activeElement;
    return {
      login, width: innerWidth, height: innerHeight, x: scrollX, y: scrollY,
      scale: visualViewport.scale, ratio: devicePixelRatio, origin: performance.timeOrigin,
      focused: document.hasFocus(), visible: document.visibilityState === 'visible', focus: [...document.querySelectorAll('*')].indexOf(active),
      editable: visible(active) && active.matches('textarea,input[type=text],input[type=search]') &&
        !active.disabled && !active.readOnly && !active.autocomplete,
      canvas: active?.tagName === 'CANVAS'
    };
  });
}

// Leave discovery (including filters and pagination) to the Agent and the vendor's
// Page API. Revalidate the observed page before an action, including after review.
async function observe(page, options) {
  const { createHash } = await import('node:crypto');
  const content = await page.snapshot(options);
  const digest = createHash("sha256").update(content).digest("hex");
  return {snapshot: content.slice(0, 24000), truncated: content.length > 24000,
          stamp:{options,digest}};
}

const keys = new Set(['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Enter','Escape',
  'Tab','PageUp','PageDown','Home','End','Backspace','Space']);
function validText(value) {
  return typeof value === 'string' && value.length <= 4096 && !/[\x00-\x1f]/.test(value);
}

async function element(task,page,current,check) {
  const {target,value,previous,popup}=input;
  if (!previous || !/^@\d+$/.test(target)) fail('stale_snapshot');
  const fresh = await observe(page, previous.options);
  if (fresh.stamp.digest !== previous.digest) fail('stale_snapshot');
  await check();
  if (op==='page.fill' || op==='page.selectOption') {
    if (!validText(value)) fail('invalid_request');
    if (op==='page.fill') await page.fill(target, value);
    else await page.selectOption(target, value);
    return {};
  }
  if (op==='page.hover') {
    await page.hover(target);
    return {};
  }
  const before = await task.tabs();
  const pending = popup ? page.waitForEvent('popup',{timeout:5000}).catch(()=>null) : null;
  let receipt;
  if (op==='page.press' && keys.has(value)) receipt = await page.press(target, value);
  else if (op==='page.click') receipt = await page.click(target);
  else if (op==='page.dblclick') receipt = await page.dblclick(target);
  else fail('invalid_request');
  const created = await pending;
  const added = (await task.tabs()).filter(t => !before.some(b => b.targetId === t.targetId));
  const expected = created?.label ?? receipt?.popups?.[0]?.label;
  if (!expected && !popup && !added.length) return {};
  if (!expected || added.length!==1 || added[0].label!==expected ||
      added[0].openedBy==='unknown' || await page.url()!==current) fail('popup_unknown');
  const child = task.page(expected);
  await child.waitForLoadState();
  const dest = new URL(await child.url());
  if (dest.origin !== new URL(current).origin || dest.username || dest.password ||
      !['http:', 'https:'].includes(dest.protocol)) fail('untrusted_popup');
  return {popup_url:dest.href, popup_label:expected};
}

// Called only from the local user's login panel. No screenshot or DOM access.
// The original browser remains responsible for origin display, TLS and user input.
async function dockLogin() {
  const task = await takeOverTaskSpace(name);
  try {
    const page = task.page(label);
    await page.url(); // Resolve the live page's targetId after the control handoff.
    const targetId = page.targetId;
    if (!targetId) fail('window_unavailable');
    const {windowId, bounds} = await task.cdp('Browser.getWindowForTarget', {targetId});
    if (bounds.windowState !== 'normal') fail('window_not_normal');
    const box = input.bounds;
    await task.cdp('Browser.setWindowBounds', {windowId, bounds:box});
    const {bounds:actual} = await task.cdp('Browser.getWindowBounds', {windowId});
    if (actual.width !== box.width || actual.height !== box.height) {
      const left = box.left + box.width - actual.width;
      const top = box.top + box.height - actual.height;
      await task.cdp('Browser.setWindowBounds', {windowId,bounds:{left,top}});
    }
    await page.cdp('Page.bringToFront');
    return {delegated:true};
  } finally {
    await task.handOff();
  }
}

async function run() {
  if (op === 'dock_login') return dockLogin();
  const task = op === 'open' ? await createTaskSpace(name) :
    op === 'resume' ? await takeOverTaskSpace(name) : await useTaskSpace(name);
  if (op === 'finish') {
    const keep = input.keep ? (await task.tabs()).filter(t=>t.label && t.openedBy!=='unknown').map(t=>t.label) : [];
    await task.finish({keep});
    return {};
  }
  if (op === 'handoff') {
    await task.handOff();
    return {};
  }
  const page = task.page(label);
  if (op === 'open') await page.goto(input.url);
  let current = await page.url();
  async function check() {
    if (!allowed(current) || await page.url() !== current) fail('untrusted_page');
    const state = await describe(page);
    if (state.login) fail('needs_login');
    return state;
  }
  try {
    // Explicit user completion may land on an SSO home page. Only the host
    // can supply the original authorized entry. Never replay a popup URL.
    if (op === 'resume' && input.return_to_entry && allowed_urls.length === 1 &&
        !allowed(current)) {
      await page.goto(allowed_urls[0]);
      current = await page.url();
    }
    const state = await check();
    let output = {};
    if (op === 'page.snapshot') {
      const options = input.target ? {scope:'subtree',root:input.target} :
        {scope:input.viewport_only ? 'only_within_viewport':'full_page'};
      output = await observe(page, {...options, includeStableLocator:false});
    } else if (op.startsWith('page.')) {
      output = await element(task,page,current,check);
    } else if (op === 'frame') {
      const t = performance.now();
      await page.waitForLoadState();
      const canvas = await page.evaluate(() => {
        const c = document.querySelector('canvas');
        if (!c || scrollX || scrollY) return null;
        const r = c.getBoundingClientRect();
        if (r.left || r.top || r.width!==innerWidth || r.height!==innerHeight ||
            getComputedStyle(c).opacity !== '1' || getComputedStyle(c).filter !== 'none') return null;
        for (const other of document.body.querySelectorAll('*')) {
          const box = other.getBoundingClientRect();
          if (other!==c && !other.contains(c) && box.width && box.height && box.bottom>0 &&
              box.top<innerHeight && box.right>0 && box.left<innerWidth) return null;
        }
        try {
          const copy=document.createElement('canvas');
          copy.width=innerWidth;
          copy.height=innerHeight;
          copy.getContext('2d').drawImage(c,0,0,innerWidth,innerHeight);
          return copy.toDataURL('image/jpeg',.8).split(',')[1];
        } catch {return null}
      });
      let image = canvas;
      if (!image) {
        try {
          const shot = await page.cdp('Page.captureScreenshot',
            {format:'jpeg',quality:80,captureBeyondViewport:false}, {timeout:2500});
          image = shot.data;
        } catch {fail('unreadable_frame')}
      }
      if (!image || !image.startsWith('/9j/') || image.length > 8388608) fail('unreadable_frame');
      output = {image, mime:'image/jpeg',width:state.width,height:state.height,
          viewport:{...state,current}, capture_ms:performance.now()-t};
    } else if (['click','scroll','text','key'].includes(op)) {
      if (JSON.stringify({...state,current}) !== JSON.stringify(input.viewport) ||
          state.scale !== 1 || !state.visible || !(await task.tabs()).some(t=>t.active && t.label===label)) fail('stale_frame');
      const {x,y,key,text,delta_y} = input;
      const point = Number.isFinite(x) && x >= 0 && x < state.width &&
                    Number.isFinite(y) && y >= 0 && y < state.height;
      if (op === 'click' && point) {
        await page.mouse.click(x,y,{label:'Select viewport target'});
      } else if (op === 'scroll' && Number.isFinite(delta_y) && Math.abs(delta_y)<=2000) {
        await page.mouse.move(point?x:state.width/2,point?y:state.height/2,{label:'Locate scrolling area'});
        await page.mouse.wheel(0,delta_y,{label:'Scroll visible page'});
      } else if (op === 'key' && keys.has(key)) {
        await page.keyboard.press(key);
      } else if (op === 'text' && validText(text) && (state.editable || state.canvas)) {
        if (state.canvas) await page.keyboard.type(text);
        else await page.keyboard.insertText(text);
      } else fail('invalid_request');
    }
    const after = await check();
    if (op === 'frame' && JSON.stringify(after)!==JSON.stringify(state)) fail('stale_frame');
    return output;
  } catch (e) {
    if (op === 'resume' || ['untrusted_page','needs_login'].includes(e.message)) {
      await task.handOff();
      return {ok:false,error:errors.has(e.message)?e.message:'result_unknown',delegated:true};
    }
    throw e;
  }
}

let output;
try {
  output = {ok:true,...await run()};
} catch(e) {
  output = {ok:false,error:errors.has(e.message)?e.message:'result_unknown'};
}
output.browser_ms = performance.now()-start;
console.log('EGO_RESULT '+JSON.stringify(output));
