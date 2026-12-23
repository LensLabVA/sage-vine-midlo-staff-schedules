// process-schedule
//
// The "brain" of the shift half. Make POSTs the RAW Boulevard shift CSV here; the
// function parses it, computes out-of-office (OOO) blocks per staff member, writes
// them to the `ooo_events` ledger as pending, and returns a per-employee plan of
// Google Calendar events to CREATE and to DELETE. This function does NO Google
// Calendar calls — Make performs every create/delete and then calls record-results
// with the resulting google_event_ids. (This matches the old Make scenario
// contract documented in docs/old-make-scenario.md — task 7.)
//
// Request body:
//   { csv, cutoff_date?, uploaded_by_name?, uploaded_by_email?, location_id }
//     csv         : raw Boulevard CSV export text (parsed in-function, below)
//     cutoff_date : optional Tally "cutoff date" (YYYY-MM-DD); upper bound of the
//                   planning window (preferred over the CSV's last shift date)
//     location_id : scopes which employees / store_hours / ooo_events are used
//
// Response body:
//   { batch_id, employees: [ {
//       employee_name,
//       google_calendar_id,
//       events_to_create: [ { ooo_event_id, start_at, end_at } ],
//       events_to_delete: [ { ooo_event_id, google_event_id } ]
//   } ] }
//   (batch_id is returned so Make can pass it to record-results afterward.)
//
// Core scheduling rules (unchanged from fixes 1-3):
//   * Staff are READ FROM `employees` filtered by location_id — never hardcoded.
//   * A day with no CSV shift row for an employee = OFF = block the whole working
//     day (store open -> close). This only applies INSIDE the CSV's own date range
//     (optionally capped by cutoff_date) — never past it (Fix 1).
//   * A Boulevard 12:00AM-11:59PM "Unavailable" row is a day OFF, not working time
//     (Fix 2).
//   * Split shifts: block every non-working gap (open->first, between shifts,
//     last->close); overlapping intervals are merged first (Fix 3).
//   * Blocks shorter than MIN_THRESHOLD_MINUTES (15) are skipped.
//   * Planning window capped at MAX_DAYS_AHEAD (365). All math in America/New_York.

import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { corsHeaders, handlePreflight } from "../_shared/cors.ts";
import { parseBoulevardCsv, rowsForLocation } from "../_shared/csv.ts";
import { type Employee, planBlocks, type StoreHour } from "../_shared/plan.ts";
import { toZonedTimestamp } from "../_shared/time.ts";

// --- Types -----------------------------------------------------------------

interface RequestBody {
  csv: string;
  cutoff_date?: string;
  uploaded_by_name?: string;
  uploaded_by_email?: string;
  location_id?: string;
}

// Per-employee plan returned to Make.
interface EmployeePayload {
  employee_name: string;
  google_calendar_id: string | null;
  events_to_create: Array<{ ooo_event_id: string; start_at: string; end_at: string }>;
  events_to_delete: Array<{ ooo_event_id: string; google_event_id: string }>;
}

serve(async (req: Request) => {
  const preflight = handlePreflight(req);
  if (preflight) return preflight;

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });

  try {
    const {
      csv,
      cutoff_date,
      uploaded_by_name,
      uploaded_by_email,
      location_id: bodyLocation,
    }: RequestBody = await req.json();
    // Make sends the branch in the URL (?location_id=SV00002).
    const location_id = bodyLocation || new URL(req.url).searchParams.get("location_id") || "";

    if (!csv || typeof csv !== "string") {
      return json({ error: "csv (raw CSV text) is required" }, 400);
    }
    if (!location_id) return json({ error: "location_id is required" }, 400);

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    // One Boulevard export holds every location, so look up this location's
    // Boulevard id and keep only its rows. Throws before anything is written.
    const { data: loc, error: locErr } = await supabase
      .from("locations")
      .select("boulevard_location_uuid")
      .eq("location_id", location_id)
      .maybeSingle();
    if (locErr) throw locErr;
    const shifts = rowsForLocation(parseBoulevardCsv(csv), loc?.boulevard_location_uuid ?? null);

    // Create the upload_batches row for this run (Make no longer pre-creates it;
    // the CSV now arrives here raw). record-results finalizes it afterward.
    const uploadedBy = [uploaded_by_name, uploaded_by_email]
      .filter((v) => v && String(v).trim())
      .join(" / ") || null;
    const { data: batch, error: batchErr } = await supabase
      .from("upload_batches")
      .insert({
        location_id,
        uploaded_by: uploadedBy,
        status: "processing",
        row_count: shifts.length,
      })
      .select("id")
      .single();
    if (batchErr || !batch) {
      return json({ error: `could not create batch: ${batchErr?.message}` }, 500);
    }
    const batch_id = batch.id as string;

    // Load active employees for THIS location (never hardcoded).
    const { data: employees, error: empErr } = await supabase
      .from("employees")
      .select(
        "id, location_id, full_name, google_calendar_id, boulevard_staff_id, active",
      )
      .eq("location_id", location_id)
      .eq("active", true);
    if (empErr) throw empErr;

    // Load store hours for this location, keyed by day_of_week.
    const { data: hoursRows, error: hoursErr } = await supabase
      .from("store_hours")
      .select("day_of_week, open_time, close_time, closed")
      .eq("location_id", location_id);
    if (hoursErr) throw hoursErr;
    const hoursByDow = new Map<number, StoreHour>();
    for (const h of (hoursRows ?? []) as StoreHour[]) {
      hoursByDow.set(h.day_of_week, h);
    }

    const { blocks, csvMinDate, csvMaxDate, planningUpperBound, todayStr } = planBlocks(
      shifts,
      (employees ?? []) as Employee[],
      hoursByDow,
      cutoff_date,
      new Date(),
    );

    // --- Fix 4: idempotent re-upload — compute events_to_delete ----------------
    // Instead of deleting here, we RETURN this location's existing FUTURE OOO
    // events (status 'created', with a google_event_id) inside the planning window
    // so Make deletes them from Google and record-results then marks them deleted.
    // Scope is strict: this location only, event_date within
    // [max(today, csvMin), planningUpperBound]. Past events / other locations are
    // never touched. (No Google call happens in this function.)
    const deleteByEmp = new Map<string, Array<{ ooo_event_id: string; google_event_id: string }>>();
    if (csvMinDate) {
      const delLower = csvMinDate < todayStr ? todayStr : csvMinDate;
      const delUpper = planningUpperBound ?? csvMaxDate;

      let existingQuery = supabase
        .from("ooo_events")
        .select("id, employee_id, google_event_id, event_date")
        .eq("location_id", location_id)
        .eq("status", "created")
        .not("google_event_id", "is", null)
        .gte("event_date", delLower);
      if (delUpper) existingQuery = existingQuery.lte("event_date", delUpper);
      const { data: existing, error: existErr } = await existingQuery;
      if (existErr) throw existErr;

      for (const row of existing ?? []) {
        const empId = row.employee_id as string;
        const arr = deleteByEmp.get(empId) ?? [];
        arr.push({
          ooo_event_id: row.id as string,
          google_event_id: row.google_event_id as string,
        });
        deleteByEmp.set(empId, arr);
      }
    }

    // --- Persist the new blocks as pending ------------------------------------
    // Each inserted row's generated id IS its ooo_event_id (returned to Make).
    let insertedIds: string[] = [];
    if (blocks.length > 0) {
      const { data: inserted, error: insErr } = await supabase
        .from("ooo_events")
        .insert(
          blocks.map((b) => ({
            employee_id: b.employee_id,
            location_id,
            batch_id,
            event_date: b.event_date,
            start_time: b.start_time,
            end_time: b.end_time,
            all_day: false,
            status: "pending",
          })),
        )
        .select("id");
      if (insErr) throw insErr;
      insertedIds = (inserted ?? []).map((r) => r.id as string);
    }

    // --- Group the plan per employee ------------------------------------------
    const empById = new Map<string, Employee>();
    for (const emp of (employees ?? []) as Employee[]) empById.set(emp.id, emp);

    const payloadByEmp = new Map<string, EmployeePayload>();
    const ensurePayload = (empId: string): EmployeePayload | null => {
      const emp = empById.get(empId);
      // A delete row could reference an employee no longer in `employees`; we have
      // no calendar id for them, so Make can't action it — skip (rare edge case).
      if (!emp) return null;
      let p = payloadByEmp.get(empId);
      if (!p) {
        p = {
          employee_name: emp.full_name,
          google_calendar_id: emp.google_calendar_id,
          events_to_create: [],
          events_to_delete: [],
        };
        payloadByEmp.set(empId, p);
      }
      return p;
    };

    // creates (pair each block with its freshly-generated ooo_event_id)
    for (let i = 0; i < blocks.length; i++) {
      const id = insertedIds[i];
      if (!id) continue;
      const block = blocks[i];
      const p = ensurePayload(block.employee_id);
      if (!p) continue;
      p.events_to_create.push({
        ooo_event_id: id,
        start_at: toZonedTimestamp(block.event_date, block.start_time),
        end_at: toZonedTimestamp(block.event_date, block.end_time),
      });
    }

    // deletes
    for (const [empId, dels] of deleteByEmp) {
      const p = ensurePayload(empId);
      if (!p) continue;
      p.events_to_delete.push(...dels);
    }

    return json({ batch_id, employees: Array.from(payloadByEmp.values()) });
  } catch (err) {
    return json({ error: String(err) }, 500);
  }
});
