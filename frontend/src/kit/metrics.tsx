// The kit's charts (recharts): one metric of a check over time with its warn and crit lines, and a line chart of readings over time.
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Text, Tooltip, XAxis, YAxis, type XAxisTickContentProps } from "recharts";
import { metricText, rootPx, type Tone } from "./index";

/** A reading: [unix seconds, value]. */
export type MetricPoint = [number, number];

/** The hour and minute of a Unix time, in the viewer's time zone. */
const hhmm = (t: number) => new Date(t * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
/** The day and the time of a Unix time, in the viewer's time zone and language: the labels of a span of several days. */
const dayAndTime = (t: number) => new Date(t * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const DAY = 86_400;
const when = (t: number) => new Date(t * 1000).toLocaleString([], { hourCycle: "h23" });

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

/** The axes' numbers in the text colour: recharts writes a tick's colour into its inline style (from the axis's stroke, grey
 *  #666 by default), which a stylesheet cannot override, so the ticks take the colour of the chart (`.fd-chart`, the text colour). */
const tick = { fill: "currentColor" };

/** The axes' numbers are `.fd-chart .recharts-cartesian-axis-tick-value` (kit.css): this font size in rem. The room the chart
 *  leaves for them is worked out from it (see chartRoom), so a number never reaches past the edge of the picture, where the
 *  svg clips it; tests/unit/kit/metrics.test.tsx checks that this is the size kit.css gives them. */
export const TICK_FONT_REM = 0.9375;
/** A line of those numbers is this many times its font size tall (the font's own line height is about 1.2; one more fifth
 *  is left for its descent and the rounding of the browser). */
const TICK_LINE_EM = 1.4;
/** The gap between the plot and the time scale's numbers (the marks between them are off, so their length, tickSize, is 0). */
const TICK_GAP = 4;

/** What a chart's drawing is to the reader: no focus stop (recharts' accessibility layer showed a value's tooltip on the
 *  focus, ASM-68) and no image of its own: the figure round it is the image, named by its title. Without the layer's role
 *  recharts' bare svg read as a second image inside it. */
const DRAWING = { accessibilityLayer: false, role: "presentation" } as const;

/** The room the plot leaves for its numbers, in px, from the size of one line of them. The value scale's top and bottom numbers
 *  stand centred on the plot's top and foot: the top margin is half a line (the foot one falls in the time scale's band, under
 *  the plot, which is the gap and one line). */
export function chartRoom(rem: number = rootPx()) {
  const line = Math.ceil(TICK_FONT_REM * TICK_LINE_EM * rem);
  return { top: Math.ceil(line / 2), band: line + TICK_GAP, gap: TICK_GAP };
}

/** The time scale's labels as recharts writes them, but the first starts at its mark and the last ends at it, so neither runs
 *  into the value scale's labels at the left nor sticks out of the chart at the right; the ones between stand centred. */
function TimeTick(props: XAxisTickContentProps) {
  const { index, visibleTicksCount, tickFormatter, payload } = props;
  const anchor = index === 0 ? "start" : index === visibleTicksCount - 1 ? "end" : "middle";
  return (
    <Text {...props} textAnchor={anchor}>
      {tickFormatter ? tickFormatter(payload.value, index) : String(payload.value)}
    </Text>
  );
}
const timeTick = (props: XAxisTickContentProps) => <TimeTick {...props} {...tick} />;

/** One metric of a check over time: the readings as a line on a time axis, the warn and crit limits as dashed lines (when they are
 *  plain numbers), the scale from `min` to `max` when the check gave them (a limit outside it stretches the scale). The unit
 *  is part of the title. The key under it is plain HTML. */
/** Seconds from the first reading to the last (0 for fewer than two). A loop, not `Math.max(...times)`: spread into one call,
 *  a long series overflows the stack. */
export function timeSpan(points: MetricPoint[]): number {
  if (points.length < 2) return 0;
  let first = Infinity;
  let last = -Infinity;
  for (const [t] of points) {
    if (t < first) first = t;
    if (t > last) last = t;
  }
  return last - first;
}

export function MetricChart({ label, unit = "", points, warn, crit, min, max }: { label: string; unit?: string } & Limits & { points: MetricPoint[] }) {
  const room = chartRoom();
  const data = points.map(([t, v]) => ({ t, v }));
  const title = unit ? `${label} (${unit})` : label;
  // readings over more than a day: the time alone repeats ("14:00, 02:00, 14:00"), so the labels name the day too
  const format = timeSpan(points) > DAY ? dayAndTime : hhmm;
  return (
    <figure className="fd-chart fd-metric" role="img" aria-label={`${title}: ${points.length} readings`}>
      <figcaption className="fd-chart-title">{title}</figcaption>
      <div className="fd-chart-plot">
        <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 320, height: 176 }}>
          <LineChart data={data} margin={{ top: room.top, right: 20, bottom: 0, left: 0 }} {...DRAWING}>
            <CartesianGrid className="fd-chart-grid" vertical={false} />
            <XAxis dataKey="t" type="number" scale="time" domain={["dataMin", "dataMax"]} tickFormatter={format} tickLine={false} minTickGap={32} tick={timeTick} height={room.band} tickSize={0} tickMargin={room.gap} />
            <YAxis domain={[min ?? "auto", max ?? "auto"]} tickFormatter={(v: number) => metricText(v, unit)} tickLine={false} tick={tick} width="auto" />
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
 *  highest reading). Colours come from the tokens (tones). A figure to assistive tech: `label` names it. Hover or touch
 *  shows the values at that moment, never the focus (ASM-68): recharts' accessibility layer, which takes the chart into the
 *  Tab order and shows them for the focus, is off (the figure is one image to assistive tech). */
export function Chart({ label, points, lines, unit, max, digits = 0 }: { label: string; points: ChartPoint[]; lines: ChartLine[]; unit: string; max?: number; digits?: number }) {
  const room = chartRoom();
  return (
    <figure className="fd-chart" role="img" aria-label={`${label}: ${lines.map((l) => l.label).join(", ")}`}>
      <figcaption className="fd-chart-title">{label}</figcaption>
      <div className="fd-chart-plot">
        <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 320, height: 176 }}>
          <LineChart data={points} margin={{ top: room.top, right: 20, bottom: 0, left: 0 }} {...DRAWING}>
            <CartesianGrid className="fd-chart-grid" vertical={false} />
            <XAxis dataKey="t" type="number" domain={[0, "dataMax"]} tickFormatter={clock} tickLine={false} minTickGap={24} tick={timeTick} height={room.band} tickSize={0} tickMargin={room.gap} />
            <YAxis domain={[0, max ?? "auto"]} tickFormatter={(v: number) => `${v.toFixed(digits)}${unit}`} tickLine={false} tick={tick} width="auto" />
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
