import type { OrbStatusPayload } from './engine/OrbDirector';
export interface Session { sessionRef: string; connectorId: string; sourceProduct: string; state: 'active'|'idle'|'stale'|'finished'; lastSeenAt: string }
export interface MetricSource { connectorId:string; sourceProduct:string }
export interface Metric {value:number;unit:'jobs'|'jobs/minute';observedAt:string;source:MetricSource;stale?:boolean;windowSeconds?:number}
export interface Metrics {schemaVersion:'rh.plugin.metrics/1';source?:MetricSource;observedAt?:string;stale?:boolean;queue:Metric|null;throughput:Metric|null}
/**
 * rh.plugin.board-metrics/1 (core 1.0.0-beta.53, owner ruling E353): the core's
 * own count of the CALLER's Account's board work, carried additively on the
 * bridge. queue = armed To-Do Tasks waiting for the Account (jobs); throughput =
 * handbacks into Review in the rolling hour (jobs/minute over windowSeconds,
 * with the integer count). An uncountable metric is status 'unknown' with a
 * reason and value null, never 0. Every field is read defensively: anything
 * that does not match is shown as "not reported", never as a number.
 */
export interface BoardMetric { status:'reported'|'unknown'; value:number|null; unit:'jobs'|'jobs/minute'; windowSeconds?:number; count?:number; observedAt?:string; stale?:boolean; reason?:string }
export interface BoardMetrics { schemaVersion:'rh.plugin.board-metrics/1'; observedAt:string|null; stale:boolean; freshnessSeconds:number; queue:BoardMetric; throughput:BoardMetric }
export interface Bridge { schemaVersion: 'rh.plugin.bridge/1'; observedAt: string; sessions?: Session[]; metrics?:Metrics; metricsSources?:{truncated:boolean;sources:Metrics[]}; boardMetrics?:BoardMetrics; settings?:unknown }
export const sourceKey=(s:MetricSource)=>JSON.stringify([s.connectorId,s.sourceProduct]);
const validSource=(s:MetricSource)=>!!s&&[s.connectorId,s.sourceProduct].every(x=>typeof x==='string'&&x.length>0&&x.length<=160);
export function metricValue(m:Metric|null|undefined,unit:Metric['unit'],now:number):number|null {
  if(!m||m.unit!==unit||!Number.isFinite(m.value)||m.value<0||!stamp(m.observedAt)||!validSource(m.source)||m.stale||now-Date.parse(m.observedAt)>90000||Date.parse(m.observedAt)>now+5000)return null;
  if(unit==='jobs'&&!Number.isInteger(m.value))return null;
  if(unit==='jobs/minute'&&(!Number.isInteger(m.windowSeconds)||m.windowSeconds!<1||m.windowSeconds!>86400))return null;
  return m.value;
}
export function metricSources(b:Bridge|null):Metrics[]{return (b?.metricsSources?.sources??[]).filter(m=>m?.schemaVersion==='rh.plugin.metrics/1'&&!!m.source&&validSource(m.source)).slice(0,200);}

/** Why a board number is or is not shown. Only 'reported' carries a value. */
export type BoardReason = 'reported'|'not-reported'|'offline'|'stale'|'unavailable'|'caller-reach'|'invalid';
export interface BoardReading { value:number|null; count:number|null; windowSeconds:number|null; observedAt:string|null; reason:BoardReason }
export const BOARD_FRESHNESS = 90000;
const noBoard=(reason:Exclude<BoardReason,'reported'>):BoardReading=>({value:null,count:null,windowSeconds:null,observedAt:null,reason});
export function boardReading(board:unknown, which:'queue'|'throughput', now:number):BoardReading {
  if(!board||typeof board!=='object')return noBoard('not-reported');
  const b=board as Partial<BoardMetrics>;
  if(b.schemaVersion!=='rh.plugin.board-metrics/1')return noBoard('not-reported');
  const m=b[which] as Partial<BoardMetric>|undefined;
  if(!m||typeof m!=='object')return noBoard('not-reported');
  const unit=which==='queue'?'jobs':'jobs/minute';
  if(m.status==='unknown')return noBoard(m.reason==='unavailable'||m.reason==='caller-reach'?m.reason:'not-reported');
  if(m.status!=='reported'||m.unit!==unit)return noBoard('invalid');
  if(typeof m.value!=='number'||!Number.isFinite(m.value)||m.value<0||!stamp(m.observedAt))return noBoard('invalid');
  const at=Date.parse(m.observedAt);
  if(m.stale===true||now-at>BOARD_FRESHNESS||at>now+5000)return noBoard('stale');
  if(which==='queue'){
    if(!Number.isSafeInteger(m.value))return noBoard('invalid');
    return {value:m.value,count:null,windowSeconds:null,observedAt:m.observedAt,reason:'reported'};
  }
  const w=m.windowSeconds, c=m.count;
  if(typeof w!=='number'||!Number.isInteger(w)||w<1||w>86400||typeof c!=='number'||!Number.isSafeInteger(c)||c<0)return noBoard('invalid');
  // The rate must be the count over the window; a disagreeing pair is not trusted.
  if(Math.abs(m.value-c/(w/60))>1e-9)return noBoard('invalid');
  return {value:m.value,count:c,windowSeconds:w,observedAt:m.observedAt,reason:'reported'};
}

/**
 * The orphan horizon (O-1). A session that has not been observed for MORE than
 * 24 h is orphaned: whatever state it was last reported in, it is not running
 * work the Orb can show. It is counted and said, never animated as live, and it
 * no longer holds the aggregate at 'stale' (the 18 Oct finding: one abandoned
 * non-terminal session pinned the whole Orb). A terminal session is never one.
 */
export const ORPHAN_HORIZON = 24*60*60*1000;
export const BRIDGE_TIMEOUT = 30000;
export const SESSION_STALE = 300000;

/**
 * Settings (2.2.0, core E380 Stage 1). plugin.json declares two settings in
 * `ui.settings_schema`; the host resolves them per Account (the person's own
 * value, else the administrators' value, else the declared default) and sends
 * the result in the bridge as `settings: {values, sources}`. They change only
 * the two thresholds the Orb already had: the orphan horizon (24 h) and when a
 * session counts as quiet (5 minutes). The defaults ARE those constants.
 *
 * Every value is read defensively. A bridge without `settings` (a host older
 * than Stage 1, or a manifest installed without the schema) or with a missing
 * key uses the built-in default and says so ('absent'); a value that is not an
 * integer inside the declared bounds uses the default too and says so
 * ('invalid'). A bad setting never rejects the rest of the bridge.
 *
 * The quiet threshold ends at HOST_STALE_WINDOW: RelayHall itself reports
 * every session it has not seen for 9 minutes as 'stale' (core
 * TELEMETRY_STALE_MS), and classifySession honours that state, so a longer
 * threshold could change nothing. The orphan horizon ends at 168 h, the
 * host's default 7-day session window: the bridge lists nothing older.
 */
export const HOST_STALE_WINDOW = 9*60*1000;
export const ORB_SETTINGS = {
  orphanHorizonHours: { key: 'orphan-horizon-hours', default: ORPHAN_HORIZON/3600000, min: 1, max: 168 },
  quietAfterMinutes: { key: 'quiet-after-minutes', default: SESSION_STALE/60000, min: 1, max: HOST_STALE_WINDOW/60000 },
} as const;
export type SettingsStatus = 'host'|'absent'|'invalid';
export interface OrbSettings { orphanHorizon:number; sessionStale:number; status:SettingsStatus }
export const DEFAULT_ORB_SETTINGS: OrbSettings = { orphanHorizon: ORPHAN_HORIZON, sessionStale: SESSION_STALE, status: 'absent' };
export function readOrbSettings(bridge: Bridge|null|undefined): OrbSettings {
  const raw = bridge?.settings as {values?:unknown}|undefined;
  if (raw === undefined) return { ...DEFAULT_ORB_SETTINGS, status: 'absent' };
  const values = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw.values : undefined;
  if (!values || typeof values !== 'object' || Array.isArray(values)) return { ...DEFAULT_ORB_SETTINGS, status: 'invalid' };
  let status: SettingsStatus = 'host';
  const pick = (d: { key: string; default: number; min: number; max: number }) => {
    if (!Object.prototype.hasOwnProperty.call(values, d.key)) { if (status === 'host') status = 'absent'; return d.default; }
    const v = (values as Record<string, unknown>)[d.key];
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < d.min || v > d.max) { status = 'invalid'; return d.default; }
    return v;
  };
  const hours = pick(ORB_SETTINGS.orphanHorizonHours);
  const minutes = pick(ORB_SETTINGS.quietAfterMinutes);
  return { orphanHorizon: hours*3600000, sessionStale: minutes*60000, status };
}

export type SessionClass = 'live'|'idle'|'stale'|'orphaned'|'finished';
export function classifySession(s:Session, now:number, settings:Pick<OrbSettings,'orphanHorizon'|'sessionStale'>=DEFAULT_ORB_SETTINGS):SessionClass {
  if(s.state==='finished')return 'finished';
  const seen=Date.parse(s.lastSeenAt), age=now-seen;
  if(age>settings.orphanHorizon)return 'orphaned';
  if(s.state==='stale'||age>=settings.sessionStale)return 'stale';
  if(s.state==='active'&&seen<=now+5000)return 'live';
  return 'idle';
}

export interface OrbView { state: 'active'|'idle'|'stale'|'offline'|'unknown'; active: number|null; overflow: number; orphaned:number|null; staleSessions:number|null; queue: number|null; throughput: number|null; metricSource:MetricSource|null; metricObservedAt:string|null; metricWindowSeconds:number|null; board:{queue:BoardReading;throughput:BoardReading}; capped:boolean; energy:number; observedAt: string|null; settings:OrbSettings|null; payload: OrbStatusPayload }
const stamp = (x: unknown): x is string => typeof x === 'string' && Number.isFinite(Date.parse(x));
export function parseBridge(value: unknown): Bridge|null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Bridge;
  if (v.schemaVersion !== 'rh.plugin.bridge/1' || !stamp(v.observedAt)) return null;
  if (v.sessions !== undefined && (!Array.isArray(v.sessions) || v.sessions.length > 1000 || v.sessions.some(s => !s || !['active','idle','stale','finished'].includes(s.state) || !stamp(s.lastSeenAt) || [s.sessionRef,s.connectorId,s.sourceProduct].some(x => typeof x !== 'string' || x.length === 0 || x.length > 160)))) return null;
  if(v.metricsSources && (!Array.isArray(v.metricsSources.sources)||v.metricsSources.sources.length>200||typeof v.metricsSources.truncated!=='boolean'))return null;
  return v;
}
export function acceptMessage(event: {origin:string;source:unknown;data:unknown}, origin:string, parent:unknown): Bridge|null {
  if (event.origin !== origin || event.source !== parent) return null;
  const d = event.data as {type?:string;version?:number;plugin?:string;payload?:unknown}|null;
  return d?.type === 'relayhall-plugin-data' && d.version === 1 && d.plugin === 'nim-orb' ? parseBridge(d.payload) : null;
}
const distinct=(rows:Session[])=>new Map(rows.map(s=>[JSON.stringify([s.connectorId,s.sourceProduct,s.sessionRef]),s]));
export function projectOrb(bridge: Bridge|null, receivedAt: number, now: number, selectedSource?:string): OrbView {
  const offline = !bridge || now-receivedAt > BRIDGE_TIMEOUT;
  const rows = bridge?.sessions;
  const settings = bridge ? readOrbSettings(bridge) : null;
  const classes = (rows??[]).map(s=>[s,classifySession(s,now,settings??DEFAULT_ORB_SETTINGS)] as const);
  const of = (c:SessionClass)=>classes.filter(([,k])=>k===c).map(([s])=>s);
  const unique = [...distinct(of('live')).entries()];
  const staleCount = distinct(of('stale')).size;
  const orphanCount = distinct(of('orphaned')).size;
  const projectionStale = !!bridge && (now-Date.parse(bridge.observedAt) > BRIDGE_TIMEOUT || Date.parse(bridge.observedAt)>now+5000);
  const sources=metricSources(bridge);
  const metrics=selectedSource?sources.find(m=>m.source&&sourceKey(m.source)===selectedSource):sources.length===1&&!bridge?.metricsSources?.truncated?sources[0]:sources.length>0||bridge?.metricsSources?.truncated?undefined:bridge?.metrics;
  const queue=offline?null:metricValue(metrics?.queue,'jobs',now);
  const throughput=offline?null:metricValue(metrics?.throughput,'jobs/minute',now);
  const state = offline ? 'offline' : projectionStale ? 'stale' : !rows ? 'unknown' : unique.length || (queue??0)>0 || (throughput??0)>0 ? 'active' : staleCount ? 'stale' : 'idle';
  // Counts are known only from a current session list. Quiet sessions make the
  // aggregate 'stale' but the list is still current, so its counts still hold.
  const known = !offline && !projectionStale && !!rows;
  const active = known ? unique.length : null;
  const signals=[active===null?null:Math.min(active/7,1),queue===null?null:Math.min(queue/10,1),throughput===null?null:Math.min(throughput/10,1)].filter((x):x is number=>x!==null);
  const energy=signals.length?signals.reduce((a,b)=>a+b,0)/signals.length:0;
  // Board numbers are shown, never blended into state or motion: a waiting Task
  // is not a running session (E353 asks for the numbers, not for inference).
  const board = offline
    ? {queue:noBoard('offline'),throughput:noBoard('offline')}
    : {queue:boardReading(bridge?.boardMetrics,'queue',now),throughput:boardReading(bridge?.boardMetrics,'throughput',now)};
  return { state, active, orphaned:known?orphanCount:null, staleSessions:known?staleCount:null, board, settings:offline?null:settings, capped:(rows?.length??0)>=200, metricSource:metrics?.source??null,metricObservedAt:metrics?.observedAt??null,metricWindowSeconds:metrics?.throughput?.windowSeconds??null,energy, overflow: Math.max(0,(active ?? 0)-7), queue, throughput, observedAt:bridge?.observedAt ?? null,
    payload:{ts:now,connected:!offline,source:'poll',signalEnergy:energy,main:{state:state==='active'?'thinking':state==='idle'?'idle':'waiting'}, agents:active===null?[]:unique.slice(0,7).map(([key],i)=>({key,label:`Session ${i+1}`,state:'running'}))} };
}
export function subscribeBridge(target: Window, update:(bridge:Bridge|null,receivedAt:number)=>void):()=>void {
  let newest = -Infinity;
  const handler = (event:MessageEvent) => {
    const bridge=acceptMessage(event,target.location.origin,target.parent);
    if (!bridge) return;
    const at=Date.parse(bridge.observedAt);
    if (at < newest || at > Date.now()+5000) return;
    newest=at; update(bridge,Date.now());
  };
  target.addEventListener('message',handler);
  if(target.parent!==target) target.parent.postMessage({type:'relayhall-plugin-ready',version:1},target.location.origin);
  return ()=>{target.removeEventListener('message',handler);update(null,0);};
}
