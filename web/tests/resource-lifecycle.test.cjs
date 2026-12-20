const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function harness() {
  const elements = new Map(), requests = [], timers = new Map();
  let nextTimer = 0;
  class Element {
    constructor(key) { this.key = key; this.handlers = {}; this.popoverActive = false; }
    on(type, selector, fn) { if (typeof selector === 'function') fn = selector; (this.handlers[type] ||= []).push(fn); return this; }
    off(type) { delete this.handlers[type]; return this; }
    click(fn) { return this.on('click', fn); }
    trigger(type) { for (const [name, handlers] of Object.entries(this.handlers)) if (name.split('.')[0] === type) for (const handler of handlers) handler({delegateTarget:this}); }
    modal() { return this; }
    find() { return this; }
    html() { return this; }
    attr() { return this; }
    collapse() { return this; }
    empty() { return this; }
    hide() { return this; }
    prop() { return this; }
    popover(arg) { this.popoverActive = arg !== 'destroy'; return this; }
    data() { return this.popoverActive; }
    val(value) { return value === undefined ? '' : this; }
  }
  function $(key) { if (key instanceof Element) return key; if (!elements.has(key)) elements.set(key,new Element(key)); return elements.get(key); }
  $.ajax = (...args) => { const req={args, abort(){ this.aborted=true; }}; requests.push(req); return req; };
  $.getJSON = (url) => {
    const req = { args:[url], done(fn){ this.onDone=fn; return this; },
      fail(fn){ this.onFail=fn; return this; }, abort(){ this.aborted=true; if (this.onFail) this.onFail(); } };
    requests.push(req); return req;
  };
  const watches = new Set(); let nextWatch = 0;
  const context = { $, alert(){}, console, setCookie(){}, deleteCookie(){}, navigator:{geolocation:{
    watchPosition(){ const id=nextWatch++; watches.add(id); return id; },
    clearWatch(id){ watches.delete(id); }
  }}, window:{setTimeout(fn){const id=++nextTimer;timers.set(id,fn);return id;},clearTimeout(id){timers.delete(id);}} };
  vm.createContext(context);
  function load(file, name, dependencies = {}) {
    Object.assign(context, dependencies);
    const source=fs.readFileSync(path.join(__dirname,'..','src','js','modules',file),'utf8')
      .replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];?\s*/gm,'')
      .replace('export class ','class ').replace('export function ', 'function ')
      .replace(/^export \{[^}]+\};?\s*$/gm,'') + `\nglobalThis.${name}=${name};`;
    vm.runInContext(source,context);
    return context[name];
  }
  return { $, requests, timers, watches, load, Element };
}

test('delete confirmation only handles the currently selected message', () => {
  const h=harness(), Viewer=h.load('viewer/index.js','Viewer');
  const v=new Viewer({});v.view=h.$('#view');v.confirmDelete=h.$('#confirm');
  v._deleteMessage('in','FIRST');v._deleteMessage('in','SECOND');v.confirmDelete.trigger('click');
  assert.deepEqual(h.requests.map(r=>r.args[0]),['/api/mailbox/in/SECOND']);
});

test('cancelled in-flight form polls cannot restart', () => {
  const h=harness(), Composer=h.load('composer/index.js','Composer');
  const c=new Composer('N0CALL');c.startPolling();const request=h.requests[0];
  c._forgetPolling();request.args[0].error();
  assert.equal(request.aborted,true);assert.equal(h.timers.size,0);
});

test('form polling uses the key returned to the form', () => {
  const h=harness(), Composer=h.load('composer/index.js','Composer');
  const c=new Composer('N0CALL'), key=c.startPolling();
  assert.equal(h.requests[0].args[0].url, `/api/form?forminstance=${encodeURIComponent(key)}`);
  c._forgetPolling();
  assert.equal(c.formInstanceKey, undefined);
});

test('reinitializing the form catalog does not add handlers', () => {
  const h=harness(), Catalog=h.load('form-catalog/index.js','FormCatalog');
  const catalog=new Catalog({});catalog._initFormSelect=()=>{};catalog.init();catalog.init();
  assert.equal(h.$('#updateFormsButton').handlers.click.length,1);
  assert.equal(h.$('#formSearchInput').handlers.input.length,1);
  assert.equal(h.$('#clearSearchButton').handlers.click.length,1);
});

test('late GPS errors do not start watches and watch id zero is cleared', () => {
  const h=harness(), watchPosition=h.load('position/index.js','watchPosition');
  const firstWatch=watchPosition(()=>{}), first=h.requests[0];
  firstWatch.stop();assert.equal(first.aborted,true);first.onFail();
  assert.equal(h.watches.size,0);
  const secondWatch=watchPosition(()=>{});h.requests[1].onFail();assert.equal(h.watches.has(0),true);
  secondWatch.stop();assert.equal(h.watches.size,0);
});

test('tracked prediction popovers are destroyed and released', () => {
  const h=harness(), PredictionPopover=h.load('connect-modal/prediction-popover.js','PredictionPopover');
  const popover=new PredictionPopover(), element=new h.Element('row');
  popover.attach(element,{SNR:12});assert.equal(popover.activePopovers.length,1);
  popover.destroyAll();assert.equal(popover.activePopovers.length,0);assert.equal(element.popoverActive,false);
});

test('gateway refresh ignores replaced and closed requests', () => {
  const h=harness();
  const RmslistView=h.load('connect-modal/rmslist-view.js','RmslistView', {
    PredictionPopover: class { destroyAll() {} },
    PredictionModal: class { remove() {} },
    MapView: class { reset() {} },
  });
  const view=new RmslistView(), element=h.$('#gateway');
  view.$els={container:element,tbody:element,modeSearch:element,bandSearch:element,
    spinner:element,loadMore:element,updateButton:element};
  view.updateViewButtons=()=>{};
  view.filterRmslist=()=>{};

  view.updateRmslist();
  const old=h.requests[0];
  view.updateRmslist();
  const current=h.requests[1];
  assert.equal(old.aborted,true);
  old.args[0].success([{callsign:'STALE'}]);
  old.args[0].complete();
  assert.equal(view.request,current);
  assert.equal(view.rmslistData.length,0);

  current.args[0].success([{callsign:'CURRENT'}]);
  assert.equal(view.rmslistData[0].callsign,'CURRENT');
  view.reset();
  assert.equal(current.aborted,true);
  current.args[0].success([{callsign:'LATE'}]);
  assert.equal(view.rmslistData.length,0);
});
