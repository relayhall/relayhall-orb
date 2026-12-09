/**
 * The Orb's telemetry reading and its disclosure (UI-02).
 *
 * The sidebar widget used to carry three permanent strings — the state word,
 * the activity sentence and a `<details>` summary reading "Telemetry details".
 * The owner's finding was "I just want to see Orb here", so in compact mode
 * this component renders NO text: one round button in the corner, carrying a
 * state dot and the whole honest reading as its accessible name and its hover
 * tooltip. Everything else lives behind the disclosure.
 *
 * What did NOT change, and why it is a button rather than a hover:
 *  - A hover reveal is unreachable by keyboard and by touch, so the control is
 *    a real `<button type="button">` with `aria-expanded`/`aria-controls`, and
 *    `title` gives the hover reading on top of that rather than instead of it.
 *  - ZERO, UNKNOWN and STALE stay three different readings. `activitySentence`
 *    never coerces a null count to 0, and `dotModifier` gives "we do not know"
 *    its own hollow ring rather than a different shade of the same dot, so the
 *    distinction survives for a colour-blind reader and in forced colours.
 *
 * No stylesheet is imported here on purpose: tests/run.cjs compiles this file
 * and renders it with react-dom/server, and a CSS import would take the whole
 * WebGL engine with it.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { DEFAULT_ORB_SETTINGS, sourceKey, type BoardReading, type Bridge, type Metrics, type OrbView } from '../telemetry';

/** One widget per document, so one stable id is enough and is easy to assert. */
export const ORB_DETAILS_ID = 'orb-telemetry-details';
/** The sidebar panel's second view: what the numbers mean (O-1 repair). */
export const ORB_ABOUT_ID = 'orb-telemetry-about';
export const ABOUT_SHOW_LABEL = 'About these numbers';
export const ABOUT_HIDE_LABEL = 'Back to the readings';

/**
 * Below this SIZE the disclosure is WITHHELD rather than offered (review F2).
 *
 * THE REAL LAYOUT IS 237x160, and it is the case this is designed for. An
 * earlier revision derived 248 by computing it from the host stylesheet
 * (280 - 2x16) instead of measuring the rendered frame; the real sidebar
 * carries a scrollbar, so the widget is 237, and a threshold of 240 suppressed
 * the disclosure in exactly the layout the owner uses. A computed width is not
 * a measured one. The two geometries below marked REAL come from the parent's
 * own Chrome against TST; everything else here is a synthetic fixture.
 *
 * Panel content against the window, worst payload (200 capped sessions, two
 * metric sources, the source select), measured at 16 sizes:
 *
 *   width   69    80    96   120   144   152  |  160   180   200   237   248
 *   visible 18%   19%   22%   25%   27%   29% |  30%   32%   35%   39%   39%
 *                                 withheld   |  offered
 *                                    REAL layout: 237x160 -> 39%, 223x200 -> 47%
 *
 * So the floor is 30% of the panel visible at once, and the minimum width is
 * the smallest MEASURED width that still meets it: 160. That admits the real
 * 237 with 77px to spare and excludes every rail width (69-120 give 18-25%),
 * and it is derived from the ratio rather than from a guess at the geometry —
 * which is what went wrong when the geometry was guessed.
 *
 * HEIGHT is the same rule on the other axis, and the drill found it while the
 * width rule was being written: the host clamps the declared height to 48..240,
 * and at 48 even the real width shows 12% of the panel. Re-derived AT 237:
 * 120 -> 29%, 128 -> 31%, 136 -> 33%. So 128. The shipped
 * `ui.sidebar_widget.height` is 160 (39%) and stays there.
 *
 * O-1 (2.1.0) added four readings (quiet and orphaned sessions, the board
 * queue and handbacks) and three sentences of explanation, and the worst panel
 * grew from 405 to 545px at 237: 29% visible, under the floor, at the real
 * size and at both synthetic minimums (the browser gate caught it). The repair
 * keeps every number in the first view: in the sidebar the panel has two views,
 * the READINGS (status line, source choice and the numbers, one run-in line per
 * row) and ABOUT THESE NUMBERS (where they came from, when, and what they
 * mean), switched by one button in the band the panel already reserves for the
 * chip, so it costs neither view height. The Activity row is not repeated
 * there: the status line above it says the same count. Each view is measured
 * against the same floor by tests/dom-drill.mjs, with a worst payload that
 * carries the longest reading every O-1 row can produce; the full page shows
 * everything together, as before.
 *
 * Nothing can be summarised into a rail column: the panel enumerates no
 * sessions, and at 80px a 60ch paragraph reflows to about six characters a
 * line, so the `<dl>` alone is 292px. The plugin cannot offer "open the full
 * page" instead either — the host mounts the frame
 * `sandbox="allow-same-origin allow-scripts"`, which permits neither top
 * navigation nor a popup, and adding either is a host change.
 */
export const DETAILS_MIN_WIDTH = 160;
export const DETAILS_MIN_HEIGHT = 128;
/** The expanded sidebar geometry measured from the real host, for the tests
 *  that must keep proving the disclosure is reachable where it actually runs. */
export const REAL_SIDEBAR_FRAME = { width: 237, height: 160 };
export const DETAILS_WIDTH_QUERY = `(min-width: ${DETAILS_MIN_WIDTH}px) and (min-height: ${DETAILS_MIN_HEIGHT}px)`;
export const DETAILS_WITHHELD_NOTICE =
  'Telemetry details are not shown at this sidebar size; widen the sidebar to see them.';

function bigEnoughNow(): boolean {
  try {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true;
    return window.matchMedia(DETAILS_WIDTH_QUERY).matches;
  } catch {
    return true;
  }
}

/** Event-driven, like every other subscription here: no second timer. */
function useBigEnough(): boolean {
  const [wide, setWide] = useState(bigEnoughNow);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia(DETAILS_WIDTH_QUERY);
    const onChange = () => setWide(query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);
  return wide;
}

/** The panel is offered on the full pages always, and in the sidebar only when
 *  the frame is big enough for it to be read. */
export function offersDetails(compact: boolean, bigEnough: boolean): boolean {
  return !compact || bigEnough;
}

export type OrbReadingView = OrbView & { bridge?: Bridge | null };

export function stateLabel(state: OrbView['state']): string {
  return state[0].toUpperCase() + state.slice(1);
}

/**
 * The activity reading. `active === null` means the projection does not know —
 * because the bridge is offline, the projection is stale, or the host reported
 * no session list at all — and that is NEVER rendered as a count.
 */
export function activitySentence(view: Pick<OrbView, 'active' | 'capped' | 'overflow'>): string {
  if (view.active === null) return 'Activity unknown';
  const base = `${view.active}${view.capped ? '+' : ''} observed active session${view.active === 1 ? '' : 's'}`;
  return view.overflow > 0 ? `${base} · +${view.overflow} beyond visual cap` : base;
}

export function statusSummary(view: Pick<OrbView, 'state' | 'active' | 'capped' | 'overflow'>): string {
  return `${stateLabel(view.state)} · ${activitySentence(view)}`;
}

/**
 * Three visually distinct dots, not five shades. `unsure` covers every state
 * whose count is null and is drawn as a RING, so "we do not know" differs from
 * "nothing is running" by shape and not only by hue.
 */
export function dotModifier(state: OrbView['state']): 'active' | 'idle' | 'unsure' {
  if (state === 'active') return 'active';
  if (state === 'idle') return 'idle';
  return 'unsure';
}

/**
 * Board numbers (rh.plugin.board-metrics/1, E353). A value that was not
 * measured is said in words and carries no digit: "Not reported", with why.
 */
const BOARD_NOT_REPORTED: Record<Exclude<BoardReading['reason'], 'reported'>, string> = {
  'not-reported': 'Not reported',
  offline: 'Not reported — no host observation',
  stale: 'Not reported — measurement stale',
  unavailable: 'Not reported — the board could not count it',
  'caller-reach': "Not reported — outside this connection's reach",
  invalid: 'Not reported — unreadable value',
};
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const windowLabel = (seconds: number | null) => (seconds === 3600 ? 'hour' : `${seconds} s`);

export function boardSentence(reading: BoardReading, which: 'queue' | 'throughput'): string {
  if (reading.reason !== 'reported' || reading.value === null) {
    return BOARD_NOT_REPORTED[reading.reason === 'reported' ? 'invalid' : reading.reason];
  }
  if (which === 'queue') return plural(reading.value, 'waiting Task', 'waiting Tasks');
  return `${plural(reading.count ?? 0, 'handback', 'handbacks')} in the last ${windowLabel(reading.windowSeconds)} (${+reading.value.toFixed(2)} jobs/minute)`;
}

/** One line for the full page: the two board numbers, or that they are absent. */
export function boardSummary(view: Pick<OrbView, 'board'>): string {
  const q = view.board.queue;
  const t = view.board.throughput;
  const queue = q.reason === 'reported' && q.value !== null ? plural(q.value, 'waiting Task', 'waiting Tasks') : 'queue not reported';
  const handbacks =
    t.reason === 'reported' && t.count !== null
      ? `${plural(t.count, 'handback', 'handbacks')} in the last ${windowLabel(t.windowSeconds)}`
      : 'handbacks not reported';
  return `Board: ${queue} · ${handbacks}`;
}

/** The thresholds a view was projected with: its settings, else the built-in defaults. */
const horizonHours = (view: { settings?: OrbView['settings'] }) =>
  Math.round((view.settings ?? DEFAULT_ORB_SETTINGS).orphanHorizon / 3600000);
const quietMinutes = (view: { settings?: OrbView['settings'] }) =>
  Math.round((view.settings ?? DEFAULT_ORB_SETTINGS).sessionStale / 60000);

/** Sessions past the orphan horizon (24 h unless set): counted and said, never shown as live. */
export function orphanSentence(view: Pick<OrbView, 'orphaned'> & { settings?: OrbView['settings'] }): string {
  if (view.orphaned === null) return 'Unknown';
  if (view.orphaned === 0) return 'None';
  return `${view.orphaned} with no observation for over ${horizonHours(view)} h — not shown as live`;
}

/** Sessions that went quiet (over 5 minutes unless set) but are inside the orphan horizon. */
export function quietSentence(view: Pick<OrbView, 'staleSessions'> & { settings?: OrbView['settings'] }): string {
  if (view.staleSessions === null) return 'Unknown';
  if (view.staleSessions === 0) return 'None';
  const minutes = quietMinutes(view);
  return `${view.staleSessions} not observed for over ${minutes} minute${minutes === 1 ? '' : 's'}`;
}

/**
 * What the panel says when the Orb did NOT get its settings from RelayHall and
 * uses its built-in defaults instead; null when the host's values are in use
 * (or when nothing is connected, which the panel already says).
 */
export const SETTINGS_NOTICE = {
  absent: 'Built-in defaults — RelayHall sent none',
  invalid: 'Built-in defaults where RelayHall sent an unreadable value',
} as const;
export function settingsNotice(view: { settings?: OrbView['settings'] }): string | null {
  const status = view.settings?.status;
  return status === 'absent' || status === 'invalid' ? SETTINGS_NOTICE[status] : null;
}

/**
 * The panel's rows, as data, so the sidebar and the full page lay out the same
 * readings without two copies of the markup.
 *
 * - `activityRow` repeats the status line's count; the full page keeps it, the
 *   sidebar does not (its panel opens on the status line, which says it already,
 *   with the visual-cap detail the row leaves out).
 * - `readingRows` are the numbers: the sidebar's first view.
 * - `provenanceRows` say where the numbers came from and when: in the sidebar
 *   they belong with the explanation, under "About these numbers".
 */
type Row = readonly [label: string, value: string];
export function activityRow(view: Pick<OrbView, 'active' | 'capped'>): Row {
  return ['Activity', view.active === null ? 'Unknown' : `${view.active}${view.capped ? '+' : ''} observed sessions`];
}
export function readingRows(view: OrbView): Row[] {
  return [
    ['Queue depth', view.queue === null ? 'Unknown — not reported or stale' : `${view.queue} jobs`],
    ['Throughput', view.throughput === null
      ? 'Unknown — no fresh measured rate'
      : `${view.throughput} jobs/minute over ${view.metricWindowSeconds}s`],
    ['Quiet sessions', quietSentence(view)],
    ['Orphaned sessions', orphanSentence(view)],
    ['Board queue', boardSentence(view.board.queue, 'queue')],
    ['Board handbacks', boardSentence(view.board.throughput, 'throughput')],
  ];
}
export function provenanceRows(view: OrbView): Row[] {
  const notice = settingsNotice(view);
  return [
    ['Metric source', view.metricSource ? `${view.metricSource.sourceProduct} · ${view.metricSource.connectorId}` : 'No source selected'],
    ['Metric observed', view.metricObservedAt ? new Date(view.metricObservedAt).toLocaleString() : 'Unknown'],
    ['Projection observed', view.observedAt ? new Date(view.observedAt).toLocaleString() : 'No host observation'],
    ...(notice ? [['Settings', notice] as Row] : []),
  ];
}
export function orbNote(view: { settings?: OrbView['settings'] }): string {
  return 'Only your scoped RelayHall telemetry. Activity is a bounded session projection, not an estate-wide total. '
    + 'Motion blends available activity, queue and measured throughput; absent signals stay unknown. Board numbers '
    + "count your own Account's armed To-Do Tasks and the last hour's handbacks to Review; they are shown, not animated. "
    + `A session with no observation for over ${horizonHours(view)} hour${horizonHours(view) === 1 ? '' : 's'} is orphaned and never shown as live.`;
}
/** The explanation with the built-in thresholds (24 h). */
export const ORB_NOTE = orbNote({});

/** One `<div>` per term/value pair, which a `<dl>` permits: the full page lays
 *  the pairs out as a grid (`display: contents`), the sidebar as one run-in line
 *  each ("Board queue: 2 waiting Tasks"), which wraps far less at 160-237px. */
function Rows({ rows }: { rows: readonly Row[] }) {
  return (
    <dl className="orb-panel__rows">
      {rows.map(([label, value]) => (
        <div className="orb-panel__row" key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export interface OrbReadingProps {
  compact?: boolean;
  view: OrbReadingView;
  sources: Metrics[];
  selectedSource?: string;
  onSelectSource?: (source: string | undefined) => void;
}

export function OrbReading({ compact = false, view, sources, selectedSource, onSelectSource }: OrbReadingProps) {
  const [open, setOpen] = useState(false);
  // Sidebar only: which of the panel's two views is showing.
  const [about, setAbout] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const summary = statusSummary(view);
  const chooseSource = sources.length > 1 || !!view.bridge?.metricsSources?.truncated;
  const offered = offersDetails(compact, useBigEnough());

  const close = useCallback(() => {
    setOpen(false);
    buttonRef.current?.focus();
  }, []);

  // Escape closes and returns focus to the control that opened it.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, close]);

  // Collapsing the sidebar while the panel is open must not leave it open.
  useEffect(() => {
    if (!offered) setOpen(false);
  }, [offered]);

  // Every opening starts on the readings, never on the explanation.
  useEffect(() => {
    if (!open) setAbout(false);
  }, [open]);

  // Withheld: a status indicator, not a button that opens something unreadable.
  // The honest reading stays in the accessible name and the tooltip, and the
  // name says plainly why there is nothing to open.
  if (!offered) {
    return (
      <section className="orb-reading orb-reading--compact" aria-label="Orb telemetry">
        <span
          className="orb-chip orb-chip--static"
          role="img"
          title={`${summary} — widen the sidebar for telemetry details`}
          aria-label={`${summary}. ${DETAILS_WITHHELD_NOTICE}`}
        >
          <span className={`orb-chip__dot orb-chip__dot--${dotModifier(view.state)}`} aria-hidden="true" />
        </span>
      </section>
    );
  }

  return (
    <section className={`orb-reading${compact ? ' orb-reading--compact' : ''}`} aria-label="Orb telemetry">
      {!compact && (
        <>
          <strong className={`status-${view.state}`}>{stateLabel(view.state)}</strong>
          <span>{activitySentence(view)}</span>
          <span className="orb-reading__board">{boardSummary(view)}</span>
        </>
      )}
      <button
        ref={buttonRef}
        type="button"
        className="orb-chip"
        aria-expanded={open}
        aria-controls={ORB_DETAILS_ID}
        title={summary}
        aria-label={`${summary}. ${open ? 'Hide' : 'Show'} telemetry details`}
        onClick={() => setOpen((wasOpen) => !wasOpen)}
      >
        <span className={`orb-chip__dot orb-chip__dot--${dotModifier(view.state)}`} aria-hidden="true" />
        {!compact && <span className="orb-chip__text">Telemetry details</span>}
      </button>
      <div
        className="orb-panel"
        id={ORB_DETAILS_ID}
        role="group"
        aria-label="Orb telemetry details"
        tabIndex={0}
        hidden={!open}
      >
        {compact && (
          <p className="orb-panel__status">
            <strong className={`status-${view.state}`}>{stateLabel(view.state)}</strong>
            <span>{activitySentence(view)}</span>
          </p>
        )}
        <div className="orb-panel__readings" hidden={compact && about}>
          {chooseSource && (
            <label>
              Metric source{' '}
              <select
                value={selectedSource ?? ''}
                onChange={(event) => onSelectSource?.(event.target.value || undefined)}
              >
                <option value="">Choose source</option>
                {sources.map((metrics) => (
                  <option key={sourceKey(metrics.source!)} value={sourceKey(metrics.source!)}>
                    {metrics.source!.sourceProduct} · {metrics.source!.connectorId}
                  </option>
                ))}
              </select>
            </label>
          )}
          <Rows rows={compact ? readingRows(view) : [activityRow(view), ...readingRows(view), ...provenanceRows(view)]} />
        </div>
        <div className="orb-panel__about-view" id={ORB_ABOUT_ID} hidden={compact && !about}>
          {compact && <Rows rows={provenanceRows(view)} />}
          <p className="orb-panel__note">{orbNote(view)}</p>
        </div>
      </div>
      {/* After the panel in the DOM, so focus runs chip -> panel -> this; drawn
          in the band the compact panel reserves at its foot for the chip. */}
      {compact && (
        <button
          type="button"
          className="orb-panel__about"
          aria-controls={ORB_ABOUT_ID}
          aria-expanded={about}
          hidden={!open}
          onClick={() => setAbout((wasAbout) => !wasAbout)}
        >
          {about ? ABOUT_HIDE_LABEL : ABOUT_SHOW_LABEL}
        </button>
      )}
    </section>
  );
}

export default OrbReading;
