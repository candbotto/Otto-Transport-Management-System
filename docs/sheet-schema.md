# OTMS V2 – Google Sheets schema

Source of truth for code: [`backend/src/config/sheets.map.js`](../backend/src/config/sheets.map.js).
Check a spreadsheet against it (reads row 1 only, writes nothing): `cd backend && npm run check:sheets`.

## Rules

- **Row 1 is the header.** The API maps fields by header **name**, so column order can change but names must match exactly.
- **Never rename headers** without updating `sheets.map.js`.
- **IDs are permanent**, format `PREFIX-number` (e.g. `VEH-0088`). Never use row numbers. New IDs come from the `Counters` tab.
- **No row is ever deleted by the API.** Deleting sets `Is_Deleted = TRUE`.
- **Money** is stored as plain numbers (no ₹ symbol). **Timestamps** are IST, ISO-8601 (`2026-12-21T21:05:09+05:30`).
- **Business dates** written by the API are stored as text `YYYY-MM-DD` so they never change with the sheet's locale. Older rows in `21-Dec-2026`, `21/12/2026` or real date cells are still read correctly.
- **No passwords, PINs, CVVs or keys** in this workbook. Login data will live in a separate, locked spreadsheet (Phase 2).
- Text starting with `= + - @` is stored as plain text (formula-injection protection).

## System columns

Every master and transaction tab needs these six columns **appended at the right-hand end** of row 1 before the API can write to it. Reads work without them.

| Column | Meaning |
|---|---|
| `Created_At` | IST timestamp when the API created the row |
| `Created_By` | `User_ID` who created it |
| `Updated_At` | IST timestamp of the last change |
| `Updated_By` | `User_ID` of the last change |
| `Is_Deleted` | `TRUE` = soft-deleted (hidden by the API) |
| `Version` | Starts at 1, +1 on every change. Used to stop two people overwriting each other |

Rows that existed before V2 have these blank; the backfill (planned separately) will fill them.

## Tabs

| Tab | Kind | ID column | ID format |
|---|---|---|---|
| Vehicle_Master | master | Vehicle_ID | `VEH-0000` |
| Driver_Master | master | Driver_ID | `DRV-0000` |
| Route_Master | master | Route_ID | `RTE-0000` |
| Vendor_Master | master | Vendor_ID | `VEN-0000` |
| Fuel_Card_Master | master | Card_ID | `FCD-0000` |
| User_Master | master | User_ID | `USR-0000` |
| OT_Slab_Master | master | Slab_ID | `OT-000` |
| Trip_Transactions | transaction | Trip_ID | `TRP-000000` |
| Fuel_Transactions | transaction | Fuel_ID | `FUL-000000` |
| Maintenance_Transactions | transaction | Maintenance_ID | `MNT-000000` |
| FASTag_Transactions | transaction | FASTag_Transaction_ID | `FTG-000000` |
| Food_Allowance | transaction | Food_ID | `FOD-000000` |
| Cleaning_Transactions | transaction | Cleaning_ID | `CLN-000000` |
| OT_Transactions | transaction | OT_ID | `OTX-000000` |
| Cleaning_Monthly_Summary | report (read-only) | – | – |
| Counters | system (**new**) | Counter_Key | – |
| Audit_Log | system (**new**) | Audit_ID | UUID |
| Approvals | system (**new**) | Approval_ID | `APR-000000` |

Column lists for each existing tab are exactly the current row 1 of the live spreadsheet (verified 21 Dec 2026).

### New system tabs – row 1

| Tab | Row 1 (exact order) |
|---|---|
| Counters | `Counter_Key, Prefix, Next_Number, Pad_Length, Updated_At` |
| Audit_Log | `Audit_ID, Timestamp, User_ID, Action, Entity, Record_ID, Before_JSON, After_JSON, Request_ID` |
| Approvals | `Approval_ID, Entity, Record_ID, Requested_By, Requested_At, Status, Decided_By, Decided_At, Comment` |

`Counters` rows are created automatically. A missing counter starts after the highest existing ID in its tab.

### Separate "OTMS Auth" spreadsheet

Password hashes and sessions are **not** stored in this workbook. They live in a second spreadsheet shared only with the service account: tabs `Credentials` and `Sessions`. Exact headers and setup: [`auth-setup.md`](auth-setup.md).

## Known data issues (from the 21 Dec 2026 review, no data copied)

| Issue | Plan |
|---|---|
| 26,471 trips have no `Trip_ID` / `Vehicle_ID` / `Driver_ID` / `Route_ID` | One-off backfill script, test copy first, mapping sheet for unmatched names |
| Trip driver names: 291 distinct values don't match `Driver_Master` | Manual mapping by the transport team |
| Trip route names: 1,512 distinct values don't match `Route_Master` | Manual mapping / route clean-up |
| 3 trips with negative `Total_KM` | Review by the transport team |
| `Trip_Transactions` grid has ~280,000 empty rows (~7.8M of 10M cells used) | Delete empty rows below the data |
| `Cleaning_Transactions` / `Cleaning_Monthly_Summary` pre-filled formula rows | Backend calculates these; formula rows to be removed after approval |
| `OT_Slab_Master`: `To_Hours`, `Effective_To` empty | Review by the owner of OT rates before OT goes live |
| START_HERE mentions GitHub Pages | Hosting is now Render (static site + web service) |

## Trips (Phase 4)

`Trip_Transactions` holds one row per trip. Rules applied by the backend:

- **No duplicate trips.** A vehicle's odometer only moves forward, so a trip is refused when its
  Start KM → Closing KM overlaps another active trip of the same vehicle. Same date and same KM is
  reported as "already entered"; any other overlap as "KM overlap". Trips that follow on
  (morning closes at 1,250, evening starts at 1,250) are fine. The check runs inside the tab lock
  on freshly read rows, so two people cannot save the same trip at the same moment.
- Closing KM must be more than Start KM, and one trip may not exceed 3,000 KM.
- A trip whose date disagrees with the odometer order (lower KM on a later date, or higher KM on an
  earlier date) needs a confirmation before it is saved.
- Vehicle is picked from the vehicle master. Driver and route are picked from their masters, or typed
  when not there; names are copied into the trip so the sheet stays readable on its own.
- `Total_KM`, `Entered_By_User_ID` and `Entry_Timestamp` are filled by the server.

### Importing old trips

1. Copy the old trips into a tab named `IMPORT_Trip_Transactions` (same columns as the old sheet).
2. Make sure a tab named `Trip_Import_Review` exists (it can be empty).
3. In OTMS, Trips → **Import old trips** (Super Admin only) → **Preview**, then **Import**.

Exact duplicates are skipped. Rows with overlapping, missing or impossible KM are not imported;
they are listed in `Trip_Import_Review` with the trip they clash with. Correct them in the IMPORT
tab and run the import again – trips already in OTMS are never added twice. Earlier rows in the
IMPORT tab win over later ones, and Trip IDs are given in date order. One `IMPORT` entry is written
to the audit log per run.
