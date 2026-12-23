"""网页搜索（DDGS/SearXNG）与带 SSRF 防护的 HTTP 抓取工具。"""

from __future__ import annotations

import asyncio
import ipaddress
import os
import socket
from collections.abc import Mapping
from html.parser import HTMLParser
from typing import Any, Literal
from urllib.parse import urljoin, urlsplit

from langchain.tools import ToolRuntime, tool

from .files import _limited

_MAX_FETCH_BYTES = 2 * 1024 * 1024
_MAX_REDIRECTS = 5
_SKIP_TAGS = frozenset({"script", "style", "noscript"})


class _TextExtractor(HTMLParser):
    """基于标准库的极简 HTML 转纯文本提取器，跳过 script/style/noscript。"""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._skip_depth = 0
        self._in_title = False
        self.title_parts: list[str] = []
        self.text_parts: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        lowered = tag.lower()
        if lowered in _SKIP_TAGS:
            self._skip_depth += 1
        elif lowered == "title":
            self._in_title = True
        elif lowered in {"p", "br", "div", "li", "tr", "h1", "h2", "h3", "h4", "h5", "h6"}:
            self.text_parts.append("\n")

    def handle_endtag(self, tag: str) -> None:
        lowered = tag.lower()
        if lowered in _SKIP_TAGS and self._skip_depth > 0:
            self._skip_depth -= 1
        elif lowered == "title":
            self._in_title = False

    def handle_data(self, data: str) -> None:
        if self._skip_depth > 0:
            return
        if self._in_title:
            self.title_parts.append(data)
        self.text_parts.append(data)

    def result(self) -> tuple[str, str]:
        title = " ".join("".join(self.title_parts).split())
        lines = [" ".join(line.split()) for line in "".join(self.text_parts).splitlines()]
        text = "\n".join(line for line in lines if line)
        return title, text


def _is_public_ip(raw_ip: str) -> bool:
    ip = ipaddress.ip_address(raw_ip)
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    return not (
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
    )


def _is_text_content_type(content_type: str) -> bool:
    mime = content_type.split(";", 1)[0].strip().lower()
    if not mime:
        return True
    if mime.startswith("text/"):
        return True
    return any(
        token in mime
        for token in (
            "json",
            "xml",
            "javascript",
            "ecmascript",
            "yaml",
            "x-www-form-urlencoded",
            "+json",
            "+xml",
        )
    )


async def _assert_public_url(url: str) -> None:
    parsed = urlsplit(url)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise ValueError(f"Unsupported or invalid URL: {url!r}")
    host = parsed.hostname
    port = parsed.port or (443 if parsed.scheme == "https" else 80)
    try:
        # IP 字面量快速路径。
        ipaddress.ip_address(host)
    except ValueError:
        loop = asyncio.get_running_loop()
        try:
            infos = await loop.getaddrinfo(host, port, type=socket.SOCK_STREAM)
        except OSError as exc:
            raise ValueError(f"Could not resolve host {host!r}: {exc}") from exc
        if not infos:
            raise ValueError(f"Could not resolve host {host!r}")
        addresses = [str(info[4][0]) for info in infos]
    else:
        addresses = [host]
    for address in addresses:
        if not _is_public_ip(address):
            raise PermissionError(f"Blocked non-public address for {host!r}: {address}")


def _peer_address(stream: Any) -> Any:
    """按 httpcore/anyio 键名读取远端地址，并兼容 peername 与底层 socket。"""
    for key in ("server_addr", "peername"):
        try:
            value = stream.get_extra_info(key)
        except Exception:
            value = None
        if value:
            return value
    try:
        socket_object = stream.get_extra_info("socket")
    except Exception:
        socket_object = None
    if socket_object is not None:
        try:
            return socket_object.getpeername()
        except OSError:
            return None
    return None


def _assert_public_peer(response: Any, url: str) -> None:
    """校验实际建连对端为公网地址，防止 DNS 重绑定或代理绕过。"""
    extensions = getattr(response, "extensions", None)
    stream = extensions.get("network_stream") if isinstance(extensions, Mapping) else None
    if stream is None:
        raise PermissionError(f"Cannot verify peer address for {url!r}")
    peer = _peer_address(stream)
    if isinstance(peer, (tuple, list)) and peer:
        peer = peer[0]
    address = str(peer or "").split("%", 1)[0]
    try:
        public = bool(address) and _is_public_ip(address)
    except ValueError:
        public = False
    if not public:
        raise PermissionError(f"Blocked non-public peer address for {url!r}: {address}")


@tool
async def web_search(
    query: str,
    runtime: ToolRuntime[Any],
    max_results: int = 5,
    region: str = "wt-wt",
    time_range: Literal["", "day", "week", "month", "year"] = "",
) -> Any:
    """通过 DDGS 或已配置的 SearXNG 实例搜索网页。

    参数：
        query: 非空搜索关键词。
        max_results: 最大返回条数（1..20，默认 5）。
        region: 区域/语言提示（默认 'wt-wt'）。
        time_range: 可选时效过滤：''、'day'、'week'、'month' 或 'year'。

    返回：
        {title, url, snippet} 列表，超限时返回转存预览。
    """
    if not query.strip() or not 1 <= max_results <= 20:
        raise ValueError("query is required and max_results must be 1..20")
    searxng = os.environ.get("SAYACODE_SEARXNG_URL", "").rstrip("/")
    if os.environ.get("SAYACODE_SEARCH_PROVIDER", "ddgs") == "searxng":
        if not searxng:
            raise ValueError("SAYACODE_SEARXNG_URL is required")
        import httpx

        params = {"q": query, "format": "json", "language": region}
        if time_range:
            params["time_range"] = time_range
        async with httpx.AsyncClient(timeout=20, follow_redirects=True) as client:
            response = await client.get(f"{searxng}/search", params=params)
            response.raise_for_status()
        results = [
            {
                "title": item.get("title", ""),
                "url": item.get("url", ""),
                "snippet": item.get("content", ""),
            }
            for item in response.json().get("results", [])[:max_results]
        ]
    else:
        from ddgs import DDGS

        def search() -> list[dict[str, str]]:
            values = DDGS(timeout=20).text(
                query,
                region=region,
                timelimit={"day": "d", "week": "w", "month": "m", "year": "y"}.get(time_range),
                max_results=max_results,
            )
            return [
                {
                    "title": item.get("title", ""),
                    "url": item.get("href", ""),
                    "snippet": item.get("body", ""),
                }
                for item in values
            ]

        results = await asyncio.to_thread(search)
    return _limited(results, runtime, "web")


@tool
async def web_fetch(
    url: str,
    runtime: ToolRuntime[Any],
    max_chars: int = 20_000,
    timeout: float = 20.0,
) -> dict[str, Any]:
    """抓取公网 HTTP(S) 页面并提取可读文本。

    拒绝访问私有、回环、链路本地及保留地址（重定向每一跳都会重新校验）。

    参数：
        url: 公网 http:// 或 https:// URL。
        max_chars: 正文最大返回字符数（1..100000，默认 20000）。
        timeout: 请求超时秒数（1..60，默认 20）。

    返回：
        包含 url、status_code、content_type、title、content 和 truncated 的字典。
    """
    if not 1 <= max_chars <= 100_000:
        raise ValueError("max_chars must be 1..100000")
    if not 1 <= timeout <= 60:
        raise ValueError("timeout must be 1..60")
    import httpx

    current_url = url.strip()
    async with httpx.AsyncClient(
        timeout=timeout, follow_redirects=False, trust_env=False
    ) as client:
        for _ in range(_MAX_REDIRECTS + 1):
            await _assert_public_url(current_url)
            async with client.stream("GET", current_url) as response:
                _assert_public_peer(response, current_url)
                if response.is_redirect and "location" in response.headers:
                    current_url = urljoin(current_url, response.headers["location"])
                    continue
                response.raise_for_status()
                content_type = response.headers.get("content-type", "")
                if not _is_text_content_type(content_type):
                    raise ValueError(f"Unsupported non-text content-type: {content_type!r}")
                chunks: list[bytes] = []
                total = 0
                truncated = False
                async for chunk in response.aiter_bytes():
                    remaining = _MAX_FETCH_BYTES - total
                    if remaining <= 0:
                        truncated = True
                        break
                    if len(chunk) > remaining:
                        chunks.append(chunk[:remaining])
                        total += remaining
                        truncated = True
                        break
                    chunks.append(chunk)
                    total += len(chunk)
                encoding = response.encoding or "utf-8"
                try:
                    raw_text = b"".join(chunks).decode(encoding, errors="replace")
                except LookupError:
                    raw_text = b"".join(chunks).decode("utf-8", errors="replace")
                title = ""
                if "html" in content_type.lower():
                    parser = _TextExtractor()
                    parser.feed(raw_text)
                    title, text = parser.result()
                else:
                    text = raw_text
                if len(text) > max_chars:
                    text = text[:max_chars]
                    truncated = True
                return {
                    "url": current_url,
                    "status_code": response.status_code,
                    "content_type": content_type,
                    "title": title,
                    "content": _limited(text, runtime, "web_fetch"),
                    "truncated": truncated,
                }
    raise ValueError(f"Too many redirects (max {_MAX_REDIRECTS})")
