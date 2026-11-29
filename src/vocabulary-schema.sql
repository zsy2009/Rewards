IF NOT EXISTS (SELECT 1 FROM dbo.rewards_schema WHERE version = 2)
BEGIN
    CREATE TABLE dbo.vocabulary_rules (
        id int NOT NULL PRIMARY KEY CHECK (id = 1),
        new_language_points int NOT NULL CHECK (new_language_points BETWEEN 0 AND 100),
        review_points int NOT NULL CHECK (review_points BETWEEN 0 AND 100)
    );
    INSERT INTO dbo.vocabulary_rules VALUES (1, 1, 1);

    CREATE TABLE dbo.vocabulary_cards (
        id varchar(36) NOT NULL PRIMARY KEY,
        child_id varchar(36) NOT NULL REFERENCES dbo.users(id),
        primary_language char(2) NOT NULL,
        fingerprint char(64) NOT NULL,
        updated_at varchar(24) NOT NULL,
        UNIQUE (child_id, fingerprint)
    );

    CREATE TABLE dbo.vocabulary_terms (
        card_id varchar(36) NOT NULL REFERENCES dbo.vocabulary_cards(id),
        language char(2) NOT NULL,
        term nvarchar(120) NULL,
        learned bit NOT NULL,
        PRIMARY KEY (card_id, language)
    );

    CREATE TABLE dbo.vocabulary_known_words (
        child_id varchar(36) NOT NULL REFERENCES dbo.users(id),
        language char(2) NOT NULL,
        word_key char(64) NOT NULL,
        PRIMARY KEY (child_id, language, word_key)
    );

    CREATE TABLE dbo.vocabulary_actions (
        id varchar(36) NOT NULL PRIMARY KEY,
        child_id varchar(36) NOT NULL REFERENCES dbo.users(id),
        kind varchar(6) NOT NULL CHECK (kind IN ('learn', 'review')),
        card_id varchar(36) NULL REFERENCES dbo.vocabulary_cards(id),
        item_count int NOT NULL CHECK (item_count BETWEEN 0 AND 100),
        points int NOT NULL CHECK (points BETWEEN 0 AND 10000),
        CHECK ((kind = 'learn' AND card_id IS NOT NULL) OR (kind = 'review' AND card_id IS NULL))
    );

    CREATE TABLE dbo.vocabulary_reviews (
        card_id varchar(36) NOT NULL REFERENCES dbo.vocabulary_cards(id),
        day char(10) NOT NULL,
        action_id varchar(36) NOT NULL REFERENCES dbo.vocabulary_actions(id),
        PRIMARY KEY (card_id, day)
    );

    INSERT INTO dbo.rewards_schema VALUES (2);
END;
