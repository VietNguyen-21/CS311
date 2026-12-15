-- VeriBrief initial schema (Supabase Postgres 15). Spec: docs/STORAGE_DESIGN.md.
-- Idempotent: safe to re-run. No seed data, no secrets.
-- owner_id NULL = shared row (curated sources, demo corpus, cron-fetched public corpus),
-- writable only by the privileged backend connection (/api/cron/refresh only); users only read it.
-- Wave 1 anonymous runs never write here; they may read shared articles via role veribrief_reader.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- tables

create table if not exists public.profiles (
    uid             uuid primary key default gen_random_uuid(),
    owner_id        uuid not null references auth.users (id) on delete cascade,
    id              text not null,                                   -- Profile.id
    name            text not null check (char_length(name) between 1 and 100),
    interests       text[] not null check (cardinality(interests) between 1 and 30),
    excluded_topics text[] not null default '{}',
    description     text not null default '',
    filters         jsonb not null default '{}'::jsonb
                    check (jsonb_typeof(filters) = 'object'),        -- Profile.filters (ProfileFilters)
    created_at      timestamptz not null default now(),
    updated_at      timestamptz not null default now(),
    constraint profiles_owner_id_key unique (owner_id, id)
);
comment on table public.profiles is 'User interest profiles (core.models.Profile), one row per (owner, Profile.id).';

create table if not exists public.sources (
    id              uuid primary key default gen_random_uuid(),
    owner_id        uuid references auth.users (id) on delete cascade,
    kind            text not null check (kind in ('rss', 'github', 'arxiv', 'web')),
    locator         text not null check (char_length(locator) between 1 and 2048),
                    -- rss/web: https URL; github: owner/repo; arxiv: category (cs.CL). ingestion builds the fetch URL.
    retention_hours integer check (retention_hours > 0),             -- NULL = system default
    name            text not null default '',
    enabled         boolean not null default true,
    created_at      timestamptz not null default now(),
    constraint sources_owner_kind_locator_key unique nulls not distinct (owner_id, kind, locator)
);
comment on table public.sources is 'Crawl sources: owner_id NULL = curated public feed refreshed by cron, else personal source.';

create table if not exists public.articles (
    uid           uuid primary key default gen_random_uuid(),
    owner_id      uuid references auth.users (id) on delete cascade,
    article_id    text not null,                                     -- Article.id
    origin_type   text not null default 'web' check (origin_type in ('upload', 'paste', 'web')),
    url           text not null,                                     -- Article.url (veribrief://<origin_type>/<id> for non-web)
    canonical_url text,                                              -- canonical_url(Article.url), web only
    content_hash  text not null,                                     -- sha256(normalize(Article.content))
    title         text not null check (char_length(title) >= 1),
    source        text not null,
    published_at  timestamptz not null,
    fetched_at    timestamptz not null,
    content       text not null check (char_length(content) >= 30),
    content_kind  text not null default 'full_text'
                  check (content_kind in ('full_text', 'abstract', 'feed_summary', 'release_notes', 'demo')),
    is_demo       boolean not null default false,
    dataset       text generated always as (case when is_demo then 'demo' else 'live' end) stored,
    metadata      jsonb not null default '{}'::jsonb,
    expires_at    timestamptz,                                       -- fetched_at + retention; NULL = never expires
    is_pinned     boolean not null default false,                    -- pinned rows are never purged
    constraint articles_web_url check ((origin_type = 'web') = (canonical_url is not null)),
    constraint articles_web_http check (origin_type <> 'web' or url ~* '^https?://'),
    constraint articles_synthetic_url check (origin_type = 'web' or url like 'veribrief://%'),
    constraint articles_demo_no_expiry check (not is_demo or expires_at is null),
    constraint articles_expiry_after_fetch check (expires_at is null or expires_at > fetched_at),
    constraint articles_owner_article_key unique nulls not distinct (owner_id, article_id)
);
comment on table public.articles is 'Corpus articles (core.models.Article) with origin, TTL and pinning; demo/live split by dataset.';

create table if not exists public.runs (
    run_id               text primary key,                           -- DigestRun.run_id
    owner_id             uuid references auth.users (id) on delete cascade,
    created_at           timestamptz not null,
    status               text not null check (status in ('running', 'completed', 'failed', 'cancelled')),
    mode                 text not null check (mode in ('demo', 'live')),
    backend              text not null check (backend in ('local', 'llm', 'cross_encoder', 'jev')),
    verification_backend text not null check (verification_backend in ('local', 'llm', 'jev')),
    prompt_version       text not null,
    pipeline_version     text not null,
    llm_provider_host    text,                                       -- hostname only; never the base URL
    llm_model            text,
    supported_count      integer not null default 0,
    contradicted_count   integer not null default 0,                 -- sum(len(item.contradicted_claims))
    duration_ms          double precision,
    payload              jsonb not null check (jsonb_typeof(payload) = 'object')  -- services.public_run(run), no credentials
);
comment on table public.runs is 'Persisted DigestRun (public_run projection) as jsonb plus indexed summary columns for history and ADLC.';

create table if not exists public.feedback (
    id         uuid primary key default gen_random_uuid(),
    owner_id   uuid references auth.users (id) on delete cascade,
    run_id     text not null references public.runs (run_id) on delete cascade,
    claim_id   text not null,                                        -- Claim.id
    label      text not null check (label in ('correct', 'incorrect', 'unsure')),
    note       text check (char_length(note) <= 2000),
    created_at timestamptz not null default now()
);
comment on table public.feedback is 'Dev annotations on a run claim (/api/dev/annotations; ADLC evaluation input).';

create table if not exists public.crawl_cache (
    id            uuid primary key default gen_random_uuid(),
    owner_id      uuid references auth.users (id) on delete cascade,
    url           text not null check (url ~* '^https?://'),          -- canonical_url() of the fetched page
    status_code   integer not null,
    etag          text,
    last_modified text,
    content_hash  text,
    fetched_at    timestamptz not null,
    expires_at    timestamptz not null,
    constraint crawl_cache_owner_url_key unique nulls not distinct (owner_id, url)
);
comment on table public.crawl_cache is 'HTTP validators per fetched URL so SafeFetcher / cron skip unchanged pages.';

create table if not exists public.collections (
    id         uuid primary key default gen_random_uuid(),
    owner_id   uuid not null references auth.users (id) on delete cascade,
    name       text not null check (char_length(name) between 1 and 100),
    created_at timestamptz not null default now(),
    constraint collections_owner_name_key unique (owner_id, name)
);
comment on table public.collections is 'Named user collections of saved articles.';

create table if not exists public.collection_articles (
    collection_id uuid not null references public.collections (id) on delete cascade,
    article_uid   uuid not null references public.articles (uid) on delete cascade,
    added_at      timestamptz not null default now(),
    primary key (collection_id, article_uid)
);
comment on table public.collection_articles is 'Join table collections <-> articles; the SQL purge_expired skips articles referenced here.';

-- ---------------------------------------------------------------- indexes

create index if not exists articles_owner_dataset_published_idx
    on public.articles (owner_id, dataset, published_at desc);
create index if not exists articles_expires_idx
    on public.articles (expires_at) where not is_pinned and expires_at is not null;
create unique index if not exists articles_web_url_key
    on public.articles (owner_id, canonical_url) nulls not distinct where origin_type = 'web';
create unique index if not exists articles_text_hash_key
    on public.articles (owner_id, origin_type, content_hash) nulls not distinct where origin_type in ('paste', 'upload');
create index if not exists runs_owner_created_idx on public.runs (owner_id, created_at desc, run_id desc);
create index if not exists feedback_run_idx on public.feedback (run_id);
create index if not exists crawl_cache_expires_idx on public.crawl_cache (expires_at);
create index if not exists collection_articles_article_idx on public.collection_articles (article_uid);

-- ---------------------------------------------------------------- roles
-- Only /api/cron/refresh uses the privileged DATABASE_URL role, which bypasses RLS as table owner.
-- Wave 1 anonymous runs `set local role veribrief_reader`: select on shared (owner_id IS NULL) articles only.

do $$
begin
    if not exists (select 1 from pg_roles where rolname = 'veribrief_reader') then
        create role veribrief_reader nologin;
    end if;
end $$;
grant veribrief_reader to current_user;   -- lets the backend connection switch to it
grant usage on schema public to veribrief_reader;
grant select on public.articles to veribrief_reader;

-- ---------------------------------------------------------------- row level security (Wave 2)
-- User requests run as role `authenticated` with request.jwt.claims set (auth.uid()).

alter table public.profiles            enable row level security;
alter table public.sources             enable row level security;
alter table public.articles            enable row level security;
alter table public.runs                enable row level security;
alter table public.feedback            enable row level security;
alter table public.crawl_cache         enable row level security;
alter table public.collections         enable row level security;
alter table public.collection_articles enable row level security;

-- Owner-only tables: full CRUD on own rows.
do $$
declare t text;
begin
    foreach t in array array['profiles', 'runs', 'crawl_cache', 'collections'] loop
        execute format('drop policy if exists %1$s_owner_all on public.%1$I', t);
        execute format(
            'create policy %1$s_owner_all on public.%1$I for all to authenticated '
            'using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()))', t);
    end loop;
end $$;

-- Tables with shared rows: read own + shared (owner_id IS NULL); write own only.
do $$
declare t text;
begin
    foreach t in array array['sources', 'articles'] loop
        execute format('drop policy if exists %1$s_select on public.%1$I', t);
        execute format(
            'create policy %1$s_select on public.%1$I for select to authenticated '
            'using (owner_id is null or owner_id = (select auth.uid()))', t);
        execute format('drop policy if exists %1$s_insert on public.%1$I', t);
        execute format(
            'create policy %1$s_insert on public.%1$I for insert to authenticated '
            'with check (owner_id = (select auth.uid()))', t);
        execute format('drop policy if exists %1$s_update on public.%1$I', t);
        execute format(
            'create policy %1$s_update on public.%1$I for update to authenticated '
            'using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()))', t);
        execute format('drop policy if exists %1$s_delete on public.%1$I', t);
        execute format(
            'create policy %1$s_delete on public.%1$I for delete to authenticated '
            'using (owner_id = (select auth.uid()))', t);
    end loop;
end $$;

-- Anonymous read-only role: shared articles only.
drop policy if exists articles_reader_shared on public.articles;
create policy articles_reader_shared on public.articles for select to veribrief_reader
    using (owner_id is null);

-- Feedback: own rows only, and the referenced run must be the caller's (no cross-tenant run_id probing).
drop policy if exists feedback_owner_all on public.feedback;
create policy feedback_owner_all on public.feedback for all to authenticated
    using (owner_id = (select auth.uid())
           and exists (select 1 from public.runs r
                       where r.run_id = feedback.run_id and r.owner_id = (select auth.uid())))
    with check (owner_id = (select auth.uid())
                and exists (select 1 from public.runs r
                            where r.run_id = feedback.run_id and r.owner_id = (select auth.uid())));

-- Join table: allowed when the parent collection is the caller's and the article is visible to them.
drop policy if exists collection_articles_owner_all on public.collection_articles;
create policy collection_articles_owner_all on public.collection_articles for all to authenticated
    using (exists (select 1 from public.collections c
                   where c.id = collection_id and c.owner_id = (select auth.uid())))
    with check (
        exists (select 1 from public.collections c
                where c.id = collection_id and c.owner_id = (select auth.uid()))
        and exists (select 1 from public.articles a
                    where a.uid = article_uid and (a.owner_id is null or a.owner_id = (select auth.uid())))
    );
