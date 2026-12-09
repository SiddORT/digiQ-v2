import uuid
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from sqlalchemy.orm import Session

from app.config import settings
from app.database import get_db
from app.dependencies import AuthContext, require_permission
from app.schemas import ActionMessageResponse, SessionListResponse
from app.security import is_secure_request
from app.services.session_service import list_user_sessions, revoke_session

router = APIRouter(prefix="/sessions", tags=["sessions"])


@router.get("", response_model=SessionListResponse)
def list_sessions(
    status: str | None = Query(default=None, pattern="^(all|active|revoked|expired)$"),
    ctx: AuthContext = Depends(require_permission("sessions", "view")),
    db: Session = Depends(get_db),
) -> SessionListResponse:
    return list_user_sessions(
        db,
        user_id=ctx.user.id,
        current_session_id=ctx.session.id,
        status_filter=status,
    )


@router.delete("/{session_id}", response_model=ActionMessageResponse)
def revoke_selected_session(
    session_id: str,
    request: Request,
    response: Response,
    ctx: AuthContext = Depends(require_permission("sessions", "status")),
    db: Session = Depends(get_db),
) -> ActionMessageResponse:
    try:
        parsed_id = uuid.UUID(session_id)
    except ValueError as exc:
        raise HTTPException(
            status_code=404,
            detail={"error": "Session not found.", "code": "SESSION_NOT_FOUND"},
        ) from exc

    revoked = revoke_session(
        db,
        user_id=ctx.user.id,
        session_id=parsed_id,
        metadata=ctx.metadata,
        audit_action="LOGOUT" if parsed_id == ctx.session.id else "SESSION_REVOKED",
    )
    if revoked is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Session not found.", "code": "SESSION_NOT_FOUND"},
        )

    if parsed_id == ctx.session.id:
        secure = is_secure_request(request)
        response.delete_cookie(
            key=settings.session_cookie_name,
            path="/",
            httponly=True,
            secure=secure,
            samesite="lax",
        )
        response.delete_cookie(
            key=settings.csrf_cookie_name,
            path="/",
            httponly=False,
            secure=secure,
            samesite="lax",
        )

    return ActionMessageResponse(
        message="Session revoked successfully.",
        revokedCount=1,
        revokedSessionId=str(revoked.id),
    )
