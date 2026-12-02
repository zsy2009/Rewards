IF OBJECT_ID(N'dbo.reading_books', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.reading_books (
        id varchar(36) NOT NULL PRIMARY KEY,
        child_id varchar(36) NOT NULL REFERENCES dbo.users(id),
        title nvarchar(160) NOT NULL,
        author nvarchar(120) NOT NULL,
        format varchar(8) NOT NULL,
        origin varchar(16) NOT NULL,
        source_url nvarchar(512) NULL,
        content_key char(64) NULL,
        total_pages int NOT NULL CHECK (total_pages BETWEEN 1 AND 25000),
        words_per_page int NULL CHECK (words_per_page BETWEEN 1 AND 3000),
        last_page int NOT NULL,
        chapter_source varchar(6) NOT NULL CHECK (chapter_source IN ('none', 'import', 'ai', 'manual')),
        created_at varchar(24) NOT NULL,
        opened_at varchar(24) NULL,
        deleted_at varchar(24) NULL,
        CHECK (last_page BETWEEN 1 AND total_pages),
        CHECK ((format = 'paper' AND words_per_page IS NOT NULL AND content_key IS NULL)
            OR (format <> 'paper' AND words_per_page IS NULL AND content_key IS NOT NULL))
    );
    CREATE INDEX reading_books_by_child ON dbo.reading_books(child_id, opened_at DESC, created_at DESC);
    CREATE UNIQUE INDEX reading_book_content ON dbo.reading_books(child_id, content_key) WHERE content_key IS NOT NULL;

    CREATE TABLE dbo.reading_pages (
        book_id varchar(36) NOT NULL REFERENCES dbo.reading_books(id),
        page_number int NOT NULL CHECK (page_number > 0),
        content nvarchar(max) NOT NULL,
        word_count int NOT NULL CHECK (word_count > 0),
        source_page int NULL,
        PRIMARY KEY (book_id, page_number)
    );

    CREATE TABLE dbo.reading_chapters (
        book_id varchar(36) NOT NULL REFERENCES dbo.reading_books(id),
        first_page int NOT NULL CHECK (first_page > 0),
        last_page int NOT NULL,
        title nvarchar(160) NOT NULL,
        PRIMARY KEY (book_id, first_page),
        CHECK (last_page >= first_page)
    );

    CREATE TABLE dbo.reading_page_reads (
        book_id varchar(36) NOT NULL REFERENCES dbo.reading_books(id),
        page_number int NOT NULL CHECK (page_number > 0),
        PRIMARY KEY (book_id, page_number)
    );

    CREATE TABLE dbo.reading_chapter_reads (
        book_id varchar(36) NOT NULL,
        first_page int NOT NULL,
        PRIMARY KEY (book_id, first_page),
        FOREIGN KEY (book_id, first_page) REFERENCES dbo.reading_chapters(book_id, first_page)
    );

    CREATE TABLE dbo.reading_totals (
        child_id varchar(36) NOT NULL PRIMARY KEY REFERENCES dbo.users(id),
        remainder int NOT NULL CHECK (remainder BETWEEN 0 AND 599),
        last_day char(10) NULL,
        streak int NOT NULL CHECK (streak >= 0)
    );

    CREATE TABLE dbo.reading_events (
        id varchar(36) NOT NULL PRIMARY KEY,
        child_id varchar(36) NOT NULL REFERENCES dbo.users(id),
        book_id varchar(36) NOT NULL REFERENCES dbo.reading_books(id),
        visit_id varchar(36) NOT NULL,
        kind varchar(8) NOT NULL CHECK (kind IN ('ebook', 'paper', 'chapters')),
        first_page int NOT NULL,
        last_page int NOT NULL,
        seconds int NOT NULL CHECK (seconds >= 0),
        words int NOT NULL CHECK (words >= 0),
        new_words int NOT NULL,
        chapters int NOT NULL CHECK (chapters >= 0),
        points int NOT NULL CHECK (points >= 0),
        day char(10) NOT NULL,
        created_at varchar(24) NOT NULL,
        CHECK (new_words BETWEEN 0 AND words),
        CHECK ((kind = 'chapters' AND first_page = 0 AND last_page = 0 AND seconds = 0 AND words = 0)
            OR (kind <> 'chapters' AND first_page > 0 AND last_page >= first_page AND seconds >= 30 AND words > 0))
    );
    CREATE INDEX reading_events_by_child ON dbo.reading_events(child_id, day DESC, created_at DESC, id DESC);
    CREATE UNIQUE INDEX reading_one_event_per_visit_page
        ON dbo.reading_events(child_id, visit_id, book_id, first_page) WHERE kind = 'ebook';

    CREATE TABLE dbo.reading_timers (
        child_id varchar(36) NOT NULL PRIMARY KEY REFERENCES dbo.users(id),
        id varchar(36) NOT NULL UNIQUE,
        book_id varchar(36) NOT NULL,
        page_number int NOT NULL,
        visit_id varchar(36) NOT NULL,
        started_at bigint NOT NULL,
        last_seen bigint NOT NULL,
        FOREIGN KEY (book_id, page_number) REFERENCES dbo.reading_pages(book_id, page_number)
    );
END;

IF COL_LENGTH(N'dbo.reading_books', N'deleted_at') IS NULL
    ALTER TABLE dbo.reading_books ADD deleted_at varchar(24) NULL;

IF NOT EXISTS (SELECT 1 FROM dbo.rewards_schema WHERE version = 4)
BEGIN
    DECLARE @activity_points_check sysname = (
        SELECT name FROM sys.check_constraints WHERE parent_object_id = OBJECT_ID(N'dbo.activities')
            AND parent_column_id = COLUMNPROPERTY(OBJECT_ID(N'dbo.activities'), N'points', 'ColumnId')
    );
    IF @activity_points_check IS NOT NULL
    BEGIN
        DECLARE @drop_points_check nvarchar(max) = N'ALTER TABLE dbo.activities DROP CONSTRAINT ' + QUOTENAME(@activity_points_check);
        EXEC sys.sp_executesql @drop_points_check;
    END;
    ALTER TABLE dbo.activities ADD CONSTRAINT ck_activities_positive_points CHECK (points >= 1);

    ALTER TABLE dbo.reading_events ADD chapter_starts nvarchar(max) NULL,
        activity_id varchar(36) NULL REFERENCES dbo.activities(id);
    CREATE INDEX reading_events_by_visit ON dbo.reading_events(child_id, book_id, visit_id, first_page);

    INSERT INTO dbo.rewards_schema VALUES (4);
END;
