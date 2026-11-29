IF OBJECT_ID(N'dbo.rewards_schema', N'U') IS NULL
BEGIN
    IF EXISTS (SELECT 1 FROM sys.tables WHERE is_ms_shipped = 0)
        THROW 50002, 'Select an empty database for FamilyRewards.', 1;
    CREATE TABLE dbo.rewards_schema (version int NOT NULL PRIMARY KEY);
    INSERT INTO dbo.rewards_schema VALUES (1);

    CREATE TABLE dbo.users (
        id varchar(36) NOT NULL PRIMARY KEY,
        username varchar(32) NOT NULL,
        name nvarchar(24) NOT NULL,
        role varchar(6) NOT NULL CHECK (role IN ('child', 'parent', 'admin')),
        legacy_admin bit NOT NULL DEFAULT 0,
        password_hash varchar(161) NOT NULL,
        deleted_at varchar(24) NULL,
        CHECK (legacy_admin = 0 OR role = 'child')
    );
    CREATE UNIQUE INDEX active_login_name ON dbo.users(username) WHERE deleted_at IS NULL;
    CREATE UNIQUE INDEX single_admin ON dbo.users(role) WHERE role = 'admin' AND deleted_at IS NULL;

    CREATE TABLE dbo.settings (
        id int NOT NULL PRIMARY KEY CHECK (id = 1),
        rate_cents int NOT NULL CHECK (rate_cents BETWEEN 1 AND 10000)
    );
    INSERT INTO dbo.settings (id, rate_cents) VALUES (1, 10);

    CREATE TABLE dbo.sessions (
        token_hash char(64) NOT NULL PRIMARY KEY,
        user_id varchar(36) NOT NULL REFERENCES dbo.users(id),
        expires_at bigint NOT NULL
    );
    CREATE INDEX sessions_by_user ON dbo.sessions(user_id);

    CREATE TABLE dbo.invitations (
        id varchar(36) NOT NULL PRIMARY KEY,
        token_hash char(64) NOT NULL UNIQUE,
        expires_at bigint NOT NULL,
        closed bit NOT NULL DEFAULT 0,
        role varchar(6) NOT NULL CHECK (role IN ('child', 'parent'))
    );

    CREATE TABLE dbo.activities (
        id varchar(36) NOT NULL PRIMARY KEY,
        child_id varchar(36) NOT NULL REFERENCES dbo.users(id),
        category varchar(8) NOT NULL CHECK (category IN ('study', 'exercise', 'practice', 'other')),
        other_label nvarchar(40) NOT NULL DEFAULT N'',
        title nvarchar(80) NOT NULL,
        points int NOT NULL CHECK (points BETWEEN 1 AND 10000),
        day char(10) NOT NULL,
        completion_time char(5) NULL,
        note nvarchar(300) NOT NULL,
        created_at varchar(24) NOT NULL,
        CHECK (category = 'other' OR other_label = N'')
    );
    CREATE INDEX activities_by_child ON dbo.activities(child_id, day DESC, completion_time DESC, created_at DESC);

    CREATE TABLE dbo.activity_files (
        activity_id varchar(36) NOT NULL PRIMARY KEY REFERENCES dbo.activities(id),
        filename nvarchar(255) NOT NULL,
        content varbinary(max) NOT NULL CHECK (DATALENGTH(content) <= 10485760)
    );

    CREATE TABLE dbo.redemptions (
        id varchar(36) NOT NULL PRIMARY KEY,
        child_id varchar(36) NOT NULL REFERENCES dbo.users(id),
        points int NOT NULL CHECK (points BETWEEN 1 AND 100000000),
        rate_cents int NOT NULL CHECK (rate_cents BETWEEN 1 AND 10000),
        amount_cents bigint NOT NULL,
        status varchar(11) NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'transferred', 'received')),
        created_at varchar(24) NOT NULL,
        CHECK (amount_cents = CONVERT(bigint, points) * rate_cents)
    );
    CREATE INDEX redemptions_by_child ON dbo.redemptions(child_id, created_at DESC);

    CREATE TABLE dbo.evidence (
        id varchar(36) NOT NULL PRIMARY KEY,
        mime_type varchar(10) NOT NULL CHECK (mime_type IN ('image/png', 'image/jpeg', 'image/webp')),
        content varbinary(max) NOT NULL CHECK (DATALENGTH(content) BETWEEN 1 AND 5242880)
    );

    CREATE TABLE dbo.redemption_events (
        redemption_id varchar(36) NOT NULL REFERENCES dbo.redemptions(id),
        status varchar(11) NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'transferred', 'received')),
        actor_id varchar(36) NOT NULL REFERENCES dbo.users(id),
        note nvarchar(300) NOT NULL,
        evidence_id varchar(36) NULL REFERENCES dbo.evidence(id),
        created_at varchar(24) NOT NULL,
        PRIMARY KEY (redemption_id, status),
        CHECK ((status IN ('pending', 'transferred', 'received') AND evidence_id IS NOT NULL)
            OR (status IN ('approved', 'rejected') AND evidence_id IS NULL))
    );
    CREATE UNIQUE INDEX evidence_per_event ON dbo.redemption_events(evidence_id) WHERE evidence_id IS NOT NULL;
END;
