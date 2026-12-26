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
const scenario = process.env.TAB_CASE;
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
globalThis.listTaskSpaces = async () => [space];
globalThis.useTaskSpace = async () => ({
  tabs: async () => [
    {label:'p1', openedBy:'agent', url:scenario === 'moved' ? entry+'/moved' : entry},
    {label:'p2', active:true, openedBy:scenario === 'user' ? 'user' : 'agent', url},
  ],
  page: label => { assert.equal(label,'p2'); return page; },
});
