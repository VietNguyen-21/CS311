-- Fix default sources after live probing: Python Insider's feed moved to /rss.xml and
-- arXiv feeds are fetched via rss.arxiv.org, so stale crawl validators are purged below.
-- Idempotent: safe to re-run.

-- Shared row: drop the old locator when the new one already exists in the shared catalog.
-- Articles carry source_id only in metadata JSON (no FK to sources), so articles are kept.
delete from public.sources as old
where old.owner_id is null and old.kind = 'rss'
    and old.locator = 'https://blog.python.org/feeds/posts/default?alt=rss'
    and exists (
        select 1 from public.sources as replacement
        where replacement.owner_id is null and replacement.kind = 'rss'
            and replacement.locator = 'https://blog.python.org/rss.xml'
    );

-- Owned rows: drop the old locator when that owner already has the new one.
delete from public.sources as old
where old.owner_id is not null and old.kind = 'rss'
    and old.locator = 'https://blog.python.org/feeds/posts/default?alt=rss'
    and exists (
        select 1 from public.sources as replacement
        where replacement.owner_id = old.owner_id and replacement.kind = 'rss'
            and replacement.locator = 'https://blog.python.org/rss.xml'
    );

-- Shared row: rename in place when no replacement row exists yet.
update public.sources set locator = 'https://blog.python.org/rss.xml'
where owner_id is null and kind = 'rss'
    and locator = 'https://blog.python.org/feeds/posts/default?alt=rss'
    and not exists (
        select 1 from public.sources as replacement
        where replacement.owner_id is null and replacement.kind = 'rss'
            and replacement.locator = 'https://blog.python.org/rss.xml'
    );

-- Owned rows: rename only where the owner has no row with the new locator.
update public.sources as old set locator = 'https://blog.python.org/rss.xml'
where old.owner_id is not null and old.kind = 'rss'
    and old.locator = 'https://blog.python.org/feeds/posts/default?alt=rss'
    and not exists (
        select 1 from public.sources as replacement
        where replacement.owner_id = old.owner_id and replacement.kind = 'rss'
            and replacement.locator = 'https://blog.python.org/rss.xml'
    );

insert into public.sources (owner_id, kind, locator, retention_hours, name, enabled)
values
    (null, 'rss', 'https://huggingface.co/blog/feed.xml', 720, 'Hugging Face Blog', true),
    (null, 'arxiv', 'cs.CL', 720, 'arXiv cs.CL', true),
    (null, 'github', 'langchain-ai/langgraph', 720, 'LangGraph Releases', true),
    (null, 'rss', 'https://blog.cloudflare.com/rss/', 720, 'Cloudflare Engineering', true),
    (null, 'rss', 'https://blog.python.org/rss.xml', 720, 'Python Insider', true),
    (null, 'arxiv', 'cs.AI', 720, 'arXiv cs.AI', true),
    (null, 'arxiv', 'cs.LG', 720, 'arXiv cs.LG', true),
    (null, 'github', 'huggingface/transformers', 720, 'Hugging Face Transformers', true),
    (null, 'github', 'vllm-project/vllm', 720, 'vLLM', true),
    (null, 'rss', 'https://blog.google/innovation-and-ai/technology/ai/rss/', 720, 'Google AI Blog', true),
    (null, 'rss', 'https://openai.com/news/rss.xml', 720, 'OpenAI News', true),
    (null, 'rss', 'https://simonwillison.net/atom/everything/', 720, 'Simon Willison', true)
on conflict do nothing;

delete from public.crawl_cache
where url like 'https://export.arxiv.org/%'
    or url like 'https://blog.python.org/feeds/%'
    or url = 'https://huggingface.co/blog/feed.xml';

create or replace function public.veribrief_table_counts()
returns table (articles bigint, sources bigint, runs bigint, crawl_cache bigint, feedback bigint, profiles bigint)
language sql
stable
security definer
set search_path = public
as $$
    select (select count(*) from public.articles),
           (select count(*) from public.sources),
           (select count(*) from public.runs),
           (select count(*) from public.crawl_cache),
           (select count(*) from public.feedback),
           (select count(*) from public.profiles)
$$;

revoke all on function public.veribrief_table_counts() from public, anon, authenticated, service_role;
grant execute on function public.veribrief_table_counts() to veribrief_reader;
