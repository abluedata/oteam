"""Synthetic identities, one in-memory record and a short-lived loopback HTTP bridge."""

import json
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path


def main():
    here = Path(__file__).parent
    subprocess.run(["shasum", "-a", "256", "-c", here / "reviewed.sha256"], check=True)
    sys.path.insert(0, str(Path("backend").resolve()))
    from transition import SPEC, transition

    record = {"state": SPEC["initial"], "owner": 1, "revision": 1}
    events = []

    class Bridge(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_POST(self):
            nonlocal record
            assert self.path == SPEC["endpoint"] == "/plans/withdraw"
            data = json.loads(self.rfile.read(int(self.headers["content-length"])))
            assert set(data) == {"id", "revision"} and data["id"] == "fixture-plan"
            actor = {"owner": 1, "other": 2, "anonymous": None}[
                self.headers["X-Fixture-Actor"]
            ]
            status, new = transition(
                record, actor_id=actor, expected_revision=data["revision"]
            )
            if status == 200:
                record = new
            else:
                assert record == new
            events.append(
                {
                    "path": self.path,
                    "actor": actor,
                    "expected_revision": data["revision"],
                    "code": status,
                    "state": record["state"],
                    "revision": record["revision"],
                }
            )
            payload = json.dumps(
                {"state": record["state"], "revision": record["revision"]}
            ).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

    with HTTPServer(("127.0.0.1", 0), Bridge) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            rows = json.loads(
                subprocess.check_output(
                    ["node", here / "client.cjs", str(server.server_port)], timeout=20
                )
            )
        finally:
            server.shutdown()
            thread.join()
    assert len(rows) == 8
    assert [row["code"] for row in events] == [403, 403, 409, 200, 409, 409]
    assert record == {"state": "已撤回", "revision": 2, "owner": 1}
    out = {
        "transport": "127.0.0.1 HTTP POST",
        "attempts": rows,
        "server_events": events,
        "final": record,
        "post_count": len(events),
        "writes": sum(row["code"] == 200 for row in events),
    }
    for row in rows:
        print(row)
    print(
        "HTTP requests",
        len(events),
        "successful transitions",
        out["writes"],
        "final",
        record,
    )
    Path("results.json").write_text(
        json.dumps(out, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )


if __name__ == "__main__":
    main()
