-- Recovery provider: an agent's recovery workflow (read-only integration). Optional; used by the schema 1.2
-- recovery_provider rule and the console's recovery status. The workflow is read from the recovery provider's public contract.
ALTER TABLE agents ADD COLUMN recovery_workflow_id text CHECK (recovery_workflow_id ~ '^[1-9][0-9]{0,18}$');
