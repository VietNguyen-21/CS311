"""Corpus queries shared by both SQL adapters."""

from veribrief.storage._common import _ARTICLE_EXPIRED_SQL

ARTICLE_FIELDS = (
    "id",
    "url",
    "title",
    "source",
    "published_at",
    "fetched_at",
    "content",
    "content_kind",
    "is_demo",
    "origin_type",
    "is_pinned",
)

ARTICLE_WRITE_FIELDS = (
    "uid", "owner_id", "article_id", "origin_type", "url", "canonical_url", "content_hash",
    "title", "source", "published_at", "fetched_at", "content", "content_kind", "is_demo",
    "metadata", "expires_at", "is_pinned",
)

SELECT_CORPUS_STATS = """select cast(s.id as text), s.name, s.kind, s.locator,
       count(a.article_id),
       count(case when a.dataset = 'live' and a.published_at <= ?
                  and (a.expires_at is null or a.expires_at > ?) then 1 end),
       min(a.published_at), max(a.published_at), min(a.expires_at), max(a.expires_at)
    from main.sources as s
    left join main.articles as a on a.owner_id is null
        and a.metadata ->> 'source_id' = cast(s.id as text)
    where s.owner_id is null
    group by s.id, s.name, s.kind, s.locator
    order by s.id"""


def select_articles(position: str, *, filter_dataset: bool) -> str:
    dataset = "and dataset = ?" if filter_dataset else ""
    return f"""with visible as (
        select article_id, url, title, source, published_at, fetched_at, content, content_kind,
               is_demo, origin_type, is_pinned, metadata, {position} as position,
               row_number() over (partition by article_id order by owner_id is null) as priority
        from main.articles
        where (owner_id is null or owner_id = ?) and published_at <= ?
              and not ({_ARTICLE_EXPIRED_SQL}) {dataset}
    )
    select article_id, url, title, source, published_at, fetched_at, content, content_kind, is_demo,
           origin_type, is_pinned, metadata
    from visible where priority = 1 order by position"""


def upsert_article(
    conflict_owner: str, *, web: bool, stores_dataset: bool, owner_bound: bool, guarded: bool
) -> str:
    dataset_value = ", ?" if stores_dataset else ""
    owned = "owner_id = ?" if owner_bound else "owner_id is null"
    origin_guard = " and ?" if guarded else ""
    # Each row checks its ID against earlier writes in this transaction. A conflicting
    # ID produces no RETURNING row, even if the incoming origin already exists.
    values = ", ".join("?" for _ in ARTICLE_WRITE_FIELDS)
    select_rows = f"""select {values}{dataset_value}
        where not exists (
            select 1 from main.articles where {owned} and article_id = ?
            and (origin_type <> ? or case when origin_type = 'web' then canonical_url else content_hash end <> ?)
        ){origin_guard}"""
    return insert_articles(conflict_owner, select_rows, web=web, stores_dataset=stores_dataset)


def insert_articles(conflict_owner: str, select_rows: str, *, web: bool, stores_dataset: bool = False) -> str:
    conflict = (
        "canonical_url) where origin_type = 'web'"
        if web
        else "origin_type, content_hash) where origin_type in ('paste', 'upload')"
    )
    # SQLite binds a derived dataset. Postgres computes it from is_demo in its generated column.
    fields = ", ".join(ARTICLE_WRITE_FIELDS)
    dataset_column = ", dataset" if stores_dataset else ""
    dataset_update = "dataset = excluded.dataset," if stores_dataset else ""
    return f"""insert into main.articles ({fields}{dataset_column})
        {select_rows}
        on conflict ({conflict_owner}, {conflict} do update set
            url = excluded.url, content_hash = excluded.content_hash, title = excluded.title,
            source = excluded.source, published_at = excluded.published_at, fetched_at = excluded.fetched_at,
            content = excluded.content, content_kind = excluded.content_kind, is_demo = excluded.is_demo,
            metadata = excluded.metadata, expires_at = excluded.expires_at, {dataset_update}
            is_pinned = articles.is_pinned or excluded.is_pinned
        returning uid"""


def delete_expired_articles(*, owner_bound: bool) -> str:
    owned = "and owner_id = ?" if owner_bound else ""
    return f"""delete from main.articles where {_ARTICLE_EXPIRED_SQL} {owned}
        and not exists (select 1 from main.collection_articles where article_uid = articles.uid)"""
