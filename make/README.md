# Midlothian schedule upload: Make + Tally

Build new, never touch old. Do not edit the live scenario `SA_csv_upload` (4755474) or Tally form `ja9Dk9`.

## Before you start
- Supabase project `ifiurgmzizyhnhrbvpho`: migrations 0001 to 0003 applied, both functions deployed.
- Each `.midlo` Gmail shares its own calendar with the one Google account used in Make, with "Make changes to events".

## Tally form
Duplicate form `ja9Dk9` and title it "Midlothian schedule upload". Keep the 4 questions: CSV file, cutoff date, name, email.
After duplicating, check the question ids. If they changed, remap modules 3 and 5 in Make.

## Import into Make
1. Create a new scenario and import `midlothian-schedule-upload.blueprint.json`. Leave it off.
2. Module 2: add a new Tally webhook for the new form.
3. Modules 10 and 13: pick the one Google connection. The calendar comes from the backend, so there is no per-staff router.
4. Modules 6 and 16: replace `REPLACE_WITH_MIDLOTHIAN_ANON_KEY`.
5. Module 5 reuses the live scenario's JSON data structure. Do not edit that structure.
6. Scenario settings: check "Store incomplete executions" and sequential processing are on.
7. Run once with a "lens test" upload, check all 4 calendars, then turn it on.

## Cutoff date
A full export runs about 5 months ahead, roughly 700 blocks for the 4 staff. Each one waits 1 second, and a re-upload deletes the old ones too.
Use a cutoff of about 60 to 90 days so a run stays well inside Make's run time limit.
