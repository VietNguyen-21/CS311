"""Static Vietnamese–English technology terminology for local retrieval."""

from __future__ import annotations

import unicodedata
from collections.abc import Iterator, Sequence
from dataclasses import dataclass

from veribrief.core.text import STOPWORDS, tokens


@dataclass(frozen=True)
class SynonymCluster:
    canonical: str
    variants: tuple[str, ...]


def _cluster(canonical: str, *variants: str) -> SynonymCluster:
    return SynonymCluster(canonical, variants)


CLUSTERS = (
    # AI, learning and evaluation
    _cluster("ai", "artificial intelligence", "trí tuệ nhân tạo"),
    _cluster("ml", "machine learning", "học máy"),
    _cluster("deep learning", "học sâu"),
    _cluster("llm", "large language model", "llms", "large language models", "mô hình ngôn ngữ lớn"),
    _cluster("nlp", "natural language processing", "xử lý ngôn ngữ tự nhiên"),
    _cluster("generative ai", "genai", "gen ai", "generative artificial intelligence", "ai tạo sinh", "trí tuệ nhân tạo tạo sinh"),
    _cluster("foundation model", "foundation models", "mô hình nền tảng"),
    _cluster("neural network", "neural networks", "mạng nơ-ron", "mạng nơ ron", "mạng nơron"),
    _cluster("computer vision", "thị giác máy tính"),
    _cluster("object detection", "phát hiện vật thể", "phát hiện đối tượng"),
    _cluster("speech recognition", "nhận dạng giọng nói", "nhận dạng tiếng nói"),
    _cluster("text to speech", "text-to-speech", "chuyển văn bản thành giọng nói"),
    _cluster("machine translation", "dịch máy"),
    _cluster("multimodal model", "multimodal models", "mô hình đa phương thức"),
    _cluster("supervised learning", "học có giám sát"),
    _cluster("unsupervised learning", "học không giám sát"),
    _cluster("reinforcement learning", "học tăng cường"),
    _cluster("transfer learning", "học chuyển giao"),
    _cluster("federated learning", "học liên kết", "học liên bang"),
    _cluster("fine tuning", "fine-tuning", "finetuning", "tinh chỉnh"),
    _cluster("model distillation", "knowledge distillation", "chưng cất mô hình", "chưng cất tri thức"),
    _cluster("model quantization", "lượng tử hóa mô hình"),
    _cluster("model evaluation", "đánh giá mô hình"),
    _cluster("model inference", "suy luận mô hình"),
    _cluster("model alignment", "căn chỉnh mô hình"),
    _cluster("model hallucination", "llm hallucination", "ảo giác mô hình"),
    # Retrieval, generation and agents
    _cluster("rag", "retrieval augmented generation", "retrieval-augmented generation",
             "sinh tăng cường truy xuất", "tạo sinh tăng cường truy xuất", "tạo sinh tăng cường truy hồi"),
    _cluster("information retrieval", "truy xuất thông tin", "truy hồi thông tin"),
    _cluster("semantic search", "tìm kiếm ngữ nghĩa"),
    _cluster("vector search", "tìm kiếm véc-tơ", "tìm kiếm vectơ", "tìm kiếm vector"),
    _cluster("vector database", "vector databases", "cơ sở dữ liệu véc-tơ", "cơ sở dữ liệu vector"),
    _cluster("knowledge graph", "knowledge graphs", "đồ thị tri thức"),
    _cluster("text embedding", "text embeddings", "nhúng văn bản", "biểu diễn véc-tơ văn bản"),
    _cluster("reranking", "re-ranking", "xếp hạng lại"),
    _cluster("reciprocal rank fusion", "rrf", "hợp nhất thứ hạng nghịch đảo"),
    _cluster("prompt engineering", "kỹ thuật thiết kế câu lệnh", "kỹ thuật thiết kế prompt"),
    _cluster("context window", "context windows", "cửa sổ ngữ cảnh"),
    _cluster("ai agent", "ai agents", "tác nhân ai", "tác nhân trí tuệ nhân tạo"),
    _cluster("multi-agent system", "multi agent system", "multi-agent systems", "hệ đa tác nhân", "hệ thống đa tác nhân"),
    _cluster("tool calling", "function calling", "gọi công cụ", "gọi hàm"),
    _cluster("chain of thought", "chain-of-thought", "chuỗi suy luận"),
    # Security and privacy
    _cluster("cybersecurity", "cyber security", "an ninh mạng", "an toàn thông tin"),
    _cluster("malware", "mã độc", "phần mềm độc hại"),
    _cluster("ransomware", "mã độc tống tiền", "phần mềm tống tiền"),
    _cluster("phishing", "lừa đảo giả mạo"),
    _cluster("zero day", "zero-day", "lỗ hổng ngày không", "lỗ hổng zero-day"),
    _cluster("security vulnerability", "security vulnerabilities", "lỗ hổng bảo mật"),
    _cluster("prompt injection", "tấn công chèn câu lệnh", "chèn câu lệnh độc hại"),
    _cluster("data breach", "data breaches", "rò rỉ dữ liệu"),
    _cluster("data encryption", "mã hóa dữ liệu"),
    _cluster("end-to-end encryption", "end to end encryption", "mã hóa đầu cuối"),
    _cluster("public key cryptography", "mật mã khóa công khai"),
    _cluster("digital signature", "digital signatures", "chữ ký số"),
    _cluster("multi-factor authentication", "multifactor authentication", "mfa", "xác thực đa yếu tố"),
    _cluster("single sign-on", "single sign on", "sso", "đăng nhập một lần"),
    _cluster("access control", "kiểm soát truy cập"),
    _cluster("row level security", "row-level security", "rls", "bảo mật cấp hàng", "bảo mật cấp dòng"),
    _cluster("data privacy", "quyền riêng tư dữ liệu"),
    _cluster("differential privacy", "quyền riêng tư vi sai"),
    _cluster("zero trust", "zero-trust", "kiến trúc không tin cậy"),
    # Software, open source and infrastructure
    _cluster("open source", "open-source", "mã nguồn mở"),
    _cluster("software supply chain", "chuỗi cung ứng phần mềm"),
    _cluster("software bill of materials", "sbom", "danh mục thành phần phần mềm"),
    _cluster("version control", "quản lý phiên bản", "kiểm soát phiên bản"),
    _cluster("continuous integration", "tích hợp liên tục"),
    _cluster("continuous delivery", "phân phối liên tục", "chuyển giao liên tục"),
    _cluster("continuous deployment", "triển khai liên tục"),
    _cluster("unit testing", "unit test", "unit tests", "kiểm thử đơn vị"),
    _cluster("integration testing", "integration test", "kiểm thử tích hợp"),
    _cluster("code review", "rà soát mã nguồn", "đánh giá mã nguồn"),
    _cluster("static analysis", "phân tích tĩnh"),
    _cluster("cloud computing", "điện toán đám mây"),
    _cluster("edge computing", "điện toán biên"),
    _cluster("serverless computing", "serverless", "điện toán phi máy chủ"),
    _cluster("container orchestration", "điều phối vùng chứa", "điều phối container"),
    _cluster("load balancing", "cân bằng tải"),
    _cluster("distributed system", "distributed systems", "hệ phân tán", "hệ thống phân tán"),
    _cluster("content delivery network", "cdn", "mạng phân phối nội dung"),
    _cluster("fault tolerance", "khả năng chịu lỗi", "chịu lỗi"),
    _cluster("rate limiting", "giới hạn tần suất", "giới hạn tốc độ yêu cầu"),
    # Hardware and data
    _cluster("gpu", "gpus", "graphics processing unit", "bộ xử lý đồ họa"),
    _cluster("cpu", "cpus", "central processing unit", "bộ xử lý trung tâm"),
    _cluster("fpga", "field programmable gate array", "field-programmable gate array", "mảng cổng lập trình được"),
    _cluster("semiconductor", "semiconductors", "chất bán dẫn", "linh kiện bán dẫn"),
    _cluster("integrated circuit", "integrated circuits", "mạch tích hợp", "vi mạch"),
    _cluster("embedded system", "embedded systems", "hệ thống nhúng"),
    _cluster("internet of things", "iot", "internet vạn vật"),
    _cluster("quantum computing", "điện toán lượng tử"),
    _cluster("data warehouse", "data warehouses", "kho dữ liệu"),
    _cluster("data lake", "data lakes", "hồ dữ liệu"),
    _cluster("data pipeline", "data pipelines", "quy trình xử lý dữ liệu", "luồng xử lý dữ liệu"),
    _cluster("data governance", "quản trị dữ liệu"),
    _cluster("data quality", "chất lượng dữ liệu"),
    _cluster("data visualization", "trực quan hóa dữ liệu"),
    _cluster("stream processing", "xử lý luồng", "xử lý dữ liệu theo luồng"),
    _cluster("batch processing", "xử lý theo lô"),
    _cluster("relational database", "relational databases", "cơ sở dữ liệu quan hệ"),
    _cluster("full text search", "full-text search", "tìm kiếm toàn văn"),
    _cluster("database index", "database indexes", "chỉ mục cơ sở dữ liệu"),
    _cluster("database replication", "sao chép cơ sở dữ liệu", "nhân bản cơ sở dữ liệu"),
)


def _fold(token: str) -> str:
    if token.isascii():
        return token
    decomposed = unicodedata.normalize("NFD", token.replace("đ", "d"))
    return "".join(char for char in decomposed if not unicodedata.combining(char))


def _token_pairs(words: list[str]) -> Iterator[tuple[str, str]]:
    for word in words:
        folded = _fold(word)
        if folded not in STOPWORDS:
            yield word, folded


def folded_tokens(text: str) -> list[str]:
    """Tokenize with the shared tokenizer and fold Vietnamese diacritics."""
    return [folded for _, folded in _token_pairs(tokens(text))]


_SPELLINGS = {
    cluster: frozenset(" ".join(word for word, _ in _token_pairs(tokens(variant)))
                       for variant in (cluster.canonical, *cluster.variants))
    for cluster in CLUSTERS
}
_BY_VARIANT = {
    tuple(folded_tokens(variant)): cluster
    for cluster in CLUSTERS
    for variant in (cluster.canonical, *cluster.variants)
}
_LENGTHS_BY_FIRST_TOKEN: dict[str, set[int]] = {}
_FIRST_TOKENS_BY_CLUSTER: dict[str, set[str]] = {}
for phrase, cluster in _BY_VARIANT.items():
    _LENGTHS_BY_FIRST_TOKEN.setdefault(phrase[0], set()).add(len(phrase))
    _FIRST_TOKENS_BY_CLUSTER.setdefault(cluster.canonical, set()).add(phrase[0])
_PHRASE_LENGTHS = {
    first: sorted(lengths, reverse=True) for first, lengths in _LENGTHS_BY_FIRST_TOKEN.items()
}
_CANONICAL = frozenset(cluster.canonical for cluster in CLUSTERS)


def _cluster_spans(
    spellings: tuple[str, ...], folded: tuple[str, ...], *, precise: bool
) -> Iterator[tuple[int, int, SynonymCluster, str]]:
    for start, first in enumerate(folded):
        for length in _PHRASE_LENGTHS.get(first, ()):
            end = start + length
            if end <= len(folded) and (cluster := _BY_VARIANT.get(folded[start:end])):
                spelling = " ".join(spellings[start:end])
                if not precise or spelling.isascii() or spelling in _SPELLINGS[cluster]:
                    yield start, end, cluster, spelling


def cluster_matches(words: list[str], *, precise: bool = False) -> Iterator[tuple[SynonymCluster, str]]:
    """Yield cluster hits and their display spellings in token order."""
    pairs = list(_token_pairs(words))
    if pairs:
        spellings, folded = zip(*pairs, strict=True)
        for _, _, cluster, spelling in _cluster_spans(spellings, folded, precise=precise):
            yield cluster, spelling


def document_terms_and_spellings(
    fields: Sequence[str], clusters: set[str],
) -> tuple[set[str], dict[str, dict[str, None]]]:
    """Tokenize each field once and retain spellings for the requested clusters."""
    starters = set().union(*(_FIRST_TOKENS_BY_CLUSTER.get(cluster, ()) for cluster in clusters))
    terms: set[str] = set()
    matched: dict[str, dict[str, None]] = {}
    for field in fields:
        words = tokens(field)
        if field.isascii():
            spellings = folded = tuple(words)
        else:
            pairs = list(_token_pairs(words))
            if not pairs:
                continue
            spellings, folded = zip(*pairs, strict=True)
        field_terms = set(folded)
        terms.update(field_terms)
        if field_terms.isdisjoint(starters):
            continue
        for _, _, cluster, spelling in _cluster_spans(spellings, folded, precise=True):
            if cluster.canonical in clusters:
                matched.setdefault(cluster.canonical, {}).setdefault(spelling, None)
    return terms, matched


def topic_components(words: list[str]) -> tuple[list[str], set[str]]:
    """Keep the longest cluster at each position and require remaining topic terms."""
    clusters = []
    pairs = list(_token_pairs(words))
    if not pairs:
        return [], set()
    spellings, terms = zip(*pairs, strict=True)
    remaining = set(range(len(terms)))
    previous_end = 0
    for start, end, cluster, _ in _cluster_spans(spellings, terms, precise=True):
        if start >= previous_end:
            clusters.append(cluster.canonical)
            remaining.difference_update(range(start, end))
            previous_end = end
    return clusters, {terms[index] for index in remaining}


def matched_cluster_names(keywords: list[str]) -> list[str]:
    """Project canonical labels from the public keyword list after redaction."""
    return list(dict.fromkeys(keyword for keyword in keywords if keyword in _CANONICAL))
