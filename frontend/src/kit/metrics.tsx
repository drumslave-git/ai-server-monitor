// The kit's charts of one check metric over time (recharts): a full chart with the warn and crit lines, and a sparkline for tiles.
import type { ReactNode } from "react";
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

/** A reading: [unix seconds, value]. */
export type MetricPoint = [number, number];

/** A value with its unit of measure as the check printed it: "91%", "0.35 s", "512 MB". null: undetermined. */
export function metricText(value: number | null | undefined, uom = ""): string {
  if (value === null || value === undefined) return "—";
  const text = String(Number(value.toFixed(2)));
  if (!uom) return text;
  return uom === "%" ? `${text}%` : `${text} ${uom}`;
}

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
