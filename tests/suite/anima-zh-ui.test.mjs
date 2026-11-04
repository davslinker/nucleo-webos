/* SPDX-License-Identifier: AGPL-3.0-or-later */
// ANIMA on a Simplified Chinese OS (apps/anima/www/index.html): the words on screen follow zh (uiLang, ANIMA_L10N.zh,
// UI.zh, the L5 strings, data-zh), while the logic language (`lang`: engine, prompts, speech, the device) stays one of
// the five the logic has: English. Nothing ANIMA does may write 'en' over the OS choice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const SRC = readFileSync(new URL('../../apps/anima/www/index.html', import.meta.url), 'utf8');

// The UI tables, ANIMA_L10N (with zh) and UILANG(), evaluated exactly as the page defines them.
function tables() {
  const a = SRC.indexOf('    const UI = {');
  const b = SRC.indexOf('    function TR(it,en)');
  assert.ok(a > 0 && b > a, 'found the tables');
  const fn = new Function('get', 'navigator', SRC.slice(a, b) +
    '\n;const mp=(o,tr)=>{ if(typeof o==="string")return (tr&&tr[o]!=null)?tr[o]:o; if(Array.isArray(o))return o.map(v=>mp(v,tr)); if(o&&typeof o==="object"){ const r={}; for(const k in o) r[k]=mp(o[k],tr); return r; } return o; };' +
    '\nfor(const L of ["es","fr","de","zh"]) UI[L]=mp(UI.en, ANIMA_L10N[L]);' +
    '\nreturn { UI, ANIMA_L10N, UILANG };');
  return fn(() => 'en', { platform: 'x', userAgent: 'x' });
}

const shape = (s) => JSON.stringify({
  ph: (s.match(/\{[a-z]+\}/gi) || []).sort(),
  tags: (s.match(/<\/?[a-z]+[^>]*>/gi) || []).sort(),
  bold: (s.match(/\*\*/g) || []).length,
  nl: (s.match(/\n/g) || []).length,
});

test('the zh table has every key the es/fr/de tables have, with placeholders, tags and Markdown kept', () => {
  const { ANIMA_L10N } = tables();
  const zh = ANIMA_L10N.zh;
  assert.ok(zh, 'ANIMA_L10N.zh exists');
  const missing = [], bad = [];
  for (const l of ['es', 'fr', 'de']) for (const k of Object.keys(ANIMA_L10N[l])) {
    if (typeof zh[k] !== 'string' || !zh[k]) missing.push(l + ':' + k);
    else if (shape(k) !== shape(zh[k])) bad.push(k);
  }
  assert.deepEqual(missing, []);
  assert.deepEqual(bad, []);
});

test('UI.zh has the shape of UI.en, and the welcome chips that are sent as questions stay English', () => {
  const { UI } = tables();
  const walk = (en, zh, p) => {
    if (typeof en === 'string') { assert.equal(typeof zh, 'string', p); return; }
    if (Array.isArray(en)) { assert.equal(zh.length, en.length, p); en.forEach((v, i) => walk(v, zh[i], p + '.' + i)); return; }
    for (const k of Object.keys(en)) walk(en[k], zh[k], p + '.' + k);
  };
  walk(UI.en, UI.zh, 'UI');
  assert.equal(UI.zh.placeholder, '输入命令或问题…');
  // the chips go to the engine as typed questions: the logic language behind a zh screen is English
  assert.deepEqual(UI.zh.examples, UI.en.examples);
  assert.deepEqual(UI.zh.caps, UI.en.caps);
  // the /offline line is rewritten by helpText(): it must still be there, word for word
  assert.match(UI.zh.helpText, /^ *\/offline \/hybrid \/online +\S/m);
});

test('UILANG: zh on screen only for an OS language the logic lacks and ANIMA has words for', () => {
  const { UILANG } = tables();
  assert.equal(UILANG('en', 'zh'), 'zh');
  assert.equal(UILANG('en', 'en'), 'en');
  assert.equal(UILANG('it', 'it'), 'it');
  assert.equal(UILANG('de', 'de'), 'de');
  assert.equal(UILANG('en', 'ja'), 'en');   // no table: English, never a code without words
  assert.equal(UILANG('en', ''), 'en');
});

test('every L5 string has a zh entry', () => {
  const objs = [...SRC.matchAll(/L5\(\s*(?:pcMode==='prefer'\s*\?)?\s*\{/g)].length;
  const de = (SRC.match(/\bde:'/g) || []).length;
  const zh = (SRC.match(/, zh:'/g) || []).length;
  assert.ok(objs >= 30, 'found the L5 call sites: ' + objs);
  assert.equal(zh, de);
});

test('the settings markup that carries its own languages carries zh too', () => {
  const de = (SRC.match(/ data-de="/g) || []).length;
  const zh = (SRC.match(/ data-zh="/g) || []).length;
  assert.equal(zh, de);
});

// chooseLang() and the OS hook, run against a fake OS i18n engine.
function harness(osLang, stored) {
  const store = { 'anima.lang': stored };
  const os = { lang: osLang, setCalls: [], setLang(l) { this.setCalls.push(l); this.lang = l; store['anima.lang'] = l; } };
  const body = SRC.match(/    function chooseLang\(l\)\{[\s\S]*?input\.focus\(\); \}\n/)[0];
  const hook = SRC.match(/I18N\.onChange\((\(\)=>\{[\s\S]*?\}\s*\})\);/)[1];
  const { UI, ANIMA_L10N, UILANG } = tables();
  const fn = new Function('I18N', 'set', 'get', 'UI', 'ANIMA_L10N', 'UILANG',
    'let lang=(function(){ const l=(get("anima.lang","en")||"en").slice(0,2); return ["it","en","es","fr","de"].includes(l)?l:"en"; })();' +
    'let uiLang=UILANG(lang, I18N.lang); let painted=0; const applyAll=()=>{ painted++; }, renderAll=()=>{}, secureBanner=()=>{};' +
    'const recording=true, voice=null, micBtn={}, idleTitle=()=>"", L=(k)=>k, _keyKm={ setLang(l){ km.push(l); } }, input={ focus(){} }; const km=[];' +
    body + 'const onChange=' + hook + ';' +
    'return { chooseLang, onChange, state:()=>({ lang, uiLang, painted, km }) };');
  const h = fn(os, (k, v) => { store[k] = v; }, (k, d) => (store[k] == null ? d : store[k]), UI, ANIMA_L10N, UILANG);
  return { h, os, store };
}

test('a zh OS: ANIMA shows zh, thinks in English, and writes nothing back', () => {
  const { h, os, store } = harness('zh', 'zh');
  assert.deepEqual([h.state().lang, h.state().uiLang], ['en', 'zh']);
  h.onChange();                                   // the catalog arrives / any repaint
  assert.deepEqual([h.state().lang, h.state().uiLang], ['en', 'zh']);
  assert.equal(store['anima.lang'], 'zh');
  assert.deepEqual(os.setCalls, []);
});

test('live switches both ways go through the OS hook', () => {
  const { h, os, store } = harness('de', 'de');
  assert.deepEqual([h.state().lang, h.state().uiLang], ['de', 'de']);
  os.lang = 'zh'; store['anima.lang'] = 'zh'; h.onChange();      // OS -> zh
  assert.deepEqual([h.state().lang, h.state().uiLang], ['en', 'zh']);
  assert.equal(store['anima.lang'], 'zh');
  assert.equal(h.state().km.at(-1), 'zh');
  os.lang = 'en'; store['anima.lang'] = 'en'; h.onChange();      // zh -> en: same logic language, the screen still changes
  assert.deepEqual([h.state().lang, h.state().uiLang], ['en', 'en']);
  os.lang = 'zh'; store['anima.lang'] = 'zh'; h.onChange();
  os.lang = 'fr'; store['anima.lang'] = 'fr'; h.onChange();      // zh -> fr
  assert.deepEqual([h.state().lang, h.state().uiLang], ['fr', 'fr']);
  assert.deepEqual(os.setCalls, []);
});

test('an explicit pick inside ANIMA on a zh OS is the one thing that changes the OS language', () => {
  const { h, os, store } = harness('zh', 'zh');
  h.chooseLang('en');
  assert.deepEqual([h.state().lang, h.state().uiLang], ['en', 'en']);
  assert.deepEqual(os.setCalls, ['en']);
  assert.equal(store['anima.lang'], 'en');
});

test('the logic keeps the five-language lang: device, speech and prompts never see the UI language', () => {
  for (const re of [/\/api\/anima\?q='[^;]*?'&lang='\+uiLang/, /I18N\.locale\(uiLang\)/, /voice\.start\(uiLang/, /ctxkit\.assemble\(\{[^}]*\buiLang\b/,
    /queryLocal\([^)]*uiLang/, /translateLocal\([^)]*uiLang/, /consoleSkill\([^)]*uiLang/]) assert.doesNotMatch(SRC, re);
  assert.match(SRC, /'&lang='\+lang\+'&mode=off'/);
  assert.match(SRC, /u\.lang=I18N\.locale\(lang\)/);
});
