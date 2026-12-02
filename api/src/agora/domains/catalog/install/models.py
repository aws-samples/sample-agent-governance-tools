"""설치 명령 데이터 모델 — tool × asset_type × os 매트릭스의 출력."""
from __future__ import annotations

from dataclasses import dataclass
from enum import Enum


class OS(str, Enum):
    MACOS = "macos"
    LINUX = "linux"
    WINDOWS = "windows"


class Shell(str, Enum):
    BASH = "bash"
    POWERSHELL = "powershell"


@dataclass(frozen=True)
class InstallInstruction:
    tool_id: str
    asset_type: str
    os: str
    command_shell: Shell
    kind: str                       # "shell" | "config"
    target_path: str
    note: str
    command: str | None = None
    config_snippet: dict | None = None

    def __post_init__(self) -> None:
        if not isinstance(self.command_shell, Shell):
            raise TypeError("command_shell must be a Shell, not an execution flag")

    @property
    def shell(self) -> str:
        """Stable API wire value; this model never executes a shell."""
        return self.command_shell.value
