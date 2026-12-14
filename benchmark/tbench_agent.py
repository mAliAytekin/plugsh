"""Harbor BaseInstalledAgent adapter for dev-shell-harness (dsh) on Terminal-Bench 2.0.

Architecture:
- Uploads the matching static Linux dsh binary (arm64/x64, glibc/musl) to `/installed-agent/dsh`.
- Runs a thread-safe host-side HTTP relay (`host.docker.internal:<port>`) authenticated with
  an ephemeral per-process token so real provider API keys NEVER enter task containers.
- Tracks exact per-trial input, cached, output, and reasoning tokens + USD cost on the host
  and populates Harbor's `AgentContext` (even if a trial times out).
"""

from __future__ import annotations

import http.client
import json
import os
import shlex
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, override
from urllib.parse import urlparse

from harbor.agents.capabilities import AgentCapabilities
from harbor.agents.installed.base import BaseInstalledAgent, with_prompt_template
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext

ROOT = Path(__file__).resolve().parents[1]
DIST_DIR = ROOT / "dist"


class _TrialMetrics:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.requests = 0
        self.input_tokens = 0
        self.cache_tokens = 0
        self.output_tokens = 0
        self.reasoning_tokens = 0
        self.errors: list[str] = []

    def record_usage(self, usage: dict[str, Any]) -> None:
        pt = int(usage.get("prompt_tokens") or 0)
        ct = int((usage.get("prompt_tokens_details") or {}).get("cached_tokens") or 0)
        ot = int(usage.get("completion_tokens") or 0)
        rt = int((usage.get("completion_tokens_details") or {}).get("reasoning_tokens") or 0)
        with self.lock:
            self.requests += 1
            self.input_tokens += pt
            self.cache_tokens += ct
            self.output_tokens += ot
            self.reasoning_tokens += rt

    def snapshot(self) -> dict[str, Any]:
        with self.lock:
            return {
                "requests": self.requests,
                "input_tokens": self.input_tokens,
                "cache_tokens": self.cache_tokens,
                "output_tokens": self.output_tokens,
                "reasoning_tokens": self.reasoning_tokens,
                "errors": list(self.errors),
            }


class _RelayServer(ThreadingHTTPServer):
    daemon_threads = True
    relay_token: str
    upstream_scheme: str
    upstream_host: str
    upstream_port: int
    upstream_base_path: str
    api_key: str
    default_model: str
    max_output_tokens: int
    reasoning_effort: str
    trials_lock: threading.Lock
    trials: dict[str, _TrialMetrics]


class _RelayHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.0"

    def log_message(self, *_args: Any) -> None:
        pass

    def _check_auth(self) -> bool:
        srv: _RelayServer = self.server  # type: ignore[assignment]
        auth = self.headers.get("Authorization", "")
        if auth != f"Bearer {srv.relay_token}":
            self.send_error(401, "Unauthorized")
            return False
        return True

    def _parse_trial_path(self) -> tuple[str | None, str]:
        # Expected: /trials/<trial_id>/v1/chat/completions or /trials/<trial_id>/v1/models
        parts = self.path.split("?", 1)[0].strip("/").split("/")
        if len(parts) >= 3 and parts[0] == "trials":
            trial_id = parts[1]
            rest = "/" + "/".join(parts[2:])
            return trial_id, rest
        return None, self.path

    def do_GET(self) -> None:
        if not self._check_auth():
            return
        srv: _RelayServer = self.server  # type: ignore[assignment]
        _, subpath = self._parse_trial_path()
        if subpath.rstrip("/") == "/v1/models":
            body = json.dumps(
                {"object": "list", "data": [{"id": srv.default_model, "object": "model"}]}
            ).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(body)
            return
        self.send_error(404)

    def do_POST(self) -> None:
        if not self._check_auth():
            return
        srv: _RelayServer = self.server  # type: ignore[assignment]
        trial_id, subpath = self._parse_trial_path()
        if not subpath.endswith("/chat/completions"):
            self.send_error(404)
            return

        with srv.trials_lock:
            metrics = srv.trials.setdefault(trial_id or "default", _TrialMetrics())

        conn_cls = (
            http.client.HTTPSConnection
            if srv.upstream_scheme == "https"
            else http.client.HTTPConnection
        )
        conn = conn_cls(srv.upstream_host, srv.upstream_port, timeout=300)
        target_path = srv.upstream_base_path.rstrip("/") + "/chat/completions"
        headers = {"Content-Type": "application/json"}
        if srv.api_key:
            headers["Authorization"] = f"Bearer {srv.api_key}"

        last_usage: dict[str, Any] | None = None
        try:
            raw_len = int(self.headers.get("Content-Length") or "0")
            body = json.loads(self.rfile.read(raw_len))
            body["model"] = body.get("model") or srv.default_model
            body["temperature"] = 0
            body["max_tokens"] = srv.max_output_tokens
            body.pop("max_completion_tokens", None)
            if srv.reasoning_effort and srv.reasoning_effort != "omit":
                body["reasoning_effort"] = srv.reasoning_effort
            if body.get("stream"):
                body["stream_options"] = {"include_usage": True}

            conn.request("POST", target_path, json.dumps(body), headers)
            resp = conn.getresponse()
            ctype = resp.getheader("Content-Type", "application/json")
            self.send_response(resp.status)
            self.send_header("Content-Type", ctype)
            self.end_headers()

            if "text/event-stream" in ctype:
                for line in resp:
                    if line.startswith(b"data: {"):
                        try:
                            ev = json.loads(line[6:])
                            if ev.get("usage"):
                                last_usage = ev["usage"]
                        except ValueError:
                            pass
                    self.wfile.write(line)
                    self.wfile.flush()
            else:
                data = resp.read()
                if resp.status == 200:
                    try:
                        ev = json.loads(data)
                        if ev.get("usage"):
                            last_usage = ev["usage"]
                    except ValueError:
                        pass
                else:
                    with metrics.lock:
                        metrics.errors.append(
                            f"HTTP {resp.status}: {data.decode('utf-8', 'replace')[:200]}"
                        )
                self.wfile.write(data)

            if last_usage is not None:
                metrics.record_usage(last_usage)
        except Exception as exc:
            with metrics.lock:
                metrics.errors.append(f"{type(exc).__name__}: {exc}")
            try:
                self.send_error(502)
            except Exception:
                pass
        finally:
            conn.close()


_RELAY_LOCK = threading.Lock()
_RELAY_INSTANCE: _RelayServer | None = None


def _ensure_host_relay(default_model: str) -> _RelayServer:
    global _RELAY_INSTANCE
    with _RELAY_LOCK:
        if _RELAY_INSTANCE is not None:
            return _RELAY_INSTANCE

        upstream_url = os.environ.get("DSH_UPSTREAM_URL", "https://api.deepseek.com/v1")
        parsed = urlparse(upstream_url)
        api_key_env = os.environ.get("DSH_API_KEY_ENV", "DEEPSEEK_API_KEY")
        api_key = os.environ.get(api_key_env, "").strip()
        if not api_key:
            key_file = ROOT / "llm.key.md"
            if key_file.is_file():
                api_key = key_file.read_text(encoding="utf-8").strip()
        if not api_key:
            raise RuntimeError(
                f"Missing API key: set {api_key_env} in host environment before running Harbor."
            )

        srv = _RelayServer(("0.0.0.0", 0), _RelayHandler)
        srv.relay_token = uuid.uuid4().hex
        srv.upstream_scheme = parsed.scheme or "https"
        srv.upstream_host = parsed.hostname or "api.deepseek.com"
        srv.upstream_port = parsed.port or (443 if srv.upstream_scheme == "https" else 80)
        srv.upstream_base_path = parsed.path or "/v1"
        srv.api_key = api_key
        srv.default_model = default_model
        srv.max_output_tokens = int(os.environ.get("DSH_MAX_OUTPUT_TOKENS", "16384"))
        srv.reasoning_effort = os.environ.get("DSH_REASONING_EFFORT", "max")
        srv.trials_lock = threading.Lock()
        srv.trials = {}

        thread = threading.Thread(target=srv.serve_forever, name="dsh-harbor-relay", daemon=True)
        thread.start()
        _RELAY_INSTANCE = srv
        return srv


def _estimate_deepseek_flash_cost_usd(
    input_tokens: int, cache_tokens: int, output_tokens: int
) -> float:
    # Off-peak vs peak auto-check in UTC (weekends are 100% off-peak on DeepSeek API).
    now_utc = time.gmtime()
    is_weekend = now_utc.tm_wday >= 5
    in_peak_window = (not is_weekend) and (
        (1 <= now_utc.tm_hour < 4) or (6 <= now_utc.tm_hour < 10)
    )
    miss_rate = 0.30 if in_peak_window else 0.15
    hit_rate = 0.006 if in_peak_window else 0.003
    out_rate = 1.20 if in_peak_window else 0.60
    uncached = max(0, input_tokens - cache_tokens)
    return round(
        (uncached * miss_rate + cache_tokens * hit_rate + output_tokens * out_rate) / 1_000_000.0,
        6,
    )


class DshAgent(BaseInstalledAgent):
    """Harbor installed-agent adapter for dev-shell-harness (`dsh`)."""

    capabilities = AgentCapabilities(resume=True)

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self._trial_key = uuid.uuid4().hex
        self._relay: _RelayServer | None = None

    @staticmethod
    @override
    def name() -> str:
        return "dsh"

    @override
    def get_version_command(self) -> str | None:
        return "/installed-agent/dsh --version"

    @override
    def parse_version(self, stdout: str) -> str:
        text = stdout.strip()
        return text.split()[-1] if text.startswith(("plugsh ", "dsh ")) else text

    def _target_model_id(self) -> str:
        if self._parsed_model_name:
            return self._parsed_model_name
        if self.model_name:
            return self.model_name.split("/", 1)[-1]
        return os.environ.get("DSH_MODEL", "deepseek-flash")

    @override
    async def install(self, environment: BaseEnvironment) -> None:
        probe = await self.exec_as_root(
            environment,
            command=(
                'arch=$(uname -m); '
                'if [ -f /etc/alpine-release ] || (command -v ldd >/dev/null 2>&1 && ldd /bin/sh 2>&1 | grep -qi musl); '
                'then libc=musl; else libc=glibc; fi; '
                'printf "%s-%s" "$arch" "$libc"'
            ),
        )
        target = (probe.stdout or "").strip().lower()
        if "aarch64" in target or "arm64" in target:
            binary_name = "plugsh-linux-arm64-musl" if "musl" in target else "plugsh-linux-arm64"
        else:
            binary_name = "plugsh-linux-x64-musl" if "musl" in target else "plugsh-linux-x64"

        local_binary = DIST_DIR / binary_name
        if not local_binary.is_file():
            raise FileNotFoundError(f"Compiled Linux dsh binary not found: {local_binary}")

        await environment.upload_file(local_binary, "/installed-agent/dsh")
        await self.exec_as_root(environment, command="chmod 755 /installed-agent/dsh")

    @override
    async def configure(self, environment: BaseEnvironment) -> None:
        model_id = self._target_model_id()
        relay = _ensure_host_relay(model_id)
        self._relay = relay

        host_check = await self.exec_as_root(
            environment,
            command=(
                'if getent hosts host.docker.internal >/dev/null 2>&1; then '
                'printf "host.docker.internal"; '
                "else "
                "awk '$2 == \"00000000\" { g=$3; printf \"%d.%d.%d.%d\", "
                'strtonum("0x" substr(g,7,2)), strtonum("0x" substr(g,5,2)), '
                'strtonum("0x" substr(g,3,2)), strtonum("0x" substr(g,1,2)); exit }\' /proc/net/route; '
                "fi"
            ),
        )
        relay_host = (host_check.stdout or "").strip() or "host.docker.internal"
        base_url = f"http://{relay_host}:{relay.server_port}/trials/{self._trial_key}/v1"

        dsh_home = "/installed-agent/dsh-home"
        plugins_dir = f"{dsh_home}/plugins"
        await self.exec_as_root(environment, command=f"mkdir -p {plugins_dir}")

        configs: dict[str, Any] = {
            "openai-compat.json": {
                "endpoints": {
                    "tbench": {
                        "baseUrl": base_url,
                        "apiKeyEnv": "DSH_RELAY_TOKEN",
                        "discover": False,
                    }
                }
            },
            "router.json": {
                "models": [
                    {
                        "id": "tbench",
                        "provider": "openai-compat:tbench",
                        "model": model_id,
                        "caps": ["tools", "reasoning"],
                        "context": int(os.environ.get("DSH_CONTEXT", "131072")),
                    }
                ],
                "fallback": False,
            },
            "agent.json": {
                "maxSteps": int(os.environ.get("DSH_MAX_STEPS", "120")),
                "subAgentMaxSteps": 25,
                "subAgentReportMaxChars": 12000,
                "escalation": {"enabled": False, "afterStuck": 2, "prefer": ["reasoning"]},
            },
            "llm.json": {"retries": 2, "timeoutMs": 300000},
        }
        for filename, payload in configs.items():
            await self._upload_config_text(
                environment,
                content=json.dumps(payload, indent=2) + "\n",
                remote_path=f"{plugins_dir}/{filename}",
                filename=filename,
            )

        if environment.default_user is not None:
            owner = shlex.quote(str(environment.default_user))
            await self.exec_as_root(
                environment,
                command=f"chown -R {owner} {shlex.quote(dsh_home)}",
            )

    def _sync_metrics_to_context(self, context: AgentContext) -> None:
        if self._relay is None:
            return
        with self._relay.trials_lock:
            trial_metrics = self._relay.trials.get(self._trial_key)
        if trial_metrics is None:
            return
        snap = trial_metrics.snapshot()
        context.n_input_tokens = snap["input_tokens"]
        context.n_cache_tokens = snap["cache_tokens"]
        context.n_output_tokens = snap["output_tokens"]
        if "deepseek" in self._target_model_id().lower():
            context.cost_usd = _estimate_deepseek_flash_cost_usd(
                snap["input_tokens"], snap["cache_tokens"], snap["output_tokens"]
            )
        context.metadata = {
            **(context.metadata or {}),
            "requests": snap["requests"],
            "reasoning_tokens": snap["reasoning_tokens"],
            "relay_errors": snap["errors"][:5],
        }

    @override
    def populate_context_post_run(self, context: AgentContext) -> None:
        self._sync_metrics_to_context(context)

    @override
    @with_prompt_template
    async def run(
        self,
        instruction: str,
        environment: BaseEnvironment,
        context: AgentContext,
    ) -> None:
        if self._relay is None:
            await self.configure(environment)
        assert self._relay is not None

        instruction_path = f"/tmp/dsh-instruction-{uuid.uuid4().hex}.txt"
        await self._upload_config_text(
            environment,
            content=instruction,
            remote_path=instruction_path,
            filename="instruction.txt",
        )

        out_log = (self.environment_logs_dir / "dsh-output.txt").as_posix()
        sessions_dest = (self.environment_logs_dir / "dsh-sessions").as_posix()
        resume_flag = "--resume " if self._resume else ""

        env = {
            "PLUGSH_HOME": "/installed-agent/dsh-home",
            "DSH_RELAY_TOKEN": self._relay.relay_token,
            "NO_COLOR": "1",
            "TERM": "dumb",
        }

        try:
            await self.exec_as_agent(
                environment,
                command=(
                    f'PROMPT=$(cat {shlex.quote(instruction_path)}); '
                    f'rm -f {shlex.quote(instruction_path)}; '
                    f'/installed-agent/dsh --model=tbench --yes {resume_flag}--prompt="$PROMPT" '
                    f'> {shlex.quote(out_log)} 2>&1'
                ),
                env=env,
            )
        finally:
            self._sync_metrics_to_context(context)
            try:
                await environment.exec(
                    command=(
                        f"mkdir -p {shlex.quote(sessions_dest)} && "
                        f"cp -r /installed-agent/dsh-home/sessions/* {shlex.quote(sessions_dest)}/ 2>/dev/null || true"
                    ),
                    user="root",
                )
            except Exception:
                pass
