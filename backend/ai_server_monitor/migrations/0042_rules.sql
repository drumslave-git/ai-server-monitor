-- 0.22.0: rules, "if this, then that" on a check's runs (rules/). After every stored run of a
-- check, each enabled rule of that check tests its conditions (all must hold) on the run and,
-- when they hold, runs its actions at once, one after another. `conditions` and `actions` are
-- JSON lists (rules/schemas.py). Renaming a check moves its rules; deleting it deletes them.
CREATE TABLE rules (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT    NOT NULL UNIQUE,
    enabled    INTEGER NOT NULL DEFAULT 1,
    check_slug TEXT    NOT NULL,
    conditions TEXT    NOT NULL,
    actions    TEXT    NOT NULL,
    created    REAL    NOT NULL,
    updated    REAL    NOT NULL
);
CREATE INDEX idx_rules_check ON rules (check_slug);

-- One row each time a rule fired: the run it fired on and each action's outcome so far (JSON
-- list of {kind, status, detail, action_id}); `finished` is NULL while its actions run.
-- Pruned with the check runs (Settings → Scripts → run retention); deleted with its rule.
CREATE TABLE rule_firings (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    rule_id    INTEGER NOT NULL REFERENCES rules (id) ON DELETE CASCADE,
    run_id     INTEGER NOT NULL,
    check_slug TEXT    NOT NULL,
    ts         REAL    NOT NULL,
    finished   REAL,
    results    TEXT    NOT NULL DEFAULT '[]'
);
CREATE INDEX idx_rule_firings_rule ON rule_firings (rule_id, ts);
CREATE INDEX idx_rule_firings_ts ON rule_firings (ts);
