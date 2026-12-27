// Run the packaged script with local DOMs only. Nothing opens a browser.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const dashboard = process.env.OTEAM_BOT
  ? resolve(process.env.OTEAM_BOT, 'dashboard/package.json')
  : fileURLToPath(new URL('../../../../dashboard/package.json', import.meta.url));
const {JSDOM} = createRequire(dashboard)('jsdom');
const primary = process.env.TAB_CASE.startsWith('primary-');
const scenario = process.env.TAB_CASE.replace(/^primary-/, '');
const entry = 'https://portal.example/app';
const url = scenario === 'other' ? entry + '/child?private=data'
  : scenario === 'cross' ? 'https://other.example/app' : entry;
const dom = new JSDOM('<main data-resource="east">Result</main>', {
  url, runScripts:'outside-only', pretendToBeVisual:true,
});
const {window} = dom;
window.HTMLElement.prototype.getClientRects = () => [{}];
const root = window.document.querySelector('main');
if (scenario === 'missing') delete root.dataset.resource;
if (scenario === 'wrong') root.dataset.resource='west';
if (scenario === 'ambiguous') root.innerHTML='<div data-resource="west"></div>';
if (scenario === 'password') root.innerHTML='<input type="password">';
if (scenario === 'otp') root.innerHTML='<input autocomplete="one-time-code">';
if (scenario === 'frame') root.innerHTML='<iframe></iframe>';
const page = {
  url: async () => url,
  screenshot: async () => {
    const path = process.env.TEST_FRAME;
    assert.ok(path, 'unexpected capture');
    // Only a header is needed for the panel's frame transport check.
    await writeFile(path, Buffer.from('89504e470d0a1a0a','hex'), {flag:'wx'});
    if (scenario === 'changed-during-frame') root.dataset.resource='west';
    if (scenario === 'otp-during-frame') root.innerHTML='<input autocomplete="one-time-code">';
    if (scenario === 'handoff-during-frame') space.ownership='agentDelegatedToUser';
    return path;
  },
  evaluate: async (fn,arg) => window.eval('(' + fn.toString() + ')')(arg),
};
const space = {name:process.env.FORM_SPACE || 'Oteam-'+'a'.repeat(24), id:42,
  ownership:scenario === 'manual' ? 'agentDelegatedToUser' : 'agent'};
globalThis.listTaskSpaces = async () => scenario === 'group' ? [
  {name:'Oteam-'+'c'.repeat(24), id:44, ownership:'agent'},
  {name:'Oteam-'+'b'.repeat(24), id:43, ownership:'agentDelegatedToUser'},
  space,
] : [space];
globalThis.useTaskSpace = async id => ({
  tabs: async () => {
    if (id === 44) throw new Error('offline');
    const tabs = [{label:'p1', active:primary, openedBy:'agent',
      url:scenario === 'moved' ? entry+'/moved' : entry}];
    if (!primary || scenario === 'background') {
      tabs.push({label:'p2', active:!primary, openedBy:scenario === 'user' ? 'user' : 'agent', url});
    }
    return tabs;
  },
  page: label => { assert.equal(label,primary ? 'p1' : 'p2'); return page; },
});
