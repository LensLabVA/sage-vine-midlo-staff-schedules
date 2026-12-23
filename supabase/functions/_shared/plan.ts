// Works out the out-of-office blocks for one location. Pure function (no database,
// no Google calls) so it can be tested against a real schedule file.

import {
  datesInWindow,
  dayOfWeek,
  MAX_DAYS_AHEAD,
  meetsThreshold,
  minutesToTime,
  timeToMinutes,
} from "./time.ts";
import { isUnavailableShift, type LocationRows, normalizeDate, type ShiftRow, staffKey } from "./csv.ts";

// How many days ahead to plan. Capped by MAX_DAYS_AHEAD.
const PLANNING_DAYS = MAX_DAYS_AHEAD;

export interface Employee {
  id: string;
  location_id: string;
  full_name: string;
  google_calendar_id: string | null;
  boulevard_staff_id: string | null;
  active: boolean;
}

export interface StoreHour {
  day_of_week: number;
  open_time: string | null;
  close_time: string | null;
  closed: boolean;
}

// A computed OOO block before it is written to the ledger.
export interface OooBlock {
  employee_id: string;
  event_date: string;
  start_time: string;
  end_time: string;
}

export interface Plan {
  blocks: OooBlock[];
  csvMinDate: string | null;
  csvMaxDate: string | null;
  planningUpperBound: string | null;
  todayStr: string;
}

export function planBlocks(
  { rows: shifts, coverage, minBlockMinutes }: LocationRows,
  employees: Employee[],
  hoursByDow: Map<number, StoreHour>,
  cutoff_date: string | undefined,
  today: Date,
): Plan {
  // Index shifts by employee+date. A staff member can have MULTIPLE rows on one
  // day (split shifts), so each key maps to an ARRAY (Fix 3). Each row is indexed
  // under BOTH its name and its Boulevard id so the employee match works either
  // way (name primary; boulevard_staff_id is the more robust key).
  const shiftKey = (match: string, date: string) =>
    `${match.trim().toLowerCase()}::${date}`;
  const shiftsByKey = new Map<string, ShiftRow[]>();
  const addToKey = (match: string | undefined, date: string, row: ShiftRow) => {
    if (!match) return;
    const key = shiftKey(match, date);
    const arr = shiftsByKey.get(key);
    if (arr) arr.push(row);
    else shiftsByKey.set(key, [row]);
  };
  for (const s of shifts) {
    addToKey(staffKey(s.staff), s.date, s);
    addToKey(s.staff_id, s.date, s);
  }

  // Fix 1: compute the CSV's OWN date range. The "no row = off" full-day block
  // is only applied to dates inside this range; dates outside it are left alone.
  let csvMinDate: string | null = coverage?.min ?? null; // lexicographic works for YYYY-MM-DD
  let csvMaxDate: string | null = coverage?.max ?? null;
  for (const s of shifts) {
    if (!s.date) continue;
    if (csvMinDate === null || s.date < csvMinDate) csvMinDate = s.date;
    if (csvMaxDate === null || s.date > csvMaxDate) csvMaxDate = s.date;
  }
  // Upper bound of the planning window: the earlier of the Tally cutoff date and
  // the CSV's last shift date. Days after the file ends are never blocked.
  const cutoff = normalizeDate(cutoff_date ?? "");
  const planningUpperBound = cutoff && csvMaxDate
    ? (cutoff < csvMaxDate ? cutoff : csvMaxDate)
    : csvMaxDate;

  // Planning window: today .. today + PLANNING_DAYS (capped at MAX_DAYS_AHEAD).
  const windowDays = Math.min(PLANNING_DAYS, MAX_DAYS_AHEAD);
  const dates = datesInWindow(today, windowDays);
  const todayStr = dates[0];

  // --- Compute OOO blocks ---------------------------------------------------
  const blocks: OooBlock[] = [];

  for (const emp of employees) {
    for (const date of dates) {
      // Fix 1: only act on dates the CSV actually covers.
      if (
        !csvMinDate || date < csvMinDate ||
        (planningUpperBound && date > planningUpperBound)
      ) {
        continue;
      }

      const dow = dayOfWeek(date);
      const hours = hoursByDow.get(dow);

      // Store closed that day (or no hours configured) -> nothing to block.
      if (!hours || hours.closed) continue;

      const openMin = timeToMinutes(hours.open_time);
      const closeMin = timeToMinutes(hours.close_time);
      if (openMin === null || closeMin === null || closeMin <= openMin) {
        continue;
      }

      // Block the whole working window (off / unavailable / malformed day).
      const pushOffDay = () => {
        blocks.push({
          employee_id: emp.id,
          event_date: date,
          start_time: minutesToTime(openMin),
          end_time: minutesToTime(closeMin),
        });
      };

      // All CSV rows for this employee on this date (split shifts -> many).
      const dayShifts =
        shiftsByKey.get(shiftKey(staffKey(emp.full_name), date)) ??
        (emp.boulevard_staff_id
          ? shiftsByKey.get(shiftKey(emp.boulevard_staff_id, date))
          : undefined) ??
        [];

      // Fix 2: drop "Unavailable" rows (Boulevard's 12:00AM-11:59PM day-off).
      const workingShifts = dayShifts.filter((s) => !isUnavailableShift(s));

      // Off day: no CSV row, OR every row was "Unavailable" -> block whole day.
      if (workingShifts.length === 0) {
        pushOffDay();
        continue;
      }

      // Parse + validate the working shifts. A malformed/inverted time is
      // treated conservatively as "off the whole day".
      const parsed: Array<{ start: number; end: number }> = [];
      let malformed = false;
      for (const s of workingShifts) {
        const st = timeToMinutes(s.start);
        const en = timeToMinutes(s.end);
        if (st === null || en === null || en <= st) {
          malformed = true;
          break;
        }
        parsed.push({ start: st, end: en });
      }
      if (malformed) {
        pushOffDay();
        continue;
      }
      parsed.sort((a, b) => a.start - b.start);

      // Merge overlapping / adjacent shifts so gaps are computed on the TRUE
      // worked coverage (Fix 3).
      const merged: Array<{ start: number; end: number }> = [];
      for (const p of parsed) {
        const last = merged[merged.length - 1];
        if (last && p.start <= last.end) {
          last.end = Math.max(last.end, p.end);
        } else {
          merged.push({ start: p.start, end: p.end });
        }
      }

      // Fix 3: block every non-working gap inside the store window:
      //   (a) open -> first shift start
      //   (b) end of shift N -> start of shift N+1
      //   (c) last shift end -> close
      // Each candidate is clamped to [open, close] and kept only if it meets the
      // 15-minute threshold.
      const pushGap = (startMin: number, endMin: number) => {
        const s = Math.max(startMin, openMin);
        const e = Math.min(endMin, closeMin);
        if (e <= s) return;
        if (minBlockMinutes ? e - s < minBlockMinutes : !meetsThreshold(s, e)) return; // too short
        blocks.push({
          employee_id: emp.id,
          event_date: date,
          start_time: minutesToTime(s),
          end_time: minutesToTime(e),
        });
      };

      pushGap(openMin, merged[0].start); // (a)
      for (let k = 0; k < merged.length - 1; k++) { // (b)
        pushGap(merged[k].end, merged[k + 1].start);
      }
      pushGap(merged[merged.length - 1].end, closeMin); // (c)
    }
  }

  return { blocks, csvMinDate, csvMaxDate, planningUpperBound, todayStr };
}
