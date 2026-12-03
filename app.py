"""CareerTrack – Flask backend.

Structure of this file:
  1. Helpers   – validation, deadline logic, serialisation
  2. Pages     – the single HTML shell
  3. REST API  – CRUD, dashboard, deadlines, CSV import/export
  4. Errors    – JSON error responses for /api routes
"""
import csv
import io
import os
import secrets
from datetime import date, datetime, timedelta

from flask import Flask, Response, jsonify, render_template, request

import database as db
from config import (ACTIONABLE, DEFAULT_USER_ID, SOURCES, STATUSES, TYPES,
                    URGENT_DAYS)

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 1 * 1024 * 1024  # reject uploads > 1 MB
app.config["APP_ENV"] = os.environ.get("APP_ENV", "development")
app.config["APP_USERNAME"] = os.environ.get("APP_USERNAME", "")
app.config["APP_PASSWORD"] = os.environ.get("APP_PASSWORD", "")
if app.config["APP_ENV"] == "production":
    missing = [key for key, value in (
        ("APP_USERNAME", app.config["APP_USERNAME"]),
        ("APP_PASSWORD", app.config["APP_PASSWORD"]),
        ("DATABASE_URL", os.environ.get("DATABASE_URL")),
    ) if not value]
    if missing:
        raise RuntimeError("Required production environment variables are missing: "
                           + ", ".join(missing))
app.teardown_appcontext(db.close_db)
db.init_db()

FIELDS = ["company", "role", "link", "app_type", "source", "location",
          "applied_date", "deadline", "package", "status", "interview_date",
          "notes", "interview_notes"]
SORTABLE = {"applied_date", "deadline", "company", "created_at"}


@app.before_request
def require_basic_auth():
    username, password = app.config["APP_USERNAME"], app.config["APP_PASSWORD"]
    if request.endpoint == "healthz" or not username:
        return None
    auth = request.authorization
    if (auth and secrets.compare_digest(auth.username or "", username)
            and secrets.compare_digest(auth.password or "", password)):
        return None
    return Response(
        "Authentication required.", 401,
        {"WWW-Authenticate": 'Basic realm="CareerTrack", charset="UTF-8"'})


# ───────────────────────────── 1. Helpers ─────────────────────────────

def parse_date(value):
    """Return a date or None if the string is not a valid YYYY-MM-DD."""
    try:
        return datetime.strptime(value, "%Y-%m-%d").date()
    except (TypeError, ValueError):
        return None


def clean(data, partial=False):
    """Validate and normalise incoming data.

    partial=True is used for PATCH (only the supplied fields are checked).
    Returns (clean_dict, errors_dict).
    """
    out, errors = {}, {}
    for f in FIELDS:
        if f in data:
            v = data[f]
            v = v.strip() if isinstance(v, str) else v
            out[f] = v if v not in ("", None) else None

    for f in ("company", "role", "app_type", "source"):
        if (not partial or f in out) and not out.get(f):
            errors[f] = "This field is required."

    if not partial and not out.get("status"):
        out["status"] = "Not Applied"
    if partial and "status" in out and not out["status"]:
        errors["status"] = "This field is required."

    for f, allowed in (("app_type", TYPES), ("source", SOURCES), ("status", STATUSES)):
        if out.get(f) and out[f] not in allowed:
            errors[f] = "Must be one of: " + ", ".join(allowed)

    for f, limit in (("company", 120), ("role", 120), ("notes", 5000),
                     ("interview_notes", 5000), ("location", 120), ("package", 80)):
        if out.get(f) and len(out[f]) > limit:
            errors[f] = f"Keep this under {limit} characters."

    for f in ("applied_date", "deadline", "interview_date"):
        if out.get(f) and not parse_date(out[f]):
            errors[f] = "Use a valid date (YYYY-MM-DD)."

    if out.get("link"):
        if not out["link"].lower().startswith(("http://", "https://")):
            out["link"] = "https://" + out["link"]
        if "." not in out["link"]:
            errors["link"] = "Enter a valid URL, e.g. https://company.com/careers"
    return out, errors


def check_dates(merged):
    """Cross-field rule: deadline cannot be earlier than the application date."""
    a, d = parse_date(merged.get("applied_date")), parse_date(merged.get("deadline"))
    if a and d and d < a:
        return {"deadline": "Deadline cannot be earlier than the application date."}
    return {}


def enrich(row):
    """Convert a DB row to a dict and add computed deadline info.

    urgency: 'overdue' | 'urgent' (<= 3 days) | 'ok' | None
    Only applications you still need to act on (Not Applied / On Hold) get one.
    """
    item = dict(row)
    for field in ("created_at", "updated_at"):
        if isinstance(item.get(field), datetime):
            item[field] = item[field].isoformat(sep=" ")
    item["days_left"], item["urgency"] = None, None
    if item["deadline"] and item["status"] in ACTIONABLE:
        left = (date.fromisoformat(item["deadline"]) - date.today()).days
        item["days_left"] = left
        item["urgency"] = "overdue" if left < 0 else "urgent" if left <= URGENT_DAYS else "ok"
    return item


def get_owned(app_id):
    row = db.get_db().execute(
        "SELECT * FROM applications WHERE id = ? AND user_id = ?",
        (app_id, DEFAULT_USER_ID)).fetchone()
    return row


def insert_application(conn, out):
    values = {f: out.get(f) for f in FIELDS}
    cols = ", ".join(values)                     # column names come from our whitelist
    marks = ", ".join("?" * len(values))
    returning = " RETURNING id" if db.IS_POSTGRES else ""
    cur = conn.execute(
        f"INSERT INTO applications (user_id, {cols}) VALUES (?, {marks}){returning}",
        [DEFAULT_USER_ID, *values.values()])      # values are always parameterised
    return cur.fetchone()["id"] if db.IS_POSTGRES else cur.lastrowid


# ───────────────────────────── 2. Pages ─────────────────────────────

@app.route("/")
def index():
    return render_template("index.html", statuses=STATUSES, types=TYPES, sources=SOURCES)


@app.get("/healthz")
def healthz():
    db.get_db().execute("SELECT 1")
    return jsonify(status="ok")


# ───────────────────────────── 3. REST API ─────────────────────────────

@app.get("/api/applications")
def list_applications():
    """Search / filter / sort. Example:
    /api/applications?q=google&status=Applied&type=Internship&source=On-campus&sort=deadline&order=asc"""
    sql, params = "SELECT * FROM applications WHERE user_id = ?", [DEFAULT_USER_ID]
    q = request.args.get("q", "").strip()
    if q:
        sql += " AND (LOWER(company) LIKE LOWER(?) OR LOWER(role) LIKE LOWER(?))"
        params += [f"%{q}%", f"%{q}%"]
    for arg, col in (("status", "status"), ("type", "app_type"), ("source", "source")):
        if request.args.get(arg):
            sql += f" AND {col} = ?"
            params.append(request.args[arg])

    sort = request.args.get("sort", "created_at")
    sort = sort if sort in SORTABLE else "created_at"
    order = "ASC" if request.args.get("order") == "asc" else "DESC"
    # "IS NULL" first pushes empty dates to the bottom regardless of direction
    sql += f" ORDER BY {sort} IS NULL, {sort} {order}, id DESC"

    rows = db.get_db().execute(sql, params).fetchall()
    return jsonify([enrich(r) for r in rows])


@app.post("/api/applications")
def create_application():
    data = request.get_json(silent=True) or {}
    out, errors = clean(data)
    errors.update(check_dates(out) if "deadline" not in errors and "applied_date" not in errors else {})
    if errors:
        return jsonify(error="Please fix the highlighted fields.", fields=errors), 400
    conn = db.get_db()
    new_id = insert_application(conn, out)
    conn.commit()
    return jsonify(enrich(get_owned(new_id))), 201


@app.get("/api/applications/<int:app_id>")
def get_application(app_id):
    row = get_owned(app_id)
    if not row:
        return jsonify(error="Application not found."), 404
    return jsonify(enrich(row))


@app.route("/api/applications/<int:app_id>", methods=["PUT", "PATCH"])
def update_application(app_id):
    """PUT = edit form (full), PATCH = quick updates such as a Kanban drag."""
    existing = get_owned(app_id)
    if not existing:
        return jsonify(error="Application not found."), 404
    data = request.get_json(silent=True) or {}
    out, errors = clean(data, partial=True)
    if not errors:
        errors = check_dates({**dict(existing), **out})
    if errors:
        return jsonify(error="Please fix the highlighted fields.", fields=errors), 400
    if out:
        sets = ", ".join(f"{k} = ?" for k in out)  # keys are whitelisted in clean()
        conn = db.get_db()
        conn.execute(
            f"UPDATE applications SET {sets}, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ?",
            [*out.values(), app_id, DEFAULT_USER_ID])
        conn.commit()
    return jsonify(enrich(get_owned(app_id)))


@app.delete("/api/applications/<int:app_id>")
def delete_application(app_id):
    if not get_owned(app_id):
        return jsonify(error="Application not found."), 404
    conn = db.get_db()
    conn.execute("DELETE FROM applications WHERE id = ? AND user_id = ?", (app_id, DEFAULT_USER_ID))
    conn.commit()
    return jsonify(ok=True)


@app.get("/api/dashboard")
def dashboard():
    """All numbers are computed from the DB on every request – nothing hard-coded."""
    conn = db.get_db()
    uid = DEFAULT_USER_ID

    by_status = {s: 0 for s in STATUSES}
    for r in conn.execute("SELECT status, COUNT(*) c FROM applications WHERE user_id=? GROUP BY status", (uid,)):
        by_status[r["status"]] = r["c"]

    by_source = {s: 0 for s in SOURCES}
    for r in conn.execute("SELECT source, COUNT(*) c FROM applications WHERE user_id=? GROUP BY source", (uid,)):
        by_source[r["source"]] = r["c"]

    # Monthly activity for the last 6 months (zero-filled so the chart has no gaps)
    counts = {r["m"]: r["c"] for r in conn.execute(
        """SELECT substr(applied_date, 1, 7) m, COUNT(*) c FROM applications
           WHERE user_id=? AND applied_date IS NOT NULL GROUP BY m""", (uid,))}
    y, m, months = date.today().year, date.today().month, []
    for _ in range(6):
        months.append((y, m))
        y, m = (y, m - 1) if m > 1 else (y - 1, 12)
    months.reverse()
    monthly = [{"label": date(y, m, 1).strftime("%b %Y"), "count": counts.get(f"{y}-{m:02d}", 0)}
               for y, m in months]

    deadlines = _deadline_items(conn)
    return jsonify(
        total=sum(by_status.values()),
        by_status=by_status,
        by_source=by_source,
        monthly=monthly,
        upcoming_deadlines=sum(1 for d in deadlines if d["urgency"] != "overdue"),
        overdue=sum(1 for d in deadlines if d["urgency"] == "overdue"),
        deadlines=deadlines[:6],
    )


def _deadline_items(conn, horizon=7):
    """Actionable applications that are overdue or due within `horizon` days."""
    marks = ", ".join("?" * len(ACTIONABLE))
    rows = conn.execute(
        f"""SELECT * FROM applications WHERE user_id=? AND deadline IS NOT NULL
            AND status IN ({marks}) ORDER BY deadline ASC""",
        [DEFAULT_USER_ID, *ACTIONABLE]).fetchall()
    items = [enrich(r) for r in rows]
    return [i for i in items if i["days_left"] <= horizon]


@app.get("/api/deadlines")
def deadlines():
    return jsonify(_deadline_items(db.get_db()))


@app.get("/api/export")
def export_csv():
    rows = db.get_db().execute(
        f"SELECT {', '.join(FIELDS)} FROM applications WHERE user_id=? ORDER BY id", (DEFAULT_USER_ID,)).fetchall()
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(FIELDS)
    for r in rows:
        writer.writerow([r[f] if r[f] is not None else "" for f in FIELDS])
    return Response(
        buf.getvalue(), mimetype="text/csv",
        headers={"Content-Disposition": f"attachment; filename=careertrack_{date.today()}.csv"})


@app.post("/api/import")
def import_csv():
    """Accepts a CSV with the same headers the export produces.
    Valid rows are saved; invalid rows are skipped and reported back."""
    file = request.files.get("file")
    if not file or not file.filename.lower().endswith(".csv"):
        return jsonify(error="Please choose a .csv file."), 400
    try:
        text = file.read().decode("utf-8-sig")       # utf-8-sig strips Excel's BOM
    except UnicodeDecodeError:
        return jsonify(error="The file must be UTF-8 encoded."), 400

    reader = csv.DictReader(io.StringIO(text))
    if not reader.fieldnames:
        return jsonify(error="The CSV file is empty."), 400
    headers = {h.strip().lower().replace(" ", "_") for h in reader.fieldnames if h}
    missing = {"company", "role", "app_type", "source"} - headers
    if missing:
        return jsonify(error="Missing required column(s): " + ", ".join(sorted(missing))), 400

    imported, problems = 0, []
    conn = db.get_db()
    for line_no, raw in enumerate(reader, start=2):   # line 1 is the header
        row = {(k or "").strip().lower().replace(" ", "_"): v for k, v in raw.items()}
        out, errors = clean(row)
        if not errors:
            errors = check_dates(out)
        if errors:
            problems.append({"row": line_no, "errors": errors})
            continue
        insert_application(conn, out)
        imported += 1
    conn.commit()
    return jsonify(imported=imported, skipped=len(problems), problems=problems[:20])


# ───────────────────────────── 4. Errors ─────────────────────────────

@app.errorhandler(404)
def not_found(_e):
    if request.path.startswith("/api/"):
        return jsonify(error="Not found."), 404
    return render_template("index.html", statuses=STATUSES, types=TYPES, sources=SOURCES), 404


@app.errorhandler(413)
def too_large(_e):
    return jsonify(error="File is too large (max 1 MB)."), 413


@app.errorhandler(500)
def server_error(_e):
    return jsonify(error="Something went wrong on the server."), 500


if __name__ == "__main__":
    app.run(debug=True)
