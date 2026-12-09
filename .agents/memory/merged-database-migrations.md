---
name: Merged database migrations
description: Diagnose schema mismatches after feature merges in the preview environment.
---
When merged features produce missing-column or missing-table errors, compare the database's Alembic revision with the migration head before changing application logic.

**Why:** Feature merges have repeatedly updated ORM models without applying their migrations to the preview database, breaking otherwise valid login and booking queries.

**How to apply:** Inspect pending migrations, apply the appropriate existing upgrades to the development database, and restart the API. Verify the failing database lookup directly without changing credentials or creating real bookings.
