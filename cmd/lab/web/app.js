'use strict';

const byId = id => document.getElementById(id);
const svg = byId('graph');
const ns = 'http://www.w3.org/2000/svg';
const width = 150;
const height = 66;
let draft;
let source;
let activeDraftId = '';
let selected = 'host', shownSpan = '', shownTrace = '';
let running = false, connected = false, busy = false, querying = false, closed = false;
let labels = {}, events = [], drag = null;
const hostQuery = {name:'ci.build.eng.simul.test', type:1, timeoutMs:20000};
const rcodes = {0:'NOERROR', 1:'FORMERR', 2:'SERVFAIL', 3:'NXDOMAIN', 4:'NOTIMP', 5:'REFUSED'};
const types = {1:'A', 5:'CNAME', 12:'PTR', 28:'AAAA'};

function el(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}
function svgEl(tag, attrs, text) {
  const element = document.createElementNS(ns, tag);
  for (const [key,value] of Object.entries(attrs)) element.setAttribute(key,value);
  if (text !== undefined) element.textContent = text;
  return element;
}
function updateDraft() {
  draft.draftId = crypto.randomUUID();
  controls();
}
function error(message = '') {
  byId('error').textContent = message;
  byId('error').hidden = !message;
}
function controls() {
  for (const id of ['run','remake','stop','quit']) byId(id).disabled = !connected || busy || closed;
  byId('run').disabled ||= running;
  byId('stop').disabled ||= !running;
  const dirty = running && activeDraftId !== draft?.draftId;
  const button = byId('submit-query');
  if (button) button.disabled = !connected || !running || busy || querying || closed || dirty;
  if (byId('query-state')) byId('query-state').textContent = dirty ? 'Click Remake to apply your edits before querying.' : '';
  byId('status').textContent = closed ? 'Controller stopped' : !connected ? 'Connecting…' :
    busy ? 'Applying topology…' : running ? (dirty ? 'Running · edits pending Remake' : 'Running') : 'Stopped';
}
function graph() {
  const host = {id:'host', label:'Host', upstream:draft.entry, ...draft.host};
  const nodes = [host,...draft.nodes];
  const byNode = new Map(nodes.map(n => [n.id,n]));
  const traced = shownSpan.split('|')[0];
  const graphWidth = Math.max(900,...nodes.map(node => node.x+width+25));
  const graphHeight = Math.max(390,...nodes.map(node => node.y+height+25));
  svg.setAttribute('viewBox', `0 0 ${graphWidth} ${graphHeight}`);
  svg.style.minWidth = `${Math.max(590,graphWidth*.67)}px`;
  const lines = byId('edges');
  const fallbacks = svgEl('g',{}), routes = svgEl('g',{});
  lines.replaceChildren(fallbacks,routes);
  for (const n of nodes) {
    const groups = new Map();
    if (n.upstream) groups.set(n.upstream, [n.id === 'host' ? 'DNS' : 'default']);
    for (const rule of n.routes ?? []) {
      if (!groups.has(rule.target)) groups.set(rule.target, []);
      groups.get(rule.target).push(rule.suffix || 'name required');
    }
    for (const [target, names] of groups) {
      const next = byNode.get(target);
      if (!next) continue;
      const label = names.length === 1 ? names[0] : `${names[0]} +${names.length-1}`;
      const externalDefault = next.address !== undefined && names.length === 1 && names[0] === 'default';
      const caption = externalDefault && n.id !== 'second' ? '' : label;
      drawLine(externalDefault ? fallbacks : routes,n.x+width,n.y+height/2,next.x,next.y+height/2,
        false,caption,names,externalDefault);
    }
  }
  if (drag?.link) {
    const n = byNode.get(drag.id);
    drawLine(lines,n.x+width,n.y+height/2,drag.end.x,drag.end.y,true);
  }
  const container = byId('nodes');
  container.replaceChildren();
  for (const n of nodes) {
    const status = [...events].reverse().find(e => e.node === n.id && (e.kind === 'ready' || e.kind === 'exit'))?.kind;
    const endpoint = n.id === 'host' ? 'DNS client' : n.address || `127.0.0.1:${n.port}`;
    const sub = running && status === 'exit' ? 'Process exited' : endpoint;
    const g = svgEl('g', {transform:`translate(${n.x} ${n.y})`, 'data-node':n.id,
      tabindex:0, role:'button', 'aria-label':`${n.label}, ${sub}`,
      class:['node',n.id===selected?'is-selected':'',n.id===traced?'is-traced':'',n.id==='host'?'is-host':'',n.address!==undefined?'is-external':''].join(' ')});
    const kind = n.id === 'host' ? 'CLIENT' : n.address !== undefined ? 'EXTERNAL' : 'RESOLVER';
    g.append(svgEl('title',{},`${n.label} · ${sub}`), svgEl('rect',{width,height}),
      svgEl('path',{d:`M1 1 H${width-1} V19 H1 Z`,class:'node-header'}),
      svgEl('text',{x:9,y:14,class:'node-kind'},kind),
      svgEl('text',{x:9,y:38},short(n.label,16)),
      svgEl('text',{x:9,y:55,class:'node-address'},short(sub,19)));
    if (n.address === undefined) g.append(svgEl('circle',{cx:width,cy:height/2,r:8,'data-link':n.id}));
    if (running && status === 'ready') g.append(svgEl('circle',{cx:width-12,cy:10,r:4,class:'ready-dot'}));
    container.append(g);
  }
}
function short(text,max) { return text.length > max ? text.slice(0,max-1)+'…' : text; }
function drawLine(parent,x1,y1,x2,y2,preview=false,label='',names=[],fallback=false) {
  const curve = Math.max(26,Math.abs(x2-x1)/2);
  const path = svgEl('path',{class:preview?'edge preview':fallback?'edge fallback':'edge', d:`M${x1} ${y1} C${x1+curve} ${y1},${x2-curve} ${y2},${x2} ${y2}`});
  if (names.length) path.append(svgEl('title',{},names.join(', ')));
  parent.append(path);
  if (label) {
    const room = Math.max(4,Math.floor((Math.abs(x2-x1)-7)/7.7));
    const caption = svgEl('text',{x:(x1+x2)/2,y:(y1+y2)/2-7,class:'edge-label','text-anchor':'middle'},short(label,room));
    caption.append(svgEl('title',{},names.join(', ')));
    parent.append(caption);
  }
}
function point(e, inverse = svg.getScreenCTM().inverse()) {
  const p = svg.createSVGPoint();
  p.x = e.clientX; p.y = e.clientY;
  return p.matrixTransform(inverse);
}
svg.addEventListener('pointerdown', e => {
  const target = e.target.closest('[data-node]');
  if (!target || e.button !== 0) return;
  e.preventDefault();
  const id = target.dataset.node;
  const n = id === 'host' ? draft.host : draft.nodes.find(n => n.id === id);
  const inverse = svg.getScreenCTM().inverse();
  const p = point(e, inverse);
  drag = {id, start:p, end:p, x:n.x, y:n.y, bounds:{width:svg.viewBox.baseVal.width,height:svg.viewBox.baseVal.height}, inverse, link:!!e.target.dataset.link, moved:false};
  svg.setPointerCapture(e.pointerId);
  selected = id;
  graph();
  properties();
});
svg.addEventListener('pointermove', e => {
  if (!drag) return;
  const p = point(e,drag.inverse);
  drag.end = p;
  const dx = p.x-drag.start.x, dy = p.y-drag.start.y;
  if (Math.hypot(dx,dy) > 3) drag.moved = true;
  if (drag.moved && !drag.link) {
    const n = drag.id === 'host' ? draft.host : draft.nodes.find(n => n.id === drag.id);
    n.x = Math.max(8,Math.min(drag.bounds.width-width-15,drag.x+dx));
    n.y = Math.max(8,Math.min(drag.bounds.height-height-15,drag.y+dy));
  }
  graph();
});
svg.addEventListener('pointerup', e => {
  if (!drag) return;
  let addedRoute = false;
  if (drag.link) {
    const target = document.elementFromPoint(e.clientX,e.clientY)?.closest('[data-node]')?.dataset.node;
    if (target && target !== 'host' && target !== drag.id &&
        (drag.id !== 'host' || draft.nodes.find(n=>n.id===target).address === undefined)) {
      if (drag.id === 'host') draft.entry = target;
      else {
        const node = draft.nodes.find(n => n.id === drag.id);
        if (!node.upstream && node.routes.length === 0) node.upstream = target;
        else if (node.upstream !== target && !node.routes.some(rule=>rule.target===target)) {
          node.routes.push({suffix:'',target});
          addedRoute = true;
        } else {
          drag = null; graph(); properties(); return;
        }
      }
      updateDraft();
    }
  }
  drag = null;
  graph();
  properties();
  if (addedRoute) byId('properties').querySelector('.route-row:last-child input')?.focus();
});
svg.addEventListener('pointercancel', () => { drag = null; graph(); });
svg.addEventListener('keydown', e => {
  const node = e.target.closest('[data-node]');
  if (node && (e.key === 'Enter' || e.key === ' ')) {
    e.preventDefault();
    selected = node.dataset.node;
    graph();
    properties();
    byId('properties').querySelector('input,select,button')?.focus();
  }
});

let fieldID = 0;
function field(parent,label,control,callback) {
  const wrapper = el('label',undefined,control.type==='checkbox'?'field checkbox':'field');
  const caption = el('span',label);
  caption.id = `field-caption-${++fieldID}`;
  control.setAttribute('aria-labelledby',caption.id);
  wrapper.append(caption,control);
  control.addEventListener('input',() => callback(control.type==='checkbox' ? control.checked : control.value));
  parent.append(wrapper);
}
function input(value,type='text') {
  const control = el('input');
  control.type = type;
  if (type === 'checkbox') control.checked = !!value;
  else control.value = value ?? '';
  if (type === 'number') { control.min = '0'; control.step = '1'; }
  return control;
}
function select(options,value) {
  const control = el('select');
  for (const [id,label] of options) {
    const option = el('option',label);
    option.value = id;
    control.append(option);
  }
  control.value = value;
  return control;
}
function properties() {
  const panel = byId('properties');
  panel.replaceChildren();
  const options = draft.nodes.map(n => [n.id,n.label]);
  if (selected === 'host') {
    panel.append(el('h2','Host','inspector-title'));
    const form = el('form');
    field(form,'Resolver',select([['','Choose a resolver'],...options.filter(([id]) => draft.nodes.find(n=>n.id===id).address === undefined)],draft.entry),v=>{draft.entry=v;updateDraft();graph();});
    const name = input(hostQuery.name);
    name.required = true;
    field(form,'DNS name',name,v=>hostQuery.name=v);
    field(form,'Record type',select([[1,'A'],[28,'AAAA'],[12,'PTR']],hostQuery.type),v=>hostQuery.type=Number(v));
    field(form,'Host timeout (ms)',input(hostQuery.timeoutMs,'number'),v=>hostQuery.timeoutMs=Number(v));
    const button = el('button','Query','primary');
    button.id = 'submit-query';
    const state=el('p',undefined,'subtle');
    state.id='query-state';
    form.append(button,state);
    form.addEventListener('submit',query);
    panel.append(form);
    controls();
    return;
  }
  const node = draft.nodes.find(n => n.id === selected);
  if (!node) { selected = 'host'; properties(); return; }
  panel.append(el('h2',node.address !== undefined ? 'External upstream' : 'Resolver','inspector-title'));
  const update = key => value => {
    node[key] = ['port','delayMs','timeoutMs'].includes(key) ? Number(value) : value;
    updateDraft();
    graph();
  };
  field(panel,'Label',input(node.label),update('label'));
  if (node.address !== undefined) field(panel,'Address (IP:port)',input(node.address),update('address'));
  else {
    field(panel,'UDP port',input(node.port,'number'),update('port'));
    field(panel,'Default upstream',select([['','None'],...options.filter(([id])=>id!==node.id)],node.upstream),update('upstream'));
    routeEditor(panel,node,options);
    field(panel,'Forwarding delay (ms)',input(node.delayMs,'number'),update('delayMs'));
    field(panel,'Upstream timeout (ms)',input(node.timeoutMs,'number'),update('timeoutMs'));
    field(panel,'Enable cache',input(node.cache,'checkbox'),update('cache'));
    const records = el('textarea');
    records.spellcheck = false;
    records.value = node.records;
    field(panel,'Records (JSON)',records,update('records'));
  }
  const remove = el('button','Remove node','danger');
  remove.addEventListener('click',()=>{
    draft.nodes = draft.nodes.filter(n=>n.id!==node.id);
    if (draft.entry===node.id) draft.entry='';
    for (const n of draft.nodes) {
      if (n.upstream===node.id) n.upstream='';
      if (n.routes) n.routes=n.routes.filter(route=>route.target!==node.id);
    }
    selected='host'; updateDraft(); graph(); properties();
  });
  panel.append(remove);
}
function routeEditor(panel,node,options) {
  const section=el('fieldset',undefined,'route-editor');
  section.append(el('legend','Domain routes'));
  const list=el('div');
  const targets=[['','Choose resolver'],...options.filter(([id])=>id!==node.id)];
  for (const [index,rule] of node.routes.entries()) {
    const row=el('div',undefined,'route-row');
    const suffix=input(rule.suffix);
    suffix.placeholder='example.test';
    const target=select(targets,rule.target);
    field(row,'Domain suffix',suffix,v=>{rule.suffix=v;updateDraft();graph();});
    field(row,'Target',target,v=>{rule.target=v;updateDraft();graph();});
    const remove=el('button','Remove route');
    remove.setAttribute('aria-label',`Remove route ${index+1}`);
    remove.onclick=()=>{node.routes.splice(index,1);updateDraft();graph();properties();};
    row.append(remove);
    list.append(row);
  }
  const add=el('button','Add domain route');
  add.disabled=node.routes.length>=64;
  add.onclick=()=>{
    node.routes.push({suffix:'',target:''});
    updateDraft(); properties();
    byId('properties').querySelector('.route-row:last-child input')?.focus();
  };
  section.append(list,add);
  panel.append(section);
}
function add(external) {
  if (draft.nodes.length >= 20) { error('The lab supports up to 20 nodes.'); return; }
  let port = 5353;
  while (draft.nodes.some(n=>n.port===port)) port++;
  const n = {id:crypto.randomUUID(),label:external?'External upstream':`Resolver ${port}`,
    x:35+(draft.nodes.length%4)*185,y:45+Math.floor(draft.nodes.length%8/4)*80};
  Object.assign(n,external?{address:'1.1.1.1:53'}:{port,upstream:'',routes:[],delayMs:1000,timeoutMs:10000,records:'{}'});
  draft.nodes.push(n);
  selected=n.id; updateDraft(); graph(); properties();
}
function arrange() {
  const nodes=[{id:'host',upstream:draft.entry,position:draft.host},...draft.nodes.map(n=>({...n,position:n}))];
  const incoming=new Map(nodes.map(n=>[n.id,0]));
  const level=new Map(nodes.map(n=>[n.id,0]));
  const links=new Map(nodes.map(n=>[n.id,[...new Set([n.upstream,...(n.routes??[]).map(r=>r.target)])].filter(id=>incoming.has(id))]));
  for (const targets of links.values()) for (const id of targets) incoming.set(id,incoming.get(id)+1);
  const byNode=new Map(nodes.map(n=>[n.id,n]));
  const queue=nodes.filter(n=>!incoming.get(n.id));
  for (let i=0; i<queue.length; i++) {
    const id=queue[i].id;
    for (const next of links.get(id)) {
      level.set(next,Math.max(level.get(next),level.get(id)+1));
      incoming.set(next,incoming.get(next)-1);
      if (incoming.get(next)===0) queue.push(byNode.get(next));
    }
  }
  if (queue.length!==nodes.length) { error('Remove forwarding cycles before arranging the graph.'); return; }
  const columns=new Map();
  for (const n of nodes) {
    const k=level.get(n.id);
    if (!columns.has(k)) columns.set(k,[]);
    columns.get(k).push(n.position);
  }
  const canvas=Math.max(360,Math.max(...[...columns.values()].map(items=>items.length))*103);
  for (const [column,items] of columns) {
    items.forEach((n,i)=>{n.x=30+column*224;n.y=Math.round((canvas-items.length*103)/2)+i*103+18;});
  }
  error(); graph();
}
byId('arrange').onclick=arrange;
byId('add-resolver').onclick=()=>add(false);
byId('add-external').onclick=()=>add(true);

async function post(action,data) {
  const response = await fetch('/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  if (!response.ok) throw new Error((await response.text()).trim());
  if (response.status !== 204) return response.json();
}
function config() {
  return {entry:draft.entry,draftId:draft.draftId,nodes:draft.nodes.map(({x,y,records,...n}) => {
    if (n.address === '') throw new Error(`${n.label}: enter an external address.`);
    if (records !== undefined) {
      try { n.records=JSON.parse(records); }
      catch { throw new Error(`${n.label}: invalid records JSON.`); }
    }
    return n;
  })};
}
for (const action of ['run','stop','remake','quit']) byId(action).onclick=async()=>{
  busy=true; error(); controls();
  try {
    const starting = action==='run' || action==='remake';
    const payload = starting ? config() : {};
    await post(action,payload);
    if (starting) {
      labels=Object.fromEntries(payload.nodes.map(n=>[n.id,n.label]));
      running=true; activeDraftId=payload.draftId;
    } else {
      running=false;
      if (action==='quit') { closed=true; source.close(); }
    }
  } catch (err) { error(err.message); }
  finally { busy=false; controls(); }
};
async function query(e) {
  e.preventDefault();
  if (!running || querying || busy || activeDraftId !== draft.draftId) return;
  querying=true; error(); controls();
  try {
    const result=await post('query',{...hostQuery,draftId:draft.draftId});
    shownTrace=result.span;
    shownSpan='';
    traces();
    graph();
  } catch (err) { error(err.message); }
  finally { querying=false; controls(); }
}

const keyOf = wire => JSON.stringify([wire.source,wire.target,wire.id]);
const spanOf = (node,id) => node+'|'+id;
const typeName = type => types[type] ?? `TYPE${type}`;
const outcome = event => event?.rcode !== undefined ? rcodes[event.rcode] ?? `RCODE ${event.rcode}` :
  event?.status ? event.status : 'Pending';
const ms = value => `${Math.max(0,Math.round(value)).toLocaleString()} ms`;
function traces() {
  const spans = new Map(), sends = new Map(), roots = [];
  for (const event of events) {
    if (!event.span) continue;
    const id = spanOf(event.node,event.span);
    let span = spans.get(id);
    if (!span) { span={id,children:[],notes:[]}; spans.set(id,span); }
    if (event.kind==='host' || event.kind==='receive' || event.kind==='forward' || event.kind==='delay') {
      span.start=event;
      if (event.kind==='host') {
        roots.push(span);
        sends.set(keyOf(event.wire),span);
      }
    } else if (event.kind==='sent') {
      span.sent=event;
      sends.set(keyOf(event.wire),span);
    } else if (event.kind==='finish') span.finish=event;
    else span.notes.push(event);
  }
  for (const span of spans.values()) {
    const start = span.start;
    if (!start) continue;
    const parent = start.parent ? spans.get(spanOf(start.node,start.parent)) :
      start.kind==='receive' ? sends.get(keyOf(start.wire)) : undefined;
    if (parent && parent!==span) parent.children.push(span);
  }
  roots.sort((a,b)=>Date.parse(b.start.at)-Date.parse(a.start.at));
  const list = byId('trace-list'), body = byId('waterfall');
  list.replaceChildren(); body.replaceChildren();
  byId('trace-count').textContent = roots.length ? `${roots.length} lookup${roots.length===1?'':'s'}` : '';
  if (!roots.length) {
    list.append(el('p','Queries from Host appear here.','subtle'));
    return;
  }
  let root = roots.find(s=>s.start.span===shownTrace);
  if (!root) {
    root=roots[0];
    // The HTTP result can arrive before the event stream delivers its span.
    if (!querying) shownTrace=root.start.span;
  }
  for (const item of roots) {
    const button=el('button');
    button.setAttribute('aria-pressed',item===root);
    button.append(el('strong',`${typeName(item.start.type)} ${item.start.name}`),
      el('span',outcome(item.finish)+(item.finish?' · '+ms(Date.parse(item.finish.at)-Date.parse(item.start.at)):''),'subtle'));
    button.onclick=()=>{shownTrace=item.start.span;shownSpan='';traces();graph();};
    list.append(button);
  }

  const flat=[], visited=new Set();
  function visit(span,depth) {
    if (visited.has(span.id)) return;
    visited.add(span.id);
    flat.push({span,depth});
    for (const child of span.children) visit(child,depth+1);
  }
  visit(root,0);
  const origin=Date.parse(root.start.at);
  const end=Math.max(origin+1,...flat.map(({span})=>Date.parse(span.finish?.at ?? span.sent?.at ?? span.start.at)));
  const duration=end-origin;
  body.append(el('h3',root.start.name+' · '+outcome(root.finish),'trace-title'));
  const axis=el('div',undefined,'axis');
  const ticks=el('div',undefined,'ticks');
  const intervals = Math.min(4,duration);
  for (let i=0;i<=intervals;i++) ticks.append(el('span',ms(duration*i/intervals)));
  axis.append(el('span'),ticks);
  body.append(axis);
  for (const {span,depth} of flat) {
    const {start,finish,sent}=span;
    const begin=Date.parse(sent?.at ?? start.at);
    const finishAt=Date.parse(finish?.at ?? sent?.at ?? start.at);
    const title=start.kind==='delay'?'Forwarding delay':start.kind==='forward'?('Upstream '+start.detail):
      start.kind==='host'?'Host query':(labels[start.node] ?? draft.nodes.find(n=>n.id===start.node)?.label ?? start.node);
    const row=el('button',undefined,'span-row');
    row.setAttribute('aria-pressed',shownSpan===span.id);
    const label=el('span',title,'span-label');
    label.style.setProperty('--depth',Math.min(depth,5)*.65+'rem');
    const track=el('span',undefined,'track'), bar=el('span',undefined,'bar');
    if (start.kind==='delay') bar.classList.add('delay');
    else if (finish && (finish.status!=='reply' || finish.rcode===2)) bar.classList.add('failed');
    bar.style.left=Math.max(0,(begin-origin)/duration*100)+'%';
    bar.style.width=Math.max(0,(finishAt-begin)/duration*100)+'%';
    track.append(bar);
    row.append(label,track);
    const summary=start.kind==='delay'?ms(finishAt-begin):outcome(finish)+(finish?' · '+ms(finishAt-begin):'');
    row.setAttribute('aria-label',title+' · '+summary);
    label.append(el('small',' · '+summary,'subtle'));
    row.onclick=()=>{shownSpan=span.id;traces();graph();};
    body.append(row);
    if (shownSpan===span.id) {
      const notes=span.notes.map(e=>e.kind === 'route' ? `Route: ${e.detail} → ${e.status}` : `${e.kind} ${e.status}`);
      const wire=start.wire ?? sent?.wire;
      if (wire) notes.push(`${wire.source} → ${wire.target} · DNS ID ${wire.id}`);
      if (finish?.detail) notes.push(finish.detail);
      for (const answer of finish?.answers ?? []) {
        notes.push(`${answer.name}  ${typeName(answer.type)}  ${answer.value}  TTL ${answer.ttl}s`);
      }
      if (notes.length) body.append(el('pre',notes.join('\n'),'detail'));
    }
  }
}

async function initialize() {
  try {
    const response = await fetch('/api/demo');
    if (!response.ok) throw new Error('Could not load the starter topology.');
    const demo = await response.json();
    draft = {entry:demo.entry, draftId:crypto.randomUUID(), host:{x:30,y:160}, nodes:demo.nodes.map(n => {
      if (n.address) return {id:n.id,label:n.label,address:n.address,x:30,y:160};
      const {address, ...resolver} = n;
      return {...resolver,routes:n.routes ?? [],records:JSON.stringify(n.records,null,2),x:30,y:160};
    })};
    arrange();
    properties();
    traces();
    for (const id of ['arrange','add-resolver','add-external']) byId(id).disabled = false;
    source = new EventSource('/api/events');
    source.onmessage = receiveEvents;
    source.onerror = ()=>{ connected=false; controls(); };
    controls();
  } catch (err) {
    byId('status').textContent = 'Setup failed';
    error(err.message);
  }
}

function receiveEvents(e) {
  const data=JSON.parse(e.data);
  connected=true; running=data.running; activeDraftId=data.draftId;
  if (data.reset) { events=[]; shownSpan=''; }
  const incoming = data.events ?? [];
  if (querying) {
    const latest = incoming.findLast(event => event.kind === 'host');
    if (latest) { shownTrace = latest.span; shownSpan = ''; }
  }
  events.push(...incoming);
  if (events.length>4096) events=events.slice(-4096);
  if (!drag) graph();
  traces(); controls();
}

initialize();
