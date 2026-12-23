// Boulevard schedule CSV parsing. Pure functions, no Deno or Supabase imports, so
// they can be unit tested (see csv.test.ts).
//
// Real export format, confirmed from the "Schedule Records" files uploaded through
// the live Tally form (Nov 2026):
//   ScheduleRecord id, Location Id, Staff Id, Start On, Start At, End At
//   Start On = M/D/YYYY, Start At / End At = "9:30:00 AM"
//   A day off is a 12:00:00 AM - 11:59:59 PM row. The first data row is a junk
//   "All" row. There is NO staff name column, so staff match on Staff Id only.
//   One file holds EVERY location, so rows must be filtered by Location Id.

import { timeToMinutes } from "./time.ts";

export interface ShiftRow {
  staff: string; // staff display name ("" when the export has none)
  staff_id?: string; // Boulevard staff id (the match key in the real export)
  location?: string; // Boulevard location id (UUID), when the export has it
  date: string; // YYYY-MM-DD
  start: string; // HH:MM:SS
  end: string; // HH:MM:SS
  label?: string; // any descriptive field that may carry "Unavailable"
}

export interface ParsedCsv {
  rows: ShiftRow[]; // working time
  hasLocationColumn: boolean;
  // "Schedule detail" report only. Its rows are the open (bookable) time, so
  // everything else in store hours is busy, even a 10 minute appointment.
  detail?: { coverage: Map<string, { min: string; max: string }> };
}

export interface LocationRows {
  rows: ShiftRow[];
  coverage?: { min: string; max: string };
  minBlockMinutes?: number;
}

// "Nikki Gooding, NP" and "Nikki Gooding at Midlothian location" are one person.
export function staffKey(name: string): string {
  return name.toLowerCase().replace(/ at .* location$/, "").split(",")[0].replace(/\s+/g, " ").trim();
}

// Exact header names per field, most specific first. Exact matches always win.
// The fallback matches whole words only, so "to" cannot match "Store" or "Total".
// Fields are resolved in this order and a column is never used twice.
const FIELDS: Array<[string, string[], string[]]> = [
  ["staff_id", ["staff id", "staff_id", "employee id", "boulevard id"], []],
  ["location", ["location id", "location_id"], []],
  ["date", ["start on", "date", "shift date", "day"], ["date"]],
  ["start", ["start at", "start time", "shift start", "start", "clock in", "from"], ["start"]],
  ["end", ["end at", "end time", "shift end", "end", "clock out", "to"], ["end"]],
  ["name", ["staff name", "employee name", "staff", "employee", "provider", "name"], ["staff", "employee", "provider"]],
  ["label", ["availability", "status", "type", "label", "notes"], ["availability", "status"]],
];

export function resolveColumns(headerCells: string[]): Record<string, number> {
  const header = headerCells.map((h) => h.replace(/^\uFEFF/, "").trim().toLowerCase());
  const used = new Set<number>();
  const out: Record<string, number> = {};
  const take = (field: string, idx: number) => {
    if (idx < 0) return false;
    out[field] = idx;
    used.add(idx);
    return true;
  };
  for (const [field, exact] of FIELDS) {
    for (const name of exact) {
      if (take(field, header.findIndex((h, i) => !used.has(i) && h === name))) break;
    }
  }
  for (const [field, , words] of FIELDS) {
    if (field in out) continue;
    for (const w of words) {
      const hit = header.findIndex((h, i) =>
        !used.has(i) && h.split(/[^a-z0-9]+/).includes(w) && !/\b(id|hours|total)\b/.test(h)
      );
      if (take(field, hit)) break;
    }
    if (!(field in out)) out[field] = -1;
  }
  return out;
}

export function parseBoulevardCsv(csv: string): ParsedCsv {
  const lines = csv.split(/\r\n|\r|\n/).filter((l) => l.trim() !== "");
  if (lines.length < 2) return { rows: [], hasLocationColumn: false };
  const head = splitCsvLine(lines[0]).map((h) => h.replace(/^\uFEFF/, "").trim().toLowerCase());
  if (head.includes("schedule activity type") && head.includes("schedule date")) {
    return parseScheduleDetail(head, lines.slice(1));
  }
  const col = resolveColumns(splitCsvLine(lines[0]));
  if (col.date < 0 || col.start < 0 || col.end < 0 || (col.staff_id < 0 && col.name < 0)) {
    throw new Error(`Unrecognized schedule file. Headers found: ${lines[0].slice(0, 300)}`);
  }
  const rows: ShiftRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cells = splitCsvLine(lines[i]);
    const get = (idx: number) => (idx >= 0 && idx < cells.length ? cells[idx].trim() : "");
    const date = normalizeDate(get(col.date));
    if (!date) continue; // junk rows such as "All" have no date
    rows.push({
      staff: get(col.name),
      staff_id: get(col.staff_id) || undefined,
      location: get(col.location) || undefined,
      date,
      start: normalizeTime(get(col.start)),
      end: normalizeTime(get(col.end)),
      label: get(col.label) || undefined,
    });
  }
  return { rows, hasLocationColumn: col.location >= 0 };
}

// Boulevard "Schedule detail" report: one row per activity (open time, service,
// timeblock) with location and staff NAMES. It also carries client names, which are
// never read here. Only "open time" is bookable; any overlapping busy row is cut out.
function parseScheduleDetail(head: string[], lines: string[]): ParsedCsv {
  const at = (h: string) => head.indexOf(h);
  const c = {
    loc: at("location name"), staff: at("staff name"), date: at("schedule date"),
    start: at("start time"), end: at("end time"), type: at("schedule activity type"),
  };
  if (Object.values(c).some((i) => i < 0)) throw new Error("Unrecognized schedule detail file: a column is missing");
  type Span = { s: number; e: number };
  const open = new Map<string, Span[]>(), busy = new Map<string, Span[]>();
  const coverage = new Map<string, { min: string; max: string }>();
  for (const line of lines) {
    const cells = splitCsvLine(line).map((v) => v.trim());
    const date = normalizeDate(cells[c.date] ?? "");
    const location = (cells[c.loc] ?? "").toLowerCase();
    if (!date || !location) continue;
    const cov = coverage.get(location);
    if (!cov) coverage.set(location, { min: date, max: date });
    else { if (date < cov.min) cov.min = date; if (date > cov.max) cov.max = date; }
    const s = timeToMinutes(normalizeTime(cells[c.start] ?? ""));
    const e = timeToMinutes(normalizeTime(cells[c.end] ?? ""));
    if (s === null || e === null || e <= s) continue; // totals and zero-length notes
    const key = [location, cells[c.staff], date].join("\u0000");
    const into = cells[c.type].toLowerCase() === "open time" ? open : busy;
    into.set(key, [...(into.get(key) ?? []), { s, e }]);
  }
  const hhmmss = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}:00`;
  const rows: ShiftRow[] = [];
  for (const [key, spans] of open) {
    const [location, staff, date] = key.split("\u0000");
    let free = spans;
    for (const b of busy.get(key) ?? []) {
      free = free.flatMap((f) =>
        b.e <= f.s || b.s >= f.e ? [f] : [{ s: f.s, e: b.s }, { s: b.e, e: f.e }].filter((x) => x.e > x.s)
      );
    }
    for (const f of free) rows.push({ staff, location, date, start: hhmmss(f.s), end: hhmmss(f.e) });
  }
  return { rows, hasLocationColumn: true, detail: { coverage } };
}

// Keep only this location's rows. Throws instead of guessing: planning one branch
// from another branch's shifts would block or open the wrong calendars.
export function rowsForLocation(
  parsed: ParsedCsv,
  loc: { boulevard_location_uuid: string; name: string } | null,
): LocationRows {
  if (!parsed.hasLocationColumn) return { rows: parsed.rows };
  if (!loc) throw new Error("The file has several locations but this location is not set up in `locations`");
  const want = (parsed.detail ? loc.name : loc.boulevard_location_uuid).toLowerCase();
  const rows = parsed.rows.filter((r) => (r.location ?? "").toLowerCase() === want);
  if (rows.length === 0) throw new Error("The file has no shifts for this location. Nothing was changed.");
  return parsed.detail ? { rows, coverage: parsed.detail.coverage.get(want), minBlockMinutes: 1 } : { rows };
}

// Split a single CSV line into fields, honoring double-quoted fields (which may
// contain commas and escaped "" quotes). Kept small and dependency-free.
export function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; } // escaped quote
        else inQuotes = false;
      } else cur += ch;
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

// Normalize a date cell to YYYY-MM-DD. Handles YYYY-MM-DD and M/D/YYYY (the two
// most likely Boulevard export shapes). Returns "" when it can't be parsed.
export function normalizeDate(raw: string): string {
  const s = raw.trim();
  if (!s) return "";
  // Already ISO (optionally with a time component we discard).
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  // US-style M/D/YYYY or M/D/YY.
  // Report style "Dec 24, 2026".
  const long = s.match(/^([A-Za-z]{3})[a-z]* (\d{1,2}), (\d{4})$/);
  if (long) {
    const m = "janfebmaraprmayjunjulaugsepoctnovdec".indexOf(long[1].toLowerCase()) / 3 + 1;
    return m >= 1 && Number.isInteger(m) ? `${long[3]}-${String(m).padStart(2, "0")}-${long[2].padStart(2, "0")}` : "";
  }
  const us = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (us) {
    let [, mm, dd, yy] = us;
    if (yy.length === 2) yy = `20${yy}`;
    return `${yy}-${mm.padStart(2, "0")}-${dd.padStart(2, "0")}`;
  }
  return "";
}

// Normalize a time cell to HH:MM:SS (24h). Handles "9:00AM", "12:00 AM",
// "11:59 PM", "09:00", "9:00:00". Returns "" when empty / unparseable; the caller
// treats an empty/invalid time as a malformed shift (conservatively a day off).
export function normalizeTime(raw: string): string {
  const s = raw.trim().toUpperCase();
  if (!s) return "";
  const m = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/);
  if (!m) return "";
  let h = Number(m[1]);
  const min = m[2];
  const sec = m[3] ?? "00";
  const ampm = m[4];
  if (ampm === "AM") {
    if (h === 12) h = 0;
  } else if (ampm === "PM") {
    if (h !== 12) h += 12;
  }
  if (h > 23 || Number(min) > 59) return "";
  return `${String(h).padStart(2, "0")}:${min}:${sec}`;
}

// Fix 2 — a CSV row is an OFF/unavailable day when it is explicitly labeled
// "Unavailable" (Boulevard's day-off marker), OR when it spans effectively the
// whole day (start at/near 00:00, end at/near 23:59).
export function isUnavailableShift(s: ShiftRow): boolean {
  if ((s.label ?? "").toLowerCase().includes("unavailable")) return true;
  const start = timeToMinutes(s.start);
  const end = timeToMinutes(s.end);
  const FULL_DAY_START_MAX = 5; // <= 00:05 counts as "near midnight" open
  const FULL_DAY_END_MIN = 23 * 60 + 54; // >= 23:54 counts as "near 11:59pm" close
  return (
    start !== null && end !== null &&
    start <= FULL_DAY_START_MAX && end >= FULL_DAY_END_MIN
  );
}
