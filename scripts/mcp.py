"""Minimal Streamable-HTTP MCP client for ComfyArt. Stdlib only."""
import json, urllib.request

class ComfyArt:
    def __init__(self, base: str, project: str, timeout: int = 120):
        self.url = f"{base.rstrip('/')}/comfyart/mcp?project={project}"
        self.timeout = timeout
        self.session = ""
        self.n = 0
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        self._rpc("initialize", {"protocolVersion": "2025-06-18", "capabilities": {},
                                 "clientInfo": {"name": "comfyart-workbench", "version": "1"}})

    def _post(self, payload: dict):
        headers = {"Content-Type": "application/json", "Accept": "application/json"}
        if self.session:
            headers["Mcp-Session-Id"] = self.session
        req = urllib.request.Request(self.url, data=json.dumps(payload).encode(), headers=headers, method="POST")
        with self.opener.open(req, timeout=self.timeout) as r:
            self.session = r.headers.get("Mcp-Session-Id") or self.session
            return r.status, json.load(r)

    def _rpc(self, method: str, params=None):
        self.n += 1
        status, body = self._post({"jsonrpc": "2.0", "id": self.n, "method": method, "params": params or {}})
        if "error" in body:
            raise RuntimeError(f"{method}: {body['error']}")
        return body["result"]

    def call(self, tool: str, args: dict | None = None):
        result = self._rpc("tools/call", {"name": tool, "arguments": args or {}})
        if result.get("isError"):
            raise RuntimeError(f"{tool}: {result['content']}")
        text = next(c["text"] for c in result["content"] if c["type"] == "text")
        return json.loads(text)

    def tools(self):
        return [t["name"] for t in self._rpc("tools/list")["tools"]]
