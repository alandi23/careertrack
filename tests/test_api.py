"""Run with:  python tests/test_api.py
Uses a temporary database, so your real careertrack.db is never touched."""
import io, sys
import os; sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import tempfile, config
config.DB_PATH = os.path.join(tempfile.mkdtemp(), 'test.db')   # must happen before importing app
from app import app
c = app.test_client()
ok = lambda cond, msg: print(("PASS " if cond else "FAIL ") + msg)

r = c.get("/api/applications"); apps = r.get_json()
ok(r.status_code == 200 and len(apps) == 15, f"seed rows = {len(apps)}")
d = c.get("/api/dashboard").get_json()
ok(d["total"] == 15 and sum(d["by_status"].values()) == 15, f"dashboard total {d['total']} {d['by_status']}")
ok(len(d["monthly"]) == 6, f"monthly {d['monthly']}")
ok(d["overdue"] >= 1 and d["upcoming_deadlines"] >= 1, f"overdue={d['overdue']} upcoming={d['upcoming_deadlines']}")
ok(sum(d["by_source"].values()) == 15, f"sources {d['by_source']}")

ok(len(c.get("/api/applications?q=amazon").get_json()) == 1, "search company")
ok(all(a["status"]=="Applied" for a in c.get("/api/applications?status=Applied").get_json()), "filter status")
ok(all(a["app_type"]=="Internship" for a in c.get("/api/applications?type=Internship").get_json()), "filter type")
ok(all(a["source"]=="On-campus" for a in c.get("/api/applications?source=On-campus").get_json()), "filter source")
s = c.get("/api/applications?sort=deadline&order=asc").get_json()
dl = [a["deadline"] for a in s if a["deadline"]]; ok(dl == sorted(dl), "sort deadline asc")
ok(c.get("/api/applications?sort=evil;DROP&order=x").status_code == 200, "sort injection ignored")

r = c.post("/api/applications", json={"company": "", "role": "x", "app_type": "Bad", "source": "On-campus", "deadline": "2026-13-45"})
ok(r.status_code == 400 and {"company","app_type","deadline"} <= set(r.get_json()["fields"]), f"validation {r.get_json()['fields']}")
r = c.post("/api/applications", json={"company": "Acme", "role": "Dev", "app_type": "Internship", "source": "Off-campus", "applied_date": "2026-05-10", "deadline": "2026-05-01"})
ok(r.status_code == 400 and "deadline" in r.get_json()["fields"], "deadline before applied rejected")
r = c.post("/api/applications", json={"company": "Acme", "role": "Dev", "app_type": "Internship", "source": "Off-campus", "link": "acme.com/jobs"})
new = r.get_json(); ok(r.status_code == 201 and new["status"] == "Not Applied" and new["link"].startswith("https://"), "create + defaults + link fix")
r = c.patch(f"/api/applications/{new['id']}", json={"status": "Shortlisted", "interview_notes": "Went well"})
ok(r.get_json()["status"] == "Shortlisted" and r.get_json()["interview_notes"] == "Went well", "patch status+notes")
ok(c.patch(f"/api/applications/{new['id']}", json={"status": "Nope"}).status_code == 400, "patch bad status")
ok(c.put(f"/api/applications/{new['id']}", json={"company": "Acme2", "role": "Dev", "app_type": "Internship", "source": "On-campus"}).get_json()["company"] == "Acme2", "put edit")
ok(c.get("/api/applications/9999").status_code == 404, "get 404")
ok(c.delete(f"/api/applications/{new['id']}").status_code == 200 and c.get(f"/api/applications/{new['id']}").status_code == 404, "delete")
ok(c.delete("/api/applications/9999").status_code == 404, "delete 404")

exp = c.get("/api/export"); ok(exp.mimetype == "text/csv" and exp.data.count(b"\n") == 16, "export csv rows")
csvtxt = "company,role,app_type,source,deadline\nNewCo,Intern,Internship,On-campus,2030-01-01\n,NoCompany,Internship,On-campus,\nBadCo,Dev,Weird,On-campus,\n"
r = c.post("/api/import", data={"file": (io.BytesIO(csvtxt.encode()), "t.csv")}, content_type="multipart/form-data").get_json()
ok(r["imported"] == 1 and r["skipped"] == 2, f"import {r}")
r = c.post("/api/import", data={"file": (io.BytesIO(b"a,b\n1,2"), "t.csv")}, content_type="multipart/form-data")
ok(r.status_code == 400, "import missing columns")
# round trip: export then import
r = c.post("/api/import", data={"file": (io.BytesIO(exp.data), "t.csv")}, content_type="multipart/form-data").get_json()
ok(r["imported"] == 15 and r["skipped"] == 0, f"export->import roundtrip {r}")
ok(c.get("/").status_code == 200, "index page")
ok(c.get("/healthz").get_json() == {"status": "ok"}, "health check")
app.config["APP_USERNAME"], app.config["APP_PASSWORD"] = "student", "test-password"
ok(c.get("/").status_code == 401, "HTTP Basic auth required")
ok(c.get("/api/applications").status_code == 401, "HTTP Basic auth protects API")
ok(c.get("/", auth=("student", "test-password")).status_code == 200, "HTTP Basic auth accepted")
ok(c.get("/", auth=("student", "wrong-password")).status_code == 401, "HTTP Basic auth rejects wrong password")
ok(c.get("/healthz").status_code == 200, "health check stays public")
app.config["APP_USERNAME"], app.config["APP_PASSWORD"] = "", ""
ok(c.get("/api/nope").get_json()["error"] == "Not found.", "json 404")
