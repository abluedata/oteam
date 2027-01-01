"""Pydantic request schemas for the Intelligent Organization (ai-team) HTTP API."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

from octop.infra.bot_groups.task_origin import TaskOrigin


class ThreadVisibilityPatch(BaseModel):
    visibility: Literal["private", "public"]
    project_id: str = Field(default="default", min_length=1, max_length=120)
    team_id: str | None = Field(default=None, max_length=120)


class AiTeamRoleEngineSpecInput(BaseModel):
    mode: Literal["inherit", "external", "model"] = "inherit"
    runner: str = Field(default="", max_length=60)
    model: str = Field(default="", max_length=200)
    thought_level: str = Field(default="", max_length=60)


class AiTeamRoleEngineUpdateInput(AiTeamRoleEngineSpecInput):
    team_id: str | None = Field(default=None, max_length=120)


class CreateTaskInput(BaseModel):
    chat_source: TaskOrigin | None = None
    name: str = Field(default="", max_length=200)
    project_id: str = Field(default="default", min_length=1, max_length=120)
    goal: str = Field(default="", max_length=4000)
    input_doc_name: str = Field(default="任务输入资料.md", max_length=200)
    input_content: str = Field(default="", max_length=60000)
    acceptance_criteria: str = Field(default="", max_length=4000)
    approver_user_id: int | None = Field(default=None, ge=1)
    team_id: str | None = Field(default=None, max_length=120)
    sop_template_id: str | None = None
    sop_version_id: str | None = None
    member_agent_ids: list[str] | None = Field(default=None, max_length=16)
    role_engines: dict[str, AiTeamRoleEngineSpecInput] | None = None
    code_source_id: str | None = Field(default=None, max_length=120)
    code_branch: str = Field(default="", max_length=160)
    code_subdirectory: str = Field(default="", max_length=240)


class CodeSourceCreateInput(BaseModel):
    name: str = Field(default="", max_length=80)
    source_type: Literal["git", "local_dir", "server_dir"] = "git"
    location: str = Field(min_length=1, max_length=500)
    default_branch: str = Field(default="", max_length=160)
    subdirectory: str = Field(default="", max_length=240)
    credential: str = Field(default="", max_length=500)
    project_id: str = Field(default="default", max_length=120)
    team_id: str | None = Field(default=None, max_length=120)


class CodeSourceUpdateInput(BaseModel):
    name: str | None = Field(default=None, max_length=80)
    location: str | None = Field(default=None, max_length=500)
    default_branch: str | None = Field(default=None, max_length=160)
    subdirectory: str | None = Field(default=None, max_length=240)
    credential: str | None = Field(default=None, max_length=500)
    clear_credential: bool = False
    project_id: str | None = Field(default=None, max_length=120)


class CodeSourceProbeInput(BaseModel):
    source_id: str | None = Field(default=None, max_length=120)
    source_type: Literal["git", "local_dir", "server_dir"] = "git"
    location: str = Field(default="", max_length=500)
    subdirectory: str = Field(default="", max_length=240)
    credential: str = Field(default="", max_length=500)


class TaskCodeBindingInput(BaseModel):
    code_source_id: str | None = Field(default=None, max_length=120)
    code_branch: str = Field(default="", max_length=160)
    code_subdirectory: str = Field(default="", max_length=240)


class TaskSettingsPatchInput(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    project_id: str | None = Field(default=None, min_length=1, max_length=120)
    member_agent_ids: list[str] | None = Field(default=None, max_length=16)
    role_engines: dict[str, AiTeamRoleEngineSpecInput] | None = None


class TaskMessageInput(BaseModel):
    text: str = Field(default="", max_length=8000)
    mode: Literal["revise", "ask"] = "revise"
    version: int | None = Field(default=None, ge=1)
    attachment_name: str | None = None
    attachment_content: str | None = None


class TaskQuestionInput(BaseModel):
    text: str = Field(default="", max_length=8000)
    version: int | None = Field(default=None, ge=1)
    attachment_name: str | None = None
    attachment_content: str | None = None


class AttachCitationInput(BaseModel):
    msg_pk: int = Field(ge=1)


class ConfirmRequirementInput(BaseModel):
    thread_id: str = Field(min_length=1)
    msg_pk: int = Field(ge=1)
    title: str = Field(min_length=1, max_length=200)
    statement: str = Field(min_length=1, max_length=4000)
    project_id: str = Field(default="default", min_length=1, max_length=120)
    req_id: str | None = None
    team_id: str | None = Field(default=None, max_length=120)


class RequirementUpdateInput(BaseModel):
    title: str | None = Field(default=None, max_length=200)
    statement: str | None = Field(default=None, max_length=4000)
    revoke: bool = False
    enable: bool = False


class DeliverableRejectInput(BaseModel):
    comment: str = Field(min_length=1, max_length=4000)


class DeliverableCreateInput(BaseModel):
    title: str = Field(min_length=1, max_length=300)
    content_md: str = Field(min_length=1)
    page_summary: str = ""
    input_doc_name: str = "任务输入资料.md"


class ExperiencePublishInput(BaseModel):
    title: str | None = None
    applicable_when: str | None = None
    not_applicable_when: str | None = None
    action_steps: str | None = None


class LlmConfigInput(BaseModel):
    provider_name: str = Field(default="DeepSeek / OpenAI 兼容", max_length=120)
    base_url: str = Field(default="https://api.deepseek.com/v1", max_length=500)
    model: str = Field(default="deepseek-chat", max_length=120)
    api_key: str | None = None
    enabled: bool = True


class TaskArchiveInput(BaseModel):
    archived: bool = True


class DeliverableApproveInput(BaseModel):
    confirmed_high_risk: bool = False


class CollaboratorInput(BaseModel):
    action: Literal["add", "remove", "confirm"]
    user_id: int | None = Field(default=None, ge=1)
    focus: str | None = Field(default=None, max_length=4000)


class ApproverInput(BaseModel):
    approver_user_id: int = Field(ge=1)


class ConflictDecisionInput(BaseModel):
    chosen_option: str = Field(min_length=1, max_length=4000)


class RequirementReferenceInput(BaseModel):
    req_id: str = Field(min_length=1, max_length=200)


class RequirementActionInput(RequirementReferenceInput):
    action: Literal["attach", "detach"]


class HumanRequestInput(BaseModel):
    group_id: str = Field(min_length=1, max_length=200)
    target_user_id: int = Field(ge=1)
    question: str = Field(min_length=1, max_length=4000)
    context: str = Field(default="", max_length=4000)
    options: list[str] = Field(default_factory=list, max_length=12)


class HumanReplyInput(BaseModel):
    answer: str = Field(min_length=1, max_length=4000)
    save_as_rule: bool = True


class PromoteRuleInput(BaseModel):
    title: str | None = Field(default=None, max_length=200)
    statement: str = Field(min_length=1, max_length=4000)
    thread_id: str | None = None
    msg_pk: int | None = Field(default=None, ge=1)
    project_id: str | None = Field(default=None, max_length=120)
    team_id: str | None = Field(default=None, max_length=120)


class DirectExperienceInput(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    statement: str = Field(min_length=1, max_length=4000)
    project_id: str | None = Field(default=None, max_length=120)
    source_group_id: str | None = None
    team_id: str | None = Field(default=None, max_length=120)


class TeamMemberDutiesInput(BaseModel):
    role_title: str = Field(max_length=120)
    responsibility: str = Field(max_length=4000)


class PresetRoleUpdateInput(BaseModel):
    name: str | None = Field(default=None, max_length=120)
    description: str | None = Field(default=None, max_length=500)
    system_prompt: str | None = Field(default=None, max_length=8000)
    default_model: str | None = Field(default=None, max_length=200)
    team_id: str | None = Field(default=None, max_length=120)


__all__ = [
    "AiTeamRoleEngineSpecInput",
    "AiTeamRoleEngineUpdateInput",
    "ApproverInput",
    "AttachCitationInput",
    "CodeSourceCreateInput",
    "CodeSourceProbeInput",
    "CodeSourceUpdateInput",
    "CollaboratorInput",
    "ConfirmRequirementInput",
    "ConflictDecisionInput",
    "CreateTaskInput",
    "DeliverableApproveInput",
    "DeliverableCreateInput",
    "DeliverableRejectInput",
    "DirectExperienceInput",
    "ExperiencePublishInput",
    "HumanReplyInput",
    "HumanRequestInput",
    "LlmConfigInput",
    "PresetRoleUpdateInput",
    "PromoteRuleInput",
    "RequirementActionInput",
    "RequirementReferenceInput",
    "RequirementUpdateInput",
    "TaskArchiveInput",
    "TaskCodeBindingInput",
    "TaskMessageInput",
    "TaskQuestionInput",
    "TaskSettingsPatchInput",
    "TeamMemberDutiesInput",
    "ThreadVisibilityPatch",
]
