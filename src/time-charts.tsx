import React from "react";

import { useRender } from "./render-context.js";
import { MonthEstimate } from "./estimate.js";
import { DayHourCube } from "./stats.js";
import { Datum, formatCount } from "./charts.js";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/**
 * Safely serialize data to JSON for embedding inside a <script> tag.
 * Replaces `<` with `\u003c` to prevent `</script>` breakout and HTML comment injection.
 */
export function safeJsonForScript(data: unknown): string {
  return JSON.stringify(data).replace(/</g, "\\u003c");
}

/**
 * The clickable year -> month -> day -> hour chart.
 *
 * Only the leaves travel: one number per day and hour, sparsely. Every level
 * above is summed in the browser, so the four levels cannot disagree - and a
 * decade of hourly buckets would be 87 600 numbers if it shipped dense.
 *
 * Server-rendered charts sit above this one, so a reader with no JavaScript
 * still gets the year and hour-of-day pictures and every number in a table.
 */
export const Drilldown: React.FunctionComponent<{
  id: string;
  cube: DayHourCube;
}> = ({ id, cube }) => {
  const { base } = useRender();

  return (
    <div className="viz-figure">
      <div className="viz-figure-caption">
        <strong>Drill down</strong>
        <span className="viz-note">
          {" "}
          click a year, then a month, then a day
        </span>
      </div>
      <div className="drilldown" data-drilldown={`${id}-data`} />
      <script
        type="application/json"
        id={`${id}-data`}
        dangerouslySetInnerHTML={{ __html: safeJsonForScript(cube) }}
      />
      <script src={`${base}drilldown.js`} defer />
    </div>
  );
};

export function yearData(
  byYear: Record<string, number>,
  estimates: Record<string, MonthEstimate> = {},
): Array<Datum> {
  const years = Object.keys(byYear).sort();
  if (years.length === 0) return [];

  // Every year between the first and the last, so a silent year reads as a gap
  // rather than being closed up as if it never happened.
  const from = Number(years[0]);
  const to = Number(years[years.length - 1]);
  const all: Array<Datum> = [];
  for (let year = from; year <= to; year++) {
    all.push({
      label: String(year),
      value: byYear[String(year)] || 0,
      estimate: estimates[String(year)],
    });
  }
  return all;
}

export function hourData(byHour: Array<number>): Array<Datum> {
  return byHour.map((value, hour) => ({
    label: String(hour),
    value,
    title: `${String(hour).padStart(2, "0")}:00 - ${formatCount(value)} messages`,
  }));
}

export function weekdayData(byWeekday: Array<number>): Array<Datum> {
  return byWeekday.map((value, i) => ({ label: WEEKDAYS[i], value }));
}

export function monthData(
  byMonth: Record<string, number>,
  estimates: Record<string, MonthEstimate> = {},
): Array<Datum> {
  const months = Object.keys(byMonth).sort();
  if (months.length === 0) return [];

  const all: Array<Datum> = [];
  const [firstYear, firstMonth] = months[0].split("-").map(Number);
  const [lastYear, lastMonth] = months[months.length - 1]
    .split("-")
    .map(Number);
  let year = firstYear;
  let month = firstMonth;

  while (year < lastYear || (year === lastYear && month <= lastMonth)) {
    const key = `${year}-${String(month).padStart(2, "0")}`;
    all.push({
      label: key,
      value: byMonth[key] || 0,
      estimate: estimates[key],
    });
    month++;
    if (month > 12) {
      month = 1;
      year++;
    }
  }

  return all;
}
