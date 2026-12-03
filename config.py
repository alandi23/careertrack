"""Central place for constants so backend validation, DB constraints and
the frontend dropdowns all agree on the same allowed values."""
import os

BASE_DIR = os.path.abspath(os.path.dirname(__file__))
DB_PATH = os.path.join(BASE_DIR, "careertrack.db")

STATUSES = ["Not Applied", "Applied", "Shortlisted", "Interview Scheduled",
            "Selected", "Rejected", "On Hold"]
TYPES = ["Internship", "Full-time", "Part-time"]
SOURCES = ["On-campus", "Off-campus"]

# Deadline rules
URGENT_DAYS = 3                        # "approaching" = within 3 days
ACTIONABLE = ("Not Applied", "On Hold")  # a deadline only matters if you haven't applied yet
DEFAULT_USER_ID = 1                    # single demo user (see README for adding login)
