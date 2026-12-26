// Fixture for the plugin's Node script. No browser, network or external resources.
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';

const dashboard = process.env.OTEAM_BOT
  ? resolve(process.env.OTEAM_BOT, 'dashboard/package.json')
  : fileURLToPath(new URL('../../../../dashboard/package.json', import.meta.url));
const {JSDOM} = createRequire(dashboard)('jsdom');
const scenario = process.env.FORM_CASE;
const url = 'https://portal.example/login';
const dom = new JSDOM('<form method="post" data-resource="east">' +
  '<input name="username"><input type="password"></form>', {
  url, runScripts: 'outside-only', pretendToBeVisual: true,
});
const {window} = dom;
const form = window.document.forms[0];
const [user, password] = form.elements;
window.HTMLElement.prototype.getClientRects = () => [{}];
let submits = 0, screenshots = 0, filled = false;
form.addEventListener('submit', event => { submits++; event.preventDefault(); });
form.submit = form.requestSubmit = () => { submits++; };
if (scenario === 'resource') form.dataset.resource = 'west';
if (scenario === 'missing') delete form.dataset.resource;
if (scenario === 'action') form.action = 'https://elsewhere.example/';
if (scenario === 'hidden') password.hidden = true;
if (scenario === 'otp') form.insertAdjacentHTML('beforeend', '<input autocomplete="one-time-code">');
if (scenario === 'duplicate') form.append(password.cloneNode());
if (scenario === 'existing') user.value = 'another-account';
const page = {
  url: async () => url,
  screenshot: async () => { screenshots++; throw Error('no screenshot'); },
  async evaluate(callback, arg) {
    if (arg?.credentials) filled = true;
    if (arg?.credentials && scenario === 'navigate') dom.reconfigure({url: url + '/next'});
    const fn = window.eval('(' + callback.toString() + ')');
    return fn(arg);
  },
};
const space = {name: process.env.FORM_SPACE || 'Oteam-' + 'a'.repeat(24), id:42, ownership:'agent'};
if (scenario === 'manual') space.ownership = 'agentDelegatedToUser';
globalThis.listTaskSpaces = async () => [space];
globalThis.useTaskSpace = async () => ({
  tabs: async () => [{
    label:scenario === 'popup' ? 'p2' : 'p1', active:true, openedBy:'agent',
    url:scenario === 'url' ? url + '/other' : url,
  }],
  page: () => page,
});
process.on('exit', () => {
  assert.equal(submits, 0);
  assert.equal(screenshots, 0);
  if (scenario === 'fill' || (scenario === 'integrated' && filled)) {
    assert.equal(user.value, 'fixture-user');
    assert.equal(password.value, 'fixture-password');
  } else {
    assert.equal(password.value, '');
  }
});
