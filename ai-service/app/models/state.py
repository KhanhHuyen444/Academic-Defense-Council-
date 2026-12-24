from typing import List, Literal, Optional
from pydantic import BaseModel, Field

ConditionType = Literal["A", "B", "C"]
AgentRole = Literal["RESEARCH_AGENT", "METHOD_AGENT", "CRITICAL_REVIEWER"]
StrategyType = Literal["OPENING", "CLARIFY", "PROBE", "MOVE_ON"]


class DomainContext(BaseModel):
    thesis_id: str
    field: str
    topic: str
    technologies: List[str] = Field(default_factory=list)
    methodology: str = ""
    key_objectives: List[str] = Field(default_factory=list)
    summary: str = ""


class TurnRecord(BaseModel):
    turn_id: str
    turn_index: int
    agent_role: AgentRole
    strategy: StrategyType
    raw_ai_question: str
    student_answer: Optional[str] = None


class SharedState(BaseModel):
    session_id: str
    thesis_id: str
    condition: ConditionType = "C"
    turn_index: int = 0
    current_topic: str = "research_problem"
    current_agent: AgentRole = "RESEARCH_AGENT"
    followups_on_current_topic: int = 0
    max_followups_per_topic: int = 3
    covered_topics: List[str] = Field(default_factory=list)
    unresolved_issues: List[str] = Field(default_factory=list)
    history: List[TurnRecord] = Field(default_factory=list)
    domain_context: Optional[DomainContext] = None
