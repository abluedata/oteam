"""Data-only browser instructions. Fixed steps take no user-supplied targets."""

from typing import Literal, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator


class BrowserStep(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    kind: Literal["open", "login", "locate", "confirm", "activate", "bind", "menu", "wait"]
    value: str = Field(default="", max_length=100, pattern=r"^[\w ./，,（）\-]*$")

    @model_validator(mode="after")
    def validate_label(self) -> Self:
        if (self.kind in {"menu", "wait"}) != bool(self.value):
            raise ValueError("step_label")
        return self


class ShortcutDraft(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(min_length=1, max_length=100, pattern=r"^[^\x00-\x1f<>]+$")
    page_id: str = Field(min_length=1, max_length=64)
    steps: list[BrowserStep] = Field(min_length=1, max_length=32)

    def matches(self, resource: str) -> bool:
        required = mandatory_steps(bool(resource))
        return self.steps[: len(required)] == required and all(
            step.kind in {"menu", "wait"} for step in self.steps[len(required) :]
        )


def mandatory_steps(requires_confirmation: bool) -> list[BrowserStep]:
    steps = [BrowserStep(kind="open")]
    if requires_confirmation:
        steps.extend(
            [
                BrowserStep(kind="login"),
                BrowserStep(kind="locate"),
                BrowserStep(kind="confirm"),
                BrowserStep(kind="activate"),
                BrowserStep(kind="bind"),
            ]
        )
    return steps
