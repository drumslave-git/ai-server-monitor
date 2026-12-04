// The kit's charts of one check metric over time (recharts): a full chart with the warn and crit lines, and a sparkline for tiles.
import type { ReactNode } from "react";
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { metricText, type Tone } from "./index";

/** A reading: [unix seconds, value]. */
export type MetricPoint = [number, number];

/** The hour and minute of a Unix time, in the viewer's time zone. */
const hhmm = (t: number) => new Date(t * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
const when = (t: number) => new Date(t * 1000).toLocaleString([], { hour12: false });

type Limits = { warn?: number | null; crit?: number | null; min?: number | null; max?: number | null };

function MetricTip({ active, payload, label, unit, name }: { active?: boolean; payload?: readonly { value?: unknown }[]; label?: unknown; unit: string; name: string }) {
  if (!active || !payload || payload.length === 0) return null;
  const value = payload[0].value;
  return (
    <div className="fd-chart-tip">
      <span className="fd-chart-tip-time">{when(Number(label))}</span>
      <span className="fd-chart-tip-line fd-chart-info">
        <span className="fd-chart-swatch" aria-hidden="true" />
        {name}
        <b>{typeof value === "number" ? metricText(value, unit) : "—"}</b>
      </span>
    </div>
  );
}

/** One metric of a check over time: the readings as a line on a time axis, the warn and crit limits as dashed lines (when they are
 *  plain numbers), the scale from `min` to `max` when the check gave them (a limit outside it stretches the scale). The unit
 *  is part of the title. The key under it is plain HTML. */
export function MetricChart({ label, unit = "", points, warn, crit, min, max }: { label: string; unit?: string } & Limits & { points: MetricPoint[] }) {
  const data = points.map(([t, v]) => ({ t, v }));
  const title = unit ? `${label} (${unit})` : label;
  return (
    <figure className="fd-chart fd-metric" role="img" aria-label={`${title}: ${points.length} readings`}>
      <figcaption className="fd-chart-title">{title}</figcaption>
      <div className="fd-chart-plot">
        <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 320, height: 176 }}>
          <LineChart data={data} margin={{ top: 4, right: 20, bottom: 0, left: 0 }}>
            <CartesianGrid className="fd-chart-grid" vertical={false} />
            <XAxis dataKey="t" type="number" scale="time" domain={["dataMin", "dataMax"]} tickFormatter={hhmm} tickLine={false} minTickGap={32} />
            <YAxis domain={[min ?? "auto", max ?? "auto"]} tickFormatter={(v: number) => metricText(v, unit)} tickLine={false} width={64} />
            <Tooltip content={(p) => <MetricTip {...p} unit={unit} name={label} />} cursor={{ className: "fd-chart-cursor" }} isAnimationActive={false} />
            {warn != null && <ReferenceLine y={warn} className="fd-metric-warn" ifOverflow="extendDomain" />}
            {crit != null && <ReferenceLine y={crit} className="fd-metric-crit" ifOverflow="extendDomain" />}
            <Line dataKey="v" name={label} className="fd-chart-info" type="monotone" dot={false} activeDot={false} strokeWidth={2} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <ul className="fd-chart-key">
        <li className="fd-chart-info">
          <span className="fd-chart-swatch" aria-hidden="true" />
          {label}
        </li>
        {warn != null && (
          <li className="fd-metric-key-warn">
            <span className="fd-chart-swatch" aria-hidden="true" />
            warn {metricText(warn, unit)}
          </li>
        )}
        {crit != null && (
          <li className="fd-metric-key-crit">
            <span className="fd-chart-swatch" aria-hidden="true" />
            crit {metricText(crit, unit)}
          </li>
        )}
      </ul>
    </figure>
  );
}

/** A metric as a small line for a tile: no axes, the warn and crit limits as thin dashed lines. `label` names it. */
export function Sparkline({ label, points, warn, crit, min, max }: { label: string } & Limits & { points: MetricPoint[] }) {
  const data = points.map(([t, v]) => ({ t, v }));
  return (
    <div className="fd-spark" role="img" aria-label={`${label}: ${points.length} readings`}>
      <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 160, height: 32 }}>
        <LineChart data={data} margin={{ top: 3, right: 2, bottom: 3, left: 2 }}>
          <XAxis dataKey="t" type="number" scale="time" domain={["dataMin", "dataMax"]} hide />
          <YAxis domain={[min ?? "auto", max ?? "auto"]} hide />
          {warn != null && <ReferenceLine y={warn} className="fd-metric-warn" ifOverflow="extendDomain" />}
          {crit != null && <ReferenceLine y={crit} className="fd-metric-crit" ifOverflow="extendDomain" />}
          <Line dataKey="v" className="fd-chart-info" type="monotone" dot={false} activeDot={false} strokeWidth={1.5} isAnimationActive={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

/** The tiles of the dashboard: a grid of Tile, as many columns as fit. */
export function Tiles({ children }: { children: ReactNode }) {
  return <div className="fd-tiles">{children}</div>;
}

/** One check on the dashboard: its name (a link) and status, when it last ran, and its metrics (TileMetric) under them. */
export function Tile({ name, href, status, meta, children }: { name: string; href: string; status: ReactNode; meta?: ReactNode; children?: ReactNode }) {
  return (
    <section className="fd-tile" aria-label={name}>
      <div className="fd-tile-head">
        <a className="fd-title-link fd-truncate" href={href}>
          {name}
        </a>
        {status}
      </div>
      {meta && <span className="fd-meta fd-tile-meta">{meta}</span>}
      {children}
    </section>
  );
}

/** One metric in a Tile: its label, its value now (with unit) and its sparkline. */
export function TileMetric({ label, value, tone, children }: { label: string; value: string; tone?: "ok" | "warn" | "crit"; children: ReactNode }) {
  return (
    <div className="fd-tile-metric">
      <span className="fd-tile-metric-label fd-truncate">{label}</span>
      <b className={tone ? `fd-tile-metric-value fd-t-${tone}` : "fd-tile-metric-value"}>{value}</b>
      {children}
    </div>
  );
}

/** One line of a Chart: the key of its value in each point, its name, and its colour (a tone, or the plain text colour). */
export type ChartLine = { key: string; label: string; tone?: Exclude<Tone, "off"> | "text" };
/** A moment of a Chart: `t` seconds from the start and a value for each line (null: none was read). */
export type ChartPoint = { t: number } & Record<string, number | null>;

const clock = (t: number) => `${Math.floor(t / 60)}:${String(Math.round(t % 60)).padStart(2, "0")}`;

function ChartTip({ active, payload, label, unit, digits, lines }: { active?: boolean; payload?: readonly { dataKey?: unknown; value?: unknown }[]; label?: unknown; unit: string; digits: number; lines: ChartLine[] }) {
  if (!active || !payload || payload.length === 0) return null;
  return (
    <div className="fd-chart-tip">
      <span className="fd-chart-tip-time">{clock(Number(label))}</span>
      {lines.map((l) => {
        const value = payload.find((p) => p.dataKey === l.key)?.value;
        return (
          <span key={l.key} className={`fd-chart-tip-line fd-chart-${l.tone ?? "info"}`}>
            <span className="fd-chart-swatch" aria-hidden="true" />
            {l.label}
            <b>{typeof value === "number" ? `${value.toFixed(digits)}${unit}` : "—"}</b>
          </span>
        );
      })}
    </div>
  );
}

/** A line chart of readings over time (recharts): `points` in seconds from the start, one line per entry of `lines`, the
 *  values in `unit` (appended to the numbers). The scale runs from 0 to `max` (a known ceiling such as 100 %; without it, to the
 *  highest reading). Colours come from the tokens (tones). A figure to assistive tech: `label` names it. Hover, focus or touch
 *  shows the values at that moment. */
export function Chart({ label, points, lines, unit, max, digits = 0 }: { label: string; points: ChartPoint[]; lines: ChartLine[]; unit: string; max?: number; digits?: number }) {
  return (
    <figure className="fd-chart" role="img" aria-label={`${label}: ${lines.map((l) => l.label).join(", ")}`}>
      <figcaption className="fd-chart-title">{label}</figcaption>
      <div className="fd-chart-plot">
        <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 320, height: 176 }}>
          <LineChart data={points} margin={{ top: 4, right: 20, bottom: 0, left: 0 }}>
            <CartesianGrid className="fd-chart-grid" vertical={false} />
            <XAxis dataKey="t" type="number" domain={[0, "dataMax"]} tickFormatter={clock} tickLine={false} minTickGap={24} />
            <YAxis domain={[0, max ?? "auto"]} tickFormatter={(v: number) => `${v.toFixed(digits)}${unit}`} tickLine={false} width={56} />
            <Tooltip content={(p) => <ChartTip {...p} unit={unit} digits={digits} lines={lines} />} cursor={{ className: "fd-chart-cursor" }} isAnimationActive={false} />
            {lines.map((l) => (
              <Line key={l.key} dataKey={l.key} name={l.label} className={`fd-chart-${l.tone ?? "info"}`} type="monotone" dot={false} activeDot={false} strokeWidth={2} isAnimationActive={false} />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
      <ul className="fd-chart-key">
        {lines.map((l) => (
          <li key={l.key} className={`fd-chart-${l.tone ?? "info"}`}>
            <span className="fd-chart-swatch" aria-hidden="true" />
            {l.label}
          </li>
        ))}
      </ul>
    </figure>
  );
}
