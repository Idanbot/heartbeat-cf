-- Existing devices have no reliable historical coverage before this migration.
ALTER TABLE devices ADD COLUMN monitored_since TEXT;
UPDATE devices SET monitored_since = strftime('%Y-%m-%dT%H:%M:%fZ', 'now');

CREATE TABLE outages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id TEXT NOT NULL REFERENCES devices(id),
  started_at TEXT NOT NULL,
  recovered_at TEXT,
  down_alert_sent_at TEXT,
  recovery_sent_at TEXT,
  claim_token TEXT,
  claim_until TEXT,
  retry_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX idx_open_outage ON outages(device_id) WHERE recovered_at IS NULL;
CREATE INDEX idx_outage_history ON outages(device_id, id DESC);
CREATE INDEX idx_pending_recoveries ON outages(recovered_at, id)
  WHERE recovered_at IS NOT NULL AND down_alert_sent_at IS NOT NULL AND recovery_sent_at IS NULL;

-- Keep active incidents, including devices that went silent while reporting healthy.
INSERT INTO outages(device_id, started_at, down_alert_sent_at)
SELECT id, COALESCE(unavailable_since_timestamp, alert_sent_at), alert_sent_at
FROM devices WHERE unavailable_since_timestamp IS NOT NULL OR alert_sent_at IS NOT NULL;

CREATE TRIGGER outage_on_registration AFTER INSERT ON devices
WHEN NEW.unavailable_since_timestamp IS NOT NULL
BEGIN
  INSERT INTO outages(device_id, started_at) VALUES (NEW.id, NEW.unavailable_since_timestamp);
END;

CREATE TRIGGER outage_on_failure AFTER UPDATE OF unavailable_since_timestamp ON devices
WHEN OLD.unavailable_since_timestamp IS NULL AND NEW.unavailable_since_timestamp IS NOT NULL
BEGIN
  INSERT INTO outages(device_id, started_at) VALUES (NEW.id, NEW.unavailable_since_timestamp)
    ON CONFLICT(device_id) WHERE recovered_at IS NULL DO NOTHING;
END;

CREATE TRIGGER outage_on_alert AFTER UPDATE OF alert_sent_at ON devices
WHEN OLD.alert_sent_at IS NULL AND NEW.alert_sent_at IS NOT NULL
BEGIN
  UPDATE outages SET down_alert_sent_at = NEW.alert_sent_at
    WHERE device_id = NEW.id AND recovered_at IS NULL;
END;

CREATE TRIGGER outage_on_recovery AFTER UPDATE OF last_timestamp ON devices
WHEN NEW.heartbeat = 1 AND (OLD.unavailable_since_timestamp IS NOT NULL OR OLD.alert_sent_at IS NOT NULL)
BEGIN
  UPDATE outages SET recovered_at = NEW.last_timestamp
    WHERE device_id = NEW.id AND recovered_at IS NULL;
END;
