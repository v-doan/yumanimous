-- Phase 10: eat-out mode (restaurant cards from Google Places).

-- Where an eat-out session looks: an area the host typed, or the host's location
-- rounded to ~1 km. Its own table, not a column on `sessions`, so the agents'
-- read-only role (which may read `sessions`) is never granted it. Deleted with the session.
-- `summaries` holds the match cards (address, hours, Maps link), fetched fresh from
-- Google when a place is matched: Google content lives only as long as the session.
CREATE TABLE session_places (
  session_code text PRIMARY KEY REFERENCES sessions (code) ON DELETE CASCADE,
  place        jsonb,
  summaries    jsonb NOT NULL DEFAULT '[]'
);

-- Google Places calls per day and kind. Google's free allowance is monthly per kind;
-- the app stops at a daily share of it (see PlacesBudget), so it can't run up a bill
-- even if the Cloud quotas were set wrong.
CREATE TABLE places_calls (
  day   date NOT NULL,
  kind  text NOT NULL CHECK (kind IN ('search', 'photo', 'details')),
  calls int  NOT NULL DEFAULT 0 CHECK (calls >= 0),
  PRIMARY KEY (day, kind)
);
