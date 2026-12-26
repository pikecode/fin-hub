import json
from datetime import date
from decimal import Decimal
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.database import get_session
from app.models import SystemUpdateRecord, User, UserRole
from app.modules.auth.router import require_roles, audit_actor
from app.modules.audit.service import write_audit_log
from app.schemas import ApiEnvelope

router = APIRouter(prefix="/system-updates", tags=["system-updates"])
admin = require_roles(UserRole.ADMIN)


class UpdateInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    date: date
    title: str = Field(min_length=1, max_length=240)
    category: Literal["新增功能", "功能优化", "bug修改"]
    version: str = Field(min_length=1, max_length=200)
    scopes: list[Literal["网页后台", "微信小程序", "服务端", "文档与运维"]] = Field(min_length=1, max_length=4)
    content: str = Field(min_length=1, max_length=100000)
    release_status: str = Field(min_length=1, max_length=200)
    effort_hours: Decimal | None = Field(default=None, ge=0, le=999999, decimal_places=2)
    effort_kind: Literal["未记录", "实际记录", "预估", "人工维护"] = "未记录"

    @model_validator(mode="after")
    def check_effort(self):
        if (self.effort_hours is None) != (self.effort_kind == "未记录"):
            raise ValueError("填写耗时时须选择耗时性质，未记录时须留空")
        return self


def serialize(row):
    return {"id": row.id, "date": row.date.isoformat(), "title": row.title,
            "category": row.category, "version": row.version, "scopes": json.loads(row.scopes_json),
            "content": row.content, "release_status": row.release_status,
            "effort_hours": str(row.effort_hours) if row.effort_hours is not None else None,
            "effort_kind": row.effort_kind, "source_label": row.source_label,
            "updated_at": row.updated_at.isoformat()}


def apply(row, payload):
    values = payload.model_dump(exclude={"scopes"})
    for key, value in values.items():
        setattr(row, key, value)
    row.scopes_json = json.dumps(sorted(set(payload.scopes)), ensure_ascii=False)


@router.get("")
def list_updates(session: Session = Depends(get_session), user: User = Depends(admin)):
    rows = session.scalars(select(SystemUpdateRecord).order_by(SystemUpdateRecord.date.desc(), SystemUpdateRecord.created_at.desc(), SystemUpdateRecord.id)).all()
    return ApiEnvelope(data=[serialize(row) for row in rows])


@router.post("")
def create_update(payload: UpdateInput, session: Session = Depends(get_session), user: User = Depends(admin)):
    row = SystemUpdateRecord()
    apply(row, payload)
    session.add(row)
    session.flush()
    write_audit_log(session, actor=audit_actor(user), action="system_update.create",
                    resource_type="system_update", resource_id=row.id, summary=row.title,
                    metadata={"after": serialize(row)})
    session.commit()
    return ApiEnvelope(data=serialize(row))


def get_row(session, id):
    row = session.get(SystemUpdateRecord, id)
    if row is None:
        raise HTTPException(404, "更新记录不存在")
    return row


@router.patch("/{id}")
def update_record(id: str, payload: UpdateInput, session: Session = Depends(get_session), user: User = Depends(admin)):
    row = get_row(session, id)
    before = serialize(row)
    apply(row, payload)
    session.flush()
    write_audit_log(session, actor=audit_actor(user), action="system_update.update",
                    resource_type="system_update", resource_id=row.id, summary=row.title,
                    metadata={"before": before, "after": serialize(row)})
    session.commit()
    return ApiEnvelope(data=serialize(row))


@router.delete("/{id}")
def delete_record(id: str, session: Session = Depends(get_session), user: User = Depends(admin)):
    row = get_row(session, id)
    write_audit_log(session, actor=audit_actor(user), action="system_update.delete",
                    resource_type="system_update", resource_id=row.id, summary=row.title,
                    metadata={"before": serialize(row)})
    session.delete(row)
    session.commit()
    return ApiEnvelope(data={"ok": True})
