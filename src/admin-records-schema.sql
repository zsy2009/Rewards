IF NOT EXISTS (SELECT 1 FROM dbo.rewards_schema WHERE version = 3)
BEGIN
    CREATE TABLE dbo.admin_record_changes (
        id varchar(36) NOT NULL PRIMARY KEY,
        child_id varchar(36) NOT NULL REFERENCES dbo.users(id),
        actor_id varchar(36) NOT NULL REFERENCES dbo.users(id),
        kind varchar(10) NOT NULL CHECK (kind IN ('points', 'task', 'vocabulary', 'redemption')),
        target_id varchar(36) NOT NULL,
        before_data nvarchar(max) NOT NULL CHECK (ISJSON(before_data) = 1),
        after_data nvarchar(max) NOT NULL CHECK (ISJSON(after_data) = 1),
        points_delta int NOT NULL,
        reason nvarchar(300) NOT NULL,
        created_at varchar(24) NOT NULL,
        CHECK (kind IN ('points', 'task') OR points_delta = 0)
    );
    CREATE INDEX admin_changes_by_child ON dbo.admin_record_changes(child_id, created_at DESC, id);
    CREATE INDEX admin_task_deltas ON dbo.admin_record_changes(target_id) INCLUDE (points_delta) WHERE kind = 'task';

    ALTER TABLE dbo.redemptions ADD revision int NOT NULL CONSTRAINT df_redemptions_revision DEFAULT (1);
    ALTER TABLE dbo.redemption_events ADD revision int NOT NULL CONSTRAINT df_redemption_events_revision DEFAULT (1);

    DECLARE @previous_key sysname = (
        SELECT name FROM sys.key_constraints WHERE parent_object_id = OBJECT_ID(N'dbo.redemption_events') AND type = 'PK'
    );
    DECLARE @drop_previous_key nvarchar(max) = N'ALTER TABLE dbo.redemption_events DROP CONSTRAINT ' + QUOTENAME(@previous_key);
    EXEC sys.sp_executesql @drop_previous_key;
    EXEC (N'ALTER TABLE dbo.redemption_events ADD CONSTRAINT pk_redemption_events_revision PRIMARY KEY (redemption_id, revision, status)');

    INSERT INTO dbo.rewards_schema VALUES (3);
END;
