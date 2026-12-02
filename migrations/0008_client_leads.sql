ALTER TABLE visitors ADD COLUMN client_name TEXT;
ALTER TABLE visitors ADD COLUMN client_phone TEXT;
ALTER TABLE visitors ADD COLUMN team_id TEXT;
ALTER TABLE visitors ADD COLUMN route_source TEXT;

ALTER TABLE deliveries ADD COLUMN client_name TEXT;
ALTER TABLE deliveries ADD COLUMN client_phone TEXT;
ALTER TABLE deliveries ADD COLUMN team_id TEXT;
ALTER TABLE deliveries ADD COLUMN route_source TEXT;

CREATE INDEX IF NOT EXISTS deliveries_created_agent ON deliveries(created_at DESC, agent_id);
