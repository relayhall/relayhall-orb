const {execFileSync}=require('node:child_process');const fs=require('node:fs');
fs.mkdirSync('.classic-test-build',{recursive:true});fs.writeFileSync('.classic-test-build/package.json','{"type":"commonjs"}');
execFileSync('node_modules/.bin/tsc',['src/designs/classic/telemetry.ts','src/designs/classic/route.ts','src/designs/classic/theme.ts','src/designs/classic/motion.ts','src/designs/classic/engine/OrbDirector.ts','src/designs/classic/engine/OrbEngine.ts','src/designs/classic/components/OrbDisclosure.tsx','--outDir','.classic-test-build','--module','commonjs','--target','es2020','--jsx','react-jsx','--esModuleInterop','--skipLibCheck'],{stdio:'inherit'});
const assert=require('node:assert/strict');const {projectOrb,acceptMessage,subscribeBridge}=require('../.classic-test-build/telemetry.js');const {resolveOrbRoute,subscribeOrbRoute}=require('../.classic-test-build/route.js');const {OrbDirector}=require('../.classic-test-build/engine/OrbDirector.js');
const {themeStylesheetHref,readHostTheme,isHostTheme}=require('../.classic-test-build/theme.js');const {resolveReducedMotion,REDUCED_MOTION_QUERY}=require('../.classic-test-build/motion.js');
const {OrbReading,activitySentence,statusSummary,dotModifier,offersDetails,ORB_DETAILS_ID,DETAILS_MIN_WIDTH,DETAILS_MIN_HEIGHT,DETAILS_WIDTH_QUERY,DETAILS_WITHHELD_NOTICE,REAL_SIDEBAR_FRAME}=require('../.classic-test-build/components/OrbDisclosure.js');
const React=require('react');const {renderToString}=require('react-dom/server');
let count=0;function test(name,fn){fn();count++;console.log('PASS '+name)}
const now=Date.now();const session=(id,state='active')=>({sessionRef:id,connectorId:'c',sourceProduct:'codex',state,lastSeenAt:new Date(now).toISOString()});const bridge={schemaVersion:'rh.plugin.bridge/1',observedAt:new Date(now).toISOString(),sessions:[session('a')]};
test('fixed routes resolve under proxy and standalone bases',()=>{for(const [path,base,expected] of [['/api/plugins/nim-orb/','./','/'],['/api/dev/plugins/nim-orb/avatar','./','/avatar'],['/nested/plugins/nim-orb/fullscreen/','./','/fullscreen'],['/avatar','./','/avatar'],['/orb-dev/fullscreen','/orb-dev/','/fullscreen'],['/orb-dev/','/orb-dev/','/']])assert.equal(resolveOrbRoute(path,base),expected);for(const [path,base] of [['/api/plugins/nim-orb/other','./'],['/orb-dev/other','/orb-dev/'],['/not-nim-orb/avatar','/orb-dev/'],['/api/plugins/nim-orb-evil/avatar','./']])assert.equal(resolveOrbRoute(path,base),null)});
test('browser back and forward route changes unsubscribe cleanly',()=>{let handler;let removed=false;const seen=[];const target={location:{pathname:'/api/plugins/nim-orb/'},addEventListener:(type,fn)=>{assert.equal(type,'popstate');handler=fn},removeEventListener:(type,fn)=>{removed=type==='popstate'&&fn===handler}};const stop=subscribeOrbRoute(target,'./',route=>seen.push(route));target.location.pathname='/api/plugins/nim-orb/avatar';handler();target.location.pathname='/api/plugins/nim-orb/fullscreen';handler();assert.deepEqual(seen,['/avatar','/fullscreen']);stop();assert.ok(removed)});
test('source, origin, version and plugin binding',()=>{const parent={};const e={origin:'https://host',source:parent,data:{type:'relayhall-plugin-data',version:1,plugin:'nim-orb',payload:bridge}};assert.ok(acceptMessage(e,e.origin,parent));for(const bad of [{...e,origin:'http://localhost:3000'},{...e,source:{}},{...e,data:{...e.data,version:2}},{...e,data:{...e.data,plugin:'other'}}])assert.equal(acceptMessage(bad,'https://host',parent),null)});
test('unknown signals, truthful activity, cap and session identity',()=>{let v=projectOrb(bridge,now,now);assert.equal(v.active,1);assert.equal(v.queue,null);assert.equal(v.throughput,null);v=projectOrb({...bridge,sessions:Array.from({length:12},(_,i)=>session('a'+i))},now,now);assert.equal(v.active,12);assert.equal(v.overflow,5);assert.equal(v.payload.agents.length,7);assert.equal(projectOrb({...bridge,sessions:[session('a'),{...session('a'),connectorId:'d'}]},now,now).active,2)});
test('stale, offline and terminal state stay distinct',()=>{assert.equal(projectOrb(null,0,now).state,'offline');assert.equal(projectOrb(bridge,now-31000,now).state,'offline');assert.equal(projectOrb({...bridge,sessions:[session('a','stale')]},now,now).state,'stale');assert.equal(projectOrb({...bridge,sessions:[session('a','finished')]},now,now).state,'idle');assert.equal(projectOrb({...bridge,sessions:undefined},now,now).active,null)});
test('bridge listener is removed, older frames cannot replace current data',()=>{let handler;let removed=false;let updates=[];const parent={postMessage:(m,o)=>{assert.equal(o,'https://host');assert.equal(m.version,1)}};const target={location:{origin:'https://host'},parent,addEventListener:(n,f)=>handler=f,removeEventListener:(n,f)=>{removed=f===handler}};const stop=subscribeBridge(target,(b)=>updates.push(b));const send=b=>handler({origin:'https://host',source:parent,data:{type:'relayhall-plugin-data',version:1,plugin:'nim-orb',payload:b}});send(bridge);send({...bridge,observedAt:new Date(now-10000).toISOString()});assert.equal(updates.length,1);stop();assert.ok(removed);assert.equal(updates.at(-1),null)});
test('single authoritative removal retires children without another payload',()=>{const d=new OrbDirector({mode:'avatar',seed:1});d.applyStatus(projectOrb(bridge,now,now).payload);for(let i=0;i<200;i++)d.tick(.05);assert.equal(d.getChildCount(),1);d.applyStatus(projectOrb({...bridge,sessions:[]},now,now).payload);for(let i=0;i<600;i++)d.tick(.05);assert.equal(d.getChildCount(),0)});
test('feed silence drains stale children',()=>{const d=new OrbDirector({mode:'avatar',seed:1});d.applyStatus(projectOrb(bridge,now,now).payload);for(let i=0;i<800;i++)d.tick(.05);assert.equal(d.getChildCount(),0)});
test('source-qualified fresh metrics blend without summing independent reporters',()=>{const source={connectorId:'c',sourceProduct:'gpu-gateway'};const metric={value:4,unit:'jobs',source,observedAt:new Date(now).toISOString()};const metrics={schemaVersion:'rh.plugin.metrics/1',source,observedAt:new Date(now).toISOString(),queue:metric,throughput:{...metric,value:2,unit:'jobs/minute',windowSeconds:60}};let v=projectOrb({...bridge,metricsSources:{truncated:false,sources:[metrics]}},now,now);assert.equal(v.queue,4);assert.equal(v.throughput,2);assert.ok(v.energy>0);const other={...metrics,source:{...source,connectorId:'other'}};v=projectOrb({...bridge,metricsSources:{truncated:false,sources:[metrics,other]}},now,now);assert.equal(v.queue,null);v=projectOrb({...bridge,metricsSources:{truncated:false,sources:[metrics,other]}},now,now,JSON.stringify(['c','gpu-gateway']));assert.equal(v.queue,4);});
test('wrong units, stale metrics and invalid rates stay unknown',()=>{const source={connectorId:'c',sourceProduct:'gpu'};const m={value:5,unit:'jobs/minute',observedAt:new Date(now-91000).toISOString(),source,windowSeconds:60};const v=projectOrb({...bridge,metrics:{schemaVersion:'rh.plugin.metrics/1',queue:m,throughput:m}},now,now);assert.equal(v.queue,null);assert.equal(v.throughput,null);});
test('capped session projection is explicit',()=>{assert.equal(projectOrb({...bridge,sessions:Array.from({length:200},(_,i)=>session('s'+i))},now,now).capped,true);});
test('avatar child geometry stays inside circular mask during cursor motion',()=>{const d=new OrbDirector({mode:'avatar',seed:2});d.setCanvasWorld(1,1);d.applyStatus(projectOrb({...bridge,sessions:Array.from({length:7},(_,i)=>session('s'+i))},now,now).payload);for(let i=0;i<400;i++){d.setMouse(Math.sin(i/20)*.4,Math.cos(i/20)*.4,true);d.tick(.05);for(let slot=1;slot<8;slot++){if(d.blobData[slot*4+1]>0)assert.ok(Math.hypot(d.blobPos[slot*2],d.blobPos[slot*2+1])+d.blobData[slot*4]<=.50001);}}});

// ---- sidebar UX repair (UI-01 / UI-02) --------------------------------------
// These render the component that actually ships, with react-dom/server. The
// live counterparts — pixels, focus order, one poller, one bridge — are in
// tests/dom-drill.mjs, which needs a browser and says so.

// The component asks the browser how big its frame is. `renderToString` runs
// only the state initialiser, so a stub window is enough to render either side
// of the size rule through the SHIPPED code path rather than a test-only flag.
function viewportIs(w,h){global.window={matchMedia:(q)=>{assert.equal(q,DETAILS_WIDTH_QUERY);return {matches:w>=DETAILS_MIN_WIDTH&&h>=DETAILS_MIN_HEIGHT,addEventListener(){},removeEventListener(){}};}};}
viewportIs(REAL_SIDEBAR_FRAME.width,REAL_SIDEBAR_FRAME.height);
const render=(props)=>renderToString(React.createElement(OrbReading,{sources:[],...props}));
test('the REAL measured sidebar layout is on the offered side of the size rule',()=>{
  // 237x160, measured in the parent's own browser against the running host —
  // not 280-2x16=248, which is what the stylesheet computes to and what an
  // earlier threshold was derived from. That threshold (240) put the real
  // layout on the WITHHELD side and suppressed the whole of UI-02 in the
  // ordinary case while every synthetic fixture still passed. This assertion
  // is the one that has to fail if that is ever reintroduced.
  assert.equal(REAL_SIDEBAR_FRAME.width,237);
  assert.equal(REAL_SIDEBAR_FRAME.height,160);
  assert.ok(REAL_SIDEBAR_FRAME.width>=DETAILS_MIN_WIDTH,
    `the real sidebar width ${REAL_SIDEBAR_FRAME.width} is under the ${DETAILS_MIN_WIDTH}px threshold, so the disclosure is withheld in the layout the owner actually uses`);
  assert.ok(REAL_SIDEBAR_FRAME.height>=DETAILS_MIN_HEIGHT,
    `the real sidebar height ${REAL_SIDEBAR_FRAME.height} is under the ${DETAILS_MIN_HEIGHT}px threshold`);
  assert.equal(offersDetails(true,REAL_SIDEBAR_FRAME.width>=DETAILS_MIN_WIDTH&&REAL_SIDEBAR_FRAME.height>=DETAILS_MIN_HEIGHT),true);
});

const unknownView=projectOrb({...bridge,sessions:undefined},now,now);
const zeroView=projectOrb({...bridge,sessions:[]},now,now);
const activeView=projectOrb(bridge,now,now);

test('unknown activity is never rendered, labelled or dotted as zero',()=>{
  assert.equal(unknownView.active,null);assert.equal(zeroView.active,0);
  assert.equal(activitySentence(unknownView),'Activity unknown');
  assert.equal(activitySentence(zeroView),'0 observed active sessions');
  assert.equal(activitySentence(activeView),'1 observed active session');
  const unknownHtml=render({compact:true,view:unknownView});
  assert.ok(unknownHtml.includes('Activity unknown'),'unknown reading missing');
  assert.ok(!/\d+ observed/.test(unknownHtml),'a count leaked into the unknown reading: '+unknownHtml.slice(0,400));
  const zeroHtml=render({compact:true,view:zeroView});
  assert.ok(zeroHtml.includes('0 observed active sessions'),'zero reading missing');
  // ...and the two are told apart by SHAPE, not only by hue.
  assert.equal(dotModifier(zeroView.state),'idle');
  assert.equal(dotModifier(unknownView.state),'unsure');
  assert.notEqual(dotModifier(zeroView.state),dotModifier(unknownView.state));
  assert.ok(unknownHtml.includes('orb-chip__dot--unsure'),'unknown dot modifier missing');
  assert.ok(zeroHtml.includes('orb-chip__dot--idle'),'zero dot modifier missing');
  for(const state of ['stale','offline','unknown'])assert.equal(dotModifier(state),'unsure');
});

test('the compact widget renders no permanent prose, only the disclosure',()=>{
  const visible=(html)=>{const cut=html.indexOf('<div class="orb-panel"');assert.ok(cut>0,'panel not found in '+html.slice(0,200));return html.slice(0,cut).replace(/<[^>]*>/g,'').replace(/&[^;]+;/g,'').trim();};
  assert.equal(visible(render({compact:true,view:zeroView})),'');
  assert.equal(visible(render({compact:true,view:unknownView})),'');
  // Negative control: the same extraction DOES see the full page's prose, so
  // the empty result above is a measurement and not a broken selector.
  const full=visible(render({compact:false,view:zeroView}));
  assert.ok(full.includes('Idle')&&full.includes('0 observed active sessions')&&full.includes('Telemetry details'),'extraction found nothing in the full page either: '+JSON.stringify(full));
  // The reading still exists permanently — as the control's accessible name.
  assert.equal(statusSummary(zeroView),'Idle · 0 observed active sessions');
  assert.ok(render({compact:true,view:zeroView}).includes('Idle · 0 observed active sessions'));
});

test('the disclosure is a real button bound to a hidden panel',()=>{
  const html=render({compact:true,view:zeroView});
  assert.ok(!html.includes('<details'),'hover-only <details> still present');
  assert.match(html,/<button [^>]*type="button"/);
  assert.match(html,/aria-expanded="false"/);
  const controls=/aria-controls="([^"]+)"/.exec(html);
  assert.ok(controls,'aria-controls missing');
  assert.equal(controls[1],ORB_DETAILS_ID);
  assert.ok(html.includes(`id="${controls[1]}"`),'aria-controls points at no element');
  assert.match(html,new RegExp(`<div class="orb-panel" id="${ORB_DETAILS_ID}"[^>]*tabindex="0"[^>]*hidden`));
  assert.match(html,/aria-label="[^"]*\. Show telemetry details"/);
  assert.match(html,/title="Idle · 0 observed active sessions"/);
});

test('below the minimum frame size the disclosure is withheld, not offered unreadably',()=>{
  assert.equal(offersDetails(true,true),true);
  assert.equal(offersDetails(true,false),false);
  assert.equal(offersDetails(false,false),true,'the full pages always offer the panel');
  // The layout the owner actually has, MEASURED from the real host, must be on
  // the offered side with room to spare. A rule derived from a width computed
  // out of the stylesheet (280-2x16=248) put 237 on the withheld side and
  // suppressed the whole of UI-02 in the ordinary case.
  assert.ok(REAL_SIDEBAR_FRAME.width>=DETAILS_MIN_WIDTH&&REAL_SIDEBAR_FRAME.height>=DETAILS_MIN_HEIGHT,
    `the real sidebar frame ${REAL_SIDEBAR_FRAME.width}x${REAL_SIDEBAR_FRAME.height} is below the ${DETAILS_MIN_WIDTH}x${DETAILS_MIN_HEIGHT} threshold, so the disclosure would be withheld in the layout the owner uses`);
  viewportIs(REAL_SIDEBAR_FRAME.width,REAL_SIDEBAR_FRAME.height);
  assert.match(render({compact:true,view:unknownView}),/<button [^>]*type="button"/,'the REAL sidebar width must offer the disclosure');
  viewportIs(80,160);
  const narrow=render({compact:true,view:unknownView});
  assert.ok(!narrow.includes('<button'),'a button that opens nothing is still offered: '+narrow.slice(0,300));
  assert.ok(!narrow.includes(ORB_DETAILS_ID),'the panel is still in the document at rail width');
  assert.ok(!narrow.includes('aria-controls'),'aria-controls survives with no target');
  assert.match(narrow,/role="img"/);
  // Still honest, and it says why there is nothing to press.
  assert.ok(narrow.includes('Activity unknown'),'the reading was dropped along with the panel');
  assert.ok(narrow.includes(DETAILS_WITHHELD_NOTICE),'no plain statement of what is withheld');
  assert.ok(narrow.includes('orb-chip__dot--unsure'),'unknown loses its ring at rail width');
  viewportIs(DETAILS_MIN_WIDTH,DETAILS_MIN_HEIGHT);
  const wide=render({compact:true,view:unknownView});
  assert.match(wide,/<button [^>]*type="button"/,'the boundary size must OFFER the panel');
  assert.ok(wide.includes(ORB_DETAILS_ID));
  // Both boundaries, one pixel under, from each axis independently.
  viewportIs(DETAILS_MIN_WIDTH-1,DETAILS_MIN_HEIGHT);
  assert.ok(!render({compact:true,view:unknownView}).includes('<button'),'one pixel under the width boundary still offers it');
  viewportIs(DETAILS_MIN_WIDTH,DETAILS_MIN_HEIGHT-1);
  assert.ok(!render({compact:true,view:unknownView}).includes('<button'),'one pixel under the height boundary still offers it');
  viewportIs(REAL_SIDEBAR_FRAME.width,REAL_SIDEBAR_FRAME.height);
});

test('the compact rail is still on the withheld side of the rule',()=>{
  // The rail width is SYNTHETIC — 96 less padding, 80, or 69 once the sidebar's
  // own scrollbar is counted. Both are far below the threshold, so the rule
  // holds whichever the real rail turns out to be; that is said rather than
  // assumed because the rail was never measured from the real host.
  for(const w of [69,80,96,120,144,DETAILS_MIN_WIDTH-1]){
    viewportIs(w,160);
    assert.ok(!render({compact:true,view:zeroView}).includes('<button'),`the disclosure is offered at ${w}px, where the panel is under 30% visible`);
  }
  viewportIs(REAL_SIDEBAR_FRAME.width,REAL_SIDEBAR_FRAME.height);
});

// A window whose parent is the RelayHall shell. `blocked` models a frame that
// cannot reach it at all (cross-origin, or a sandbox without allow-same-origin).
function fakeWindow({theme=null,motion=null,media=false,search='',pathname='/api/plugins/nim-orb/avatar',blocked=false}={}){
  const documentElement={getAttribute:(name)=>name==='data-theme'?theme:name==='data-reduced-motion'?motion:null};
  const win={location:{pathname,search},matchMedia:(q)=>({matches:q===REDUCED_MOTION_QUERY&&media,addEventListener(){},removeEventListener(){}})};
  Object.defineProperty(win,'parent',{get(){if(blocked)throw new Error('cross-origin');return {document:{documentElement}};}});
  return win;
}

test('reduced motion follows the host preference first, then the operating system',()=>{
  assert.equal(resolveReducedMotion(fakeWindow({motion:'reduce',media:false})),true,'host reduce ignored');
  assert.equal(resolveReducedMotion(fakeWindow({motion:'no-preference',media:true})),false,'host no-preference ignored');
  assert.equal(resolveReducedMotion(fakeWindow({motion:'system',media:true})),true);
  assert.equal(resolveReducedMotion(fakeWindow({motion:'system',media:false})),false);
  assert.equal(resolveReducedMotion(fakeWindow({motion:null,media:true})),true);
  assert.equal(resolveReducedMotion(fakeWindow({motion:null,media:false})),false);
  // An unreachable host degrades to the media query, never to "allow motion".
  assert.equal(resolveReducedMotion(fakeWindow({blocked:true,media:true})),true);
  assert.equal(resolveReducedMotion(fakeWindow({blocked:true,media:false})),false);
});

test('the theme stylesheet follows the mount and only ever names a built-in Theme',()=>{
  assert.equal(themeStylesheetHref('/api/plugins/nim-orb/avatar','relay-light'),'/api/plugins/theme.css?theme=relay-light');
  assert.equal(themeStylesheetHref('/api/dev/plugins/nim-orb/','high-contrast'),'/api/dev/plugins/theme.css?theme=high-contrast');
  assert.equal(themeStylesheetHref('/plugins/nim-orb/avatar','relay-dark'),'/plugins/theme.css?theme=relay-dark');
  assert.equal(themeStylesheetHref('/api/plugins/nim-orb/avatar',null),'/api/plugins/theme.css');
  // Dropped, not sanitised-and-used.
  for(const hostile of ['</style><script>alert(1)</script>','relay-dark" onload="x','../../etc/passwd','RELAY-DARK',''])
    assert.equal(themeStylesheetHref('/api/plugins/nim-orb/avatar',hostile),'/api/plugins/theme.css','hostile theme name reached the href: '+hostile);
  assert.equal(themeStylesheetHref('/avatar','relay-dark'),null,'standalone dev must not invent a core route');
  assert.equal(isHostTheme('relay-dark'),true);assert.equal(isHostTheme('sepia'),false);
  // Resolution order: our own ?theme= wins, then the host document element.
  assert.equal(readHostTheme(fakeWindow({search:'?theme=high-contrast',theme:'relay-light'})),'high-contrast');
  assert.equal(readHostTheme(fakeWindow({theme:'relay-light'})),'relay-light');
  assert.equal(readHostTheme(fakeWindow({theme:'not-a-theme'})),null);
  assert.equal(readHostTheme(fakeWindow({blocked:true})),null);
});

// ---- O-1: orphan horizon, board metrics, deterministic state fixtures ---------
// The fixtures in orb-fixtures.cjs are the ONE list of states the Orb renders,
// each with the reading it must produce; the stub host serves the same list to
// a browser. A state the view can show with no fixture fails the coverage test.
const {ORPHAN_HORIZON,classifySession,boardReading}=require('../.classic-test-build/telemetry.js');
const {boardSentence,orphanSentence,quietSentence,boardSummary}=require('../.classic-test-build/components/OrbDisclosure.js');
const {FIXTURE_NOW,FIXTURES,LIVE_MARGIN,materialize,receivedAt}=require('./orb-fixtures.cjs');
const SESSION_STALE_MS=require('../.classic-test-build/telemetry.js').SESSION_STALE;
const fixture=(name)=>{const f=FIXTURES.find(x=>x.name===name);assert.ok(f,'no fixture '+name);return f;};
const viewOf=(f,at=FIXTURE_NOW)=>projectOrb(materialize(f,at),receivedAt(f,at),at);
// The compact widget's whole reading lives in its panel; the full page shows it
// above the panel too, so the full page is read whole.
const strip=(html)=>html.replace(/<[^>]*>/g,' ').replace(/&#x27;/g,"'").replace(/&amp;/g,'&').replace(/\s+/g,' ');
const panelText=(html,compact=true)=>{const cut=html.indexOf('<div class="orb-panel"');assert.ok(cut>=0,'panel not found');return strip(compact?html.slice(cut):html);};

test('the orphan horizon is 24 h, and only strictly past it is a session orphaned',()=>{
  assert.equal(ORPHAN_HORIZON,24*60*60*1000);
  const at=FIXTURE_NOW;const row=(state,ago)=>({sessionRef:'r',connectorId:'c',sourceProduct:'p',state,lastSeenAt:new Date(at-ago).toISOString()});
  assert.equal(classifySession(row('active',ORPHAN_HORIZON),at),'stale');
  assert.equal(classifySession(row('active',ORPHAN_HORIZON+1),at),'orphaned');
  for(const state of ['active','idle','stale'])assert.equal(classifySession(row(state,3*ORPHAN_HORIZON),at),'orphaned',state+' past the horizon must be orphaned');
  assert.equal(classifySession(row('finished',3*ORPHAN_HORIZON),at),'finished','a terminal session is never orphaned');
  assert.equal(classifySession(row('active',1000),at),'live');
  assert.equal(classifySession(row('active',SESSION_STALE_MS),at),'stale');
});
test('every deterministic fixture projects to its declared reading',()=>{
  for(const f of FIXTURES){
    const v=viewOf(f);const e=f.expect;const at=`[${f.name}]`;
    assert.equal(v.state,e.state,`${at} state`);
    assert.equal(v.active,e.active,`${at} active`);
    assert.equal(v.orphaned,e.orphaned,`${at} orphaned`);
    assert.equal(v.staleSessions,e.stale,`${at} quiet sessions`);
    assert.equal(v.board.queue.value,e.boardQueue,`${at} board queue`);
    assert.equal(v.board.throughput.value,e.boardThroughput,`${at} board throughput`);
    assert.equal(v.board.throughput.count,e.handbacks,`${at} handbacks`);
  }
});

test('every fixture renders its declared text, and nothing it must not',()=>{
  viewportIs(REAL_SIDEBAR_FRAME.width,REAL_SIDEBAR_FRAME.height);
  for(const f of FIXTURES){
    const v=viewOf(f);
    for(const compact of [false,true]){
      const text=panelText(render({compact,view:{...v,bridge:materialize(f)}}),compact);
      for(const want of f.expect.text)assert.ok(text.includes(want),`[${f.name}] compact=${compact} lacks ${JSON.stringify(want)}: ${text.slice(0,600)}`);
      for(const never of f.expect.absent)assert.ok(!text.includes(never),`[${f.name}] compact=${compact} shows ${JSON.stringify(never)}`);
      // A number that was not measured is never on screen: every board row that
      // has no value reads "Not reported", in words, with no digit in it.
      for(const which of ['queue','throughput']){
        const r=v.board[which];const line=boardSentence(r,which);
        if(r.value===null){assert.match(line,/^Not reported/,`[${f.name}] ${which}`);assert.ok(!/\d/.test(line),`[${f.name}] ${which} invents a number: ${line}`);}
        else assert.ok(line.includes(String(which==='queue'?r.value:r.count)),`[${f.name}] ${which} loses its value`);
        assert.ok(text.includes(line),`[${f.name}] ${which} line missing from the panel`);
      }
    }
  }
});

test('the compact widget stays prose-free in every fixture',()=>{
  viewportIs(REAL_SIDEBAR_FRAME.width,REAL_SIDEBAR_FRAME.height);
  for(const f of FIXTURES){
    const html=render({compact:true,view:{...viewOf(f),bridge:materialize(f)}});
    const cut=html.indexOf('<div class="orb-panel"');assert.ok(cut>0,f.name);
    assert.equal(html.slice(0,cut).replace(/<[^>]*>/g,'').replace(/&[^;]+;/g,'').trim(),'',`[${f.name}] permanent prose in the sidebar`);
  }
});

test('orphans are never live: no child orb, no count, and they do not pin the aggregate',()=>{
  const only=viewOf(fixture('orphaned-only'));
  assert.equal(only.payload.agents.length,0);assert.equal(only.active,0);assert.equal(only.state,'idle');
  assert.equal(only.payload.main.state,'idle','an orphan must not hold the core in its waiting pose');
  const mixed=viewOf(fixture('active-with-orphans'));
  assert.equal(mixed.payload.agents.length,1);assert.equal(mixed.active,1);
  // Negative control: the same orphan rows, one second inside the horizon, are
  // quiet sessions and DO make the aggregate stale. The horizon is what moved it.
  const rows=materialize(fixture('orphaned-only'));rows.sessions[0].lastSeenAt=new Date(FIXTURE_NOW-ORPHAN_HORIZON+1000).toISOString();
  const inside=projectOrb(rows,FIXTURE_NOW,FIXTURE_NOW);
  assert.equal(inside.state,'stale');assert.equal(inside.orphaned,2);assert.equal(inside.staleSessions,1);
  assert.equal(orphanSentence(only),'3 with no observation for over 24 h — not shown as live');
  assert.equal(orphanSentence({orphaned:0}),'None');assert.equal(orphanSentence({orphaned:null}),'Unknown');
  assert.equal(quietSentence({staleSessions:1}),'1 not observed for over 5 minutes');assert.equal(quietSentence({staleSessions:null}),'Unknown');
});

test('board metrics: unknown, stale and malformed values are "not reported", never a number',()=>{
  const base=materialize(fixture('board-reported'));
  const at=FIXTURE_NOW;
  const ok=projectOrb(base,at,at);assert.equal(ok.board.queue.value,2);assert.equal(ok.board.throughput.count,3);assert.equal(ok.board.throughput.windowSeconds,3600);
  const mutate=(fn)=>{const b=JSON.parse(JSON.stringify(base));fn(b);return projectOrb(b,at,at);};
  const cases={
    'negative queue':b=>{b.boardMetrics.queue.value=-1},
    'fractional queue':b=>{b.boardMetrics.queue.value=1.5},
    'wrong queue unit':b=>{b.boardMetrics.queue.unit='jobs/minute'},
    'missing queue observedAt':b=>{delete b.boardMetrics.queue.observedAt},
    'future queue observedAt':b=>{b.boardMetrics.queue.observedAt=new Date(at+10000).toISOString()},
    'queue flagged stale':b=>{b.boardMetrics.queue.stale=true},
    'queue older than 90 s':b=>{b.boardMetrics.queue.observedAt=new Date(at-91000).toISOString()},
    'string queue':b=>{b.boardMetrics.queue.value='2'},
    'unknown status with a value':b=>{b.boardMetrics.queue.status='unknown'},
    'wrong schema':b=>{b.boardMetrics.schemaVersion='rh.plugin.board-metrics/2'},
    'board not an object':b=>{b.boardMetrics='2 waiting'},
  };
  for(const [name,fn] of Object.entries(cases)){const v=mutate(fn);assert.equal(v.board.queue.value,null,name);assert.ok(v.board.queue.reason!=='reported',name);assert.equal(v.active,0,name+': the rest of the bridge must still be read');}
  const tcases={
    'no window':b=>{delete b.boardMetrics.throughput.windowSeconds},
    'window out of range':b=>{b.boardMetrics.throughput.windowSeconds=86401},
    'fractional count':b=>{b.boardMetrics.throughput.count=2.5},
    'missing count':b=>{delete b.boardMetrics.throughput.count},
    'value disagrees with count':b=>{b.boardMetrics.throughput.value=9},
    'wrong throughput unit':b=>{b.boardMetrics.throughput.unit='jobs'},
  };
  for(const [name,fn] of Object.entries(tcases)){const v=mutate(fn);assert.equal(v.board.throughput.value,null,name);assert.equal(v.board.throughput.count,null,name);}
  assert.equal(boardReading(undefined,'queue',at).reason,'not-reported');
  assert.equal(boardSentence({value:null,count:null,windowSeconds:null,observedAt:null,reason:'not-reported'},'queue'),'Not reported');
  assert.equal(boardSentence(ok.board.queue,'queue'),'2 waiting Tasks');
  assert.equal(boardSentence(ok.board.throughput,'throughput'),'3 handbacks in the last hour (0.05 jobs/minute)');
  assert.equal(boardSentence({...ok.board.queue,value:1},'queue'),'1 waiting Task');
  assert.equal(boardSummary(ok),'Board: 2 waiting Tasks · 3 handbacks in the last hour');
  assert.equal(boardSummary(viewOf(fixture('board-absent'))),'Board: queue not reported · handbacks not reported');
});

// ---- O-1 repair (browser gate 19 Oct: 744/750) ------------------------------
// The worst panel grew 405 -> 545px and fell under the 30% floor. Every number
// stays in the sidebar panel's first view; where the numbers came from and what
// they mean become its second view. These pin the structure; tests/dom-drill.mjs
// measures both views against the floor.
const {ORB_ABOUT_ID,ABOUT_SHOW_LABEL,ABOUT_HIDE_LABEL}=require('../.classic-test-build/components/OrbDisclosure.js');
const NOTE='Only your scoped RelayHall telemetry';
const viewSlice=(html,cls)=>{const i=html.indexOf(`<div class="${cls}"`);assert.ok(i>=0,'no '+cls);let depth=0;const re=/<(\/?)div\b[^>]*>/g;re.lastIndex=i;let m;while((m=re.exec(html))){depth+=m[1]?-1:1;if(depth===0)return html.slice(i,re.lastIndex);}throw new Error('unbalanced '+cls);};
test('the sidebar panel keeps every number in its first view and moves provenance and explanation behind "About these numbers"',()=>{
  viewportIs(REAL_SIDEBAR_FRAME.width,REAL_SIDEBAR_FRAME.height);
  const html=render({compact:true,view:{...viewOf(fixture('board-reported')),bridge:materialize(fixture('board-reported'))}});
  const panel=html.slice(html.indexOf('<div class="orb-panel"'));
  // The readings view is not hidden and carries every number, the O-1 rows included.
  const readings=viewSlice(panel,'orb-panel__readings');
  assert.ok(!/^<div class="orb-panel__readings"[^>]*\bhidden\b/.test(readings),'the readings view starts hidden');
  for(const row of ['Queue depth','Throughput','Quiet sessions','Orphaned sessions','Board queue','Board handbacks','2 waiting Tasks','3 handbacks in the last hour'])
    assert.ok(strip(readings).includes(row),`the readings view lost ${row}`);
  // The count is said once, by the status line the panel opens on.
  assert.ok(strip(panel).includes('0 observed active sessions'),'the status line lost the count');
  assert.ok(!strip(readings).includes('Activity'),'the sidebar repeats the count as a row');
  // Provenance and the explanation are present (screen readers, find-in-page) but hidden until asked for.
  const aboutView=viewSlice(panel,'orb-panel__about-view');
  assert.match(aboutView,new RegExp(`^<div class="orb-panel__about-view" id="${ORB_ABOUT_ID}"[^>]*\\bhidden\\b`),'the About view is not collapsed in the sidebar');
  for(const row of ['Metric source','Metric observed','Projection observed',NOTE])
    assert.ok(strip(aboutView).includes(row),`the About view lost ${row}`);
  for(const row of ['Metric source','Projection observed',NOTE])
    assert.ok(!strip(readings).includes(row),`${row} is still in the readings view`);
  // One labelled toggle that controls it, after the panel, hidden while the panel is closed.
  const toggle=/<button type="button" class="orb-panel__about"([^>]*)>([^<]*)<\/button>/.exec(panel);
  assert.ok(toggle,'no About toggle after the panel');
  assert.match(toggle[1],new RegExp(`aria-controls="${ORB_ABOUT_ID}"`));
  assert.match(toggle[1],/aria-expanded="false"/);
  assert.match(toggle[1],/\bhidden\b/,'the toggle shows while the panel is closed');
  assert.equal(toggle[2],ABOUT_SHOW_LABEL);
  assert.equal(ABOUT_HIDE_LABEL,'Back to the readings');
  // The closed sidebar still shows no prose (the toggle is after the panel and hidden).
  assert.equal(html.slice(0,html.indexOf('<div class="orb-panel"')).replace(/<[^>]*>/g,'').replace(/&[^;]+;/g,'').trim(),'');
});
test('the full page keeps every row and the explanation together, with no second view',()=>{
  const html=render({compact:false,view:zeroView});
  const aboutView=viewSlice(html,'orb-panel__about-view');
  assert.ok(!/^<div class="orb-panel__about-view"[^>]*\bhidden\b/.test(aboutView),'the full page hides the explanation');
  assert.ok(strip(aboutView).includes(NOTE),'the full page lost the explanation');
  assert.ok(!html.includes('class="orb-panel__about"'),'the full page grew a toggle it has room not to need');
  const readings=viewSlice(html,'orb-panel__readings');
  assert.ok(!/^<div class="orb-panel__readings"[^>]*\bhidden\b/.test(readings),'the full page hides its readings');
  for(const row of ['Activity','Queue depth','Throughput','Quiet sessions','Orphaned sessions','Board queue','Board handbacks','Metric source','Metric observed','Projection observed'])
    assert.ok(strip(readings).includes(row),`the full page lost ${row}`);
});

// The browser gate saw orphan-horizon-boundary read 'Idle': the stub rebases at
// post time and the live clock crosses an exact boundary a millisecond later.
// The LIVE copy (what the stub host serves) must hold its declared reading for
// the whole 30 s a frame shows one bridge; the exact boundary stays pinned above.
test('every fixture the stub host serves holds its reading on a live clock',()=>{
  assert.ok(LIVE_MARGIN>30000,'the live margin must outlast the 30 s a frame shows one bridge');
  for(const f of FIXTURES){
    if(!f.bridge||f.receivedAgo)continue; // served as silence: offline at any clock
    const at=FIXTURE_NOW;const body=materialize(f,at,{live:true});
    for(const late of [0,1,1000,3000,10000,29999]){
      const v=projectOrb(body,at,at+late);const e=f.expect;const tag=`[${f.name}] +${late}ms`;
      assert.equal(v.state,e.state,`${tag} state`);
      assert.equal(v.active,e.active,`${tag} active`);
      assert.equal(v.orphaned,e.orphaned,`${tag} orphaned`);
      assert.equal(v.staleSessions,e.stale,`${tag} quiet sessions`);
      assert.equal(v.board.queue.value,e.boardQueue,`${tag} board queue`);
      assert.equal(v.board.throughput.count,e.handbacks,`${tag} handbacks`);
    }
  }
  // Negative control: the EXACT copy does cross the horizon one millisecond late,
  // which is the defect the live copy exists for.
  const exact=materialize(fixture('orphan-horizon-boundary'),FIXTURE_NOW);
  assert.equal(projectOrb(exact,FIXTURE_NOW,FIXTURE_NOW).state,'stale');
  assert.equal(projectOrb(exact,FIXTURE_NOW,FIXTURE_NOW+1).state,'idle');
});

// The 19 Oct fixture run saw an uncaught 'FBO incomplete: 36061' on a cold
// first page. 36061 is FRAMEBUFFER_UNSUPPORTED, which WebGL returns from
// checkFramebufferStatus for EVERY framebuffer while the context is lost; the
// only path that reached makeFbo outside a try was the debounced resize, which
// rebuilt the screen FBOs without asking whether the context was still there.
test('a resize while the WebGL context is lost rebuilds nothing and throws nothing',()=>{
  const {OrbEngine}=require('../.classic-test-build/engine/OrbEngine.js');
  global.cancelAnimationFrame=global.cancelAnimationFrame||(()=>{});
  const listeners={};const canvas={width:0,height:0,addEventListener:(t,f)=>{listeners[t]=f},removeEventListener(){}};
  const engine=new OrbEngine(canvas,{mode:'avatar',particleCount:16,seed:1});
  const C={FRAMEBUFFER:0x8D40,TEXTURE_2D:0x0DE1,COLOR_ATTACHMENT0:0x8CE0,FRAMEBUFFER_COMPLETE:0x8CD5,RGBA16F:0x881A,RGBA32F:0x8814,HALF_FLOAT:0x140B,FLOAT:0x1406,RGBA:0x1908,LINEAR:0x2601,NEAREST:0x2600,TEXTURE_MIN_FILTER:0x2801,TEXTURE_MAG_FILTER:0x2800,TEXTURE_WRAP_S:0x2802,TEXTURE_WRAP_T:0x2803,CLAMP_TO_EDGE:0x812F};
  let lost=false;let checks=0;const UNSUPPORTED=0x8CDD;assert.equal(UNSUPPORTED,36061);
  const gl={...C,isContextLost:()=>lost,createTexture:()=>({}),bindTexture(){},texImage2D(){},texParameteri(){},createFramebuffer:()=>({}),bindFramebuffer(){},framebufferTexture2D(){},deleteFramebuffer(){},deleteTexture(){},
    checkFramebufferStatus:()=>{checks++;return lost?UNSUPPORTED:C.FRAMEBUFFER_COMPLETE;}};
  engine.gl=gl;engine.scene={fb:{},tex:{},w:2,h:2};
  // A live context: a resize rebuilds the four screen FBOs.
  engine.setSize(200,160);assert.equal(checks,4,'a live resize must rebuild the screen FBOs');
  // Lost, before 'webglcontextlost' is delivered (the event is asynchronous).
  lost=true;checks=0;
  assert.doesNotThrow(()=>engine.setSize(237,160));assert.equal(checks,0,'a lost context was asked for framebuffers');
  assert.equal(canvas.width,237,'the new size must still be recorded for the restore');
  // Lost, after the event.
  listeners.webglcontextlost({preventDefault(){}});
  assert.doesNotThrow(()=>engine.setSize(240,160));assert.equal(checks,0);
  // Negative control: a LIVE context that cannot build a framebuffer still
  // fails loudly, so the guard is about loss and does not swallow real faults.
  const live=new OrbEngine({...canvas,addEventListener(){}},{mode:'avatar',particleCount:16,seed:1});
  live.gl={...gl,isContextLost:()=>false,checkFramebufferStatus:()=>UNSUPPORTED};live.scene={fb:{},tex:{},w:2,h:2};
  assert.throws(()=>live.setSize(237,160),/FBO incomplete: 36061/);
});

// The running 2.0.0 image was built on two pinned base digests that no file in
// the repository recorded. scripts/build-pinned.sh renders that recipe from the
// Dockerfile; this pins the render (no docker involved) and its refusals.
test('board metrics never change the session state or the motion',()=>{
  // E353 numbers are shown, not inferred into activity: a waiting queue is not
  // a running session, and the Orb must not look busier because Tasks wait.
  const with_=viewOf(fixture('board-reported'));const without=viewOf(fixture('idle-empty'));
  assert.equal(with_.state,without.state);assert.equal(with_.energy,without.energy);assert.deepEqual(with_.payload.agents,without.payload.agents);
});

test('the fixtures cover every aggregate state and every board reading',()=>{
  const states=new Set(FIXTURES.map(f=>viewOf(f).state));
  for(const s of ['active','idle','stale','offline','unknown'])assert.ok(states.has(s),'no fixture renders '+s);
  const reasons=new Set(FIXTURES.flatMap(f=>{const v=viewOf(f);return [v.board.queue.reason,v.board.throughput.reason];}));
  for(const r of ['reported','not-reported','offline','stale','unavailable','caller-reach'])assert.ok(reasons.has(r),'no fixture reads board '+r);
  assert.ok(FIXTURES.some(f=>viewOf(f).orphaned>0)&&FIXTURES.some(f=>viewOf(f).staleSessions>0),'orphaned and quiet sessions both need a fixture');
  assert.equal(new Set(FIXTURES.map(f=>f.name)).size,FIXTURES.length,'fixture names must be unique');
});

// ---- 2.2.0: host settings (core E380 Stage 1) --------------------------------
// tests/settings.cjs runs every settings test, then throws if any failed.
{const settings=require('./settings.cjs');count+=settings.passed;}

console.log(`${count} classic tests passed`);
