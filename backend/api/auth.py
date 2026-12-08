"""
AIVE — Google OAuth Token Verification
Stateless: verifies a Google ID token and returns the user profile.
The frontend stores the session in localStorage; no server-side session needed.
"""

import logging
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from backend.config import GOOGLE_CLIENT_ID

logger = logging.getLogger("auth")

auth_router = APIRouter(prefix="/api/auth", tags=["auth"])


class GoogleTokenRequest(BaseModel):
    credential: str  # Google ID token from Google Identity Services


class AuthUser(BaseModel):
    sub: str        # Google user ID (stable, unique)
    email: str
    name: str
    picture: str    # Profile photo URL
    generations_count: int = 0
    is_subscribed: bool = False
    free_generations_left: int = 10
    can_generate: bool = True


@auth_router.post("/google", response_model=AuthUser)
async def verify_google_token(body: GoogleTokenRequest) -> AuthUser:
    # If dev_mode or demo email is passed (for local testing/staging without GSI keys)
    if body.credential == "dev_mode" or body.credential.startswith("demo:"):
        from backend.db import upsert_user
        email = body.credential.replace("demo:", "") if body.credential.startswith("demo:") else "creator@aivideoenhancer.in"
        name = email.split("@")[0].title() or "Demo Creator"
        sub = f"user_{abs(hash(email)) % 10000000}"
        stats = upsert_user(sub=sub, email=email, name=name, picture="")
        return AuthUser(
            sub=stats["sub"],
            email=stats["email"],
            name=stats["name"],
            picture=stats["picture"],
            generations_count=stats["generations_count"],
            is_subscribed=stats["is_subscribed"],
            free_generations_left=stats["free_generations_left"],
            can_generate=stats["can_generate"],
        )

    if not GOOGLE_CLIENT_ID:
        logger.error("GOOGLE_CLIENT_ID is not configured. Set it in your .env file.")
        raise HTTPException(
            status_code=503,
            detail="Google authentication is not configured on this server. Set GOOGLE_CLIENT_ID in .env",
        )

    try:
        from google.oauth2 import id_token
        from google.auth.transport import requests as google_requests

        request = google_requests.Request()
        id_info = id_token.verify_oauth2_token(
            body.credential,
            request,
            GOOGLE_CLIENT_ID,
            clock_skew_in_seconds=10,
        )
    except ValueError as e:
        logger.warning(f"Google ID token verification failed: {e}")
        raise HTTPException(status_code=401, detail=f"Invalid Google token: {e}")
    except Exception as e:
        logger.error(f"Unexpected error verifying Google token: {e}")
        raise HTTPException(status_code=500, detail="Token verification error")

    from backend.db import upsert_user
    stats = upsert_user(
        sub=id_info["sub"],
        email=id_info.get("email", ""),
        name=id_info.get("name", ""),
        picture=id_info.get("picture", ""),
    )

    return AuthUser(
        sub=stats["sub"],
        email=stats["email"],
        name=stats["name"],
        picture=stats["picture"],
        generations_count=stats["generations_count"],
        is_subscribed=stats["is_subscribed"],
        free_generations_left=stats["free_generations_left"],
        can_generate=stats["can_generate"],
    )


@auth_router.get("/status")
async def auth_status() -> dict:
    """Check if Google auth is configured on this server."""
    return {
        "google_auth_configured": bool(GOOGLE_CLIENT_ID),
        "client_id_hint": (GOOGLE_CLIENT_ID[:12] + "...") if GOOGLE_CLIENT_ID else None,
    }

