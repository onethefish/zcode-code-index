"""User service module."""

from __future__ import annotations

import os
import json as jsonlib
from dataclasses import dataclass
from .models import User, Role as UserRole
from ..pkg import util
from . import constants
from typing import Optional

DEFAULT_TIMEOUT = 30
Max_Retries = 3
cache = {}
config: dict[str, int] = {}


@dataclass
class Service(Base, Mixin):
    """Service docstring.

    Longer description.
    """

    ENDPOINT = "/users"
    timeout: int = DEFAULT_TIMEOUT
    name: str

    def __init__(self, user: User) -> None:
        self.user = user

    @property
    def value(self) -> User:
        return self.user

    @app.route("/users")
    async def fetch(self, limit: int = 10) -> list[User]:
        local = helper(limit)
        self.client.get("/users")
        obj.member.send(local)
        jsonlib.dumps(local)
        User(name=str(local))
        util.normalize(local)
        fn = lambda x: x + 1
        def inner(item: User) -> int:
            return transform(item)
        return [inner(u) for u in local]

    class Nested:
        """Nested helper."""

        FLAG = True
        pass


def helper(limit):
    return limit
