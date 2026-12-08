"""
AIVE — Production SQLite Database Module
Manages user profiles, generation tracking (10 free generations), and ₹29/month autopay subscriptions.
"""

import os
import sqlite3
import logging
from datetime import datetime
from pathlib import Path
from typing import Dict, Any, Optional

logger = logging.getLogger("db")

DB_DIR = Path(__file__).resolve().parent / "data"
DB_PATH = DB_DIR / "aive.db"

FREE_GENERATION_LIMIT = 10
PRO_PLAN_PRICE_INR = 29


def get_connection() -> sqlite3.Connection:
    """Return a connection with WAL mode enabled for concurrent reads."""
    DB_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB_PATH), timeout=15.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    return conn


def init_db():
    """Initialize database tables and indexes."""
    with get_connection() as conn:
        conn.executescript("""
        CREATE TABLE IF NOT EXISTS users (
            sub TEXT PRIMARY KEY,
            email TEXT NOT NULL,
            name TEXT NOT NULL,
            picture TEXT DEFAULT '',
            generations_count INTEGER NOT NULL DEFAULT 0,
            is_subscribed INTEGER NOT NULL DEFAULT 0,
            subscription_plan TEXT DEFAULT 'free',
            subscription_id TEXT DEFAULT '',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS generations (
            id TEXT PRIMARY KEY,
            user_sub TEXT NOT NULL,
            video_name TEXT DEFAULT '',
            mode TEXT DEFAULT 'auto',
            resolution TEXT DEFAULT 'original',
            created_at TEXT NOT NULL,
            FOREIGN KEY (user_sub) REFERENCES users (sub) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS subscriptions (
            id TEXT PRIMARY KEY,
            user_sub TEXT NOT NULL,
            plan TEXT NOT NULL DEFAULT 'monthly_unlimited_29',
            amount_inr INTEGER NOT NULL DEFAULT 29,
            billing_cycle TEXT NOT NULL DEFAULT 'monthly_autopay',
            status TEXT NOT NULL DEFAULT 'active',
            autopay_enabled INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL,
            next_billing_date TEXT NOT NULL,
            FOREIGN KEY (user_sub) REFERENCES users (sub) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
        CREATE INDEX IF NOT EXISTS idx_generations_user ON generations(user_sub);
        CREATE INDEX IF NOT EXISTS idx_subscriptions_user ON subscriptions(user_sub);
        """)
    logger.info(f"AIVE Database initialized at {DB_PATH}")


def upsert_user(sub: str, email: str, name: str, picture: str = "") -> Dict[str, Any]:
    """Create or update a user upon Google authentication."""
    now = datetime.now().isoformat()
    with get_connection() as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT * FROM users WHERE sub = ?", (sub,))
        existing = cursor.fetchone()

        if existing:
            cursor.execute("""
                UPDATE users
                SET email = ?, name = ?, picture = ?, updated_at = ?
                WHERE sub = ?
            """, (email, name, picture, now, sub))
        else:
            cursor.execute("""
                INSERT INTO users (sub, email, name, picture, generations_count, is_subscribed, subscription_plan, created_at, updated_at)
                VALUES (?, ?, ?, ?, 0, 0, 'free', ?, ?)
            """, (sub, email, name, picture, now, now))
        conn.commit()

    return get_user_stats(sub)


import datetime as dt

IST_TIMEZONE = dt.timezone(dt.timedelta(hours=5, minutes=30))


def get_daily_reset_start_iso() -> str:
    """
    Returns the ISO timestamp of the most recent 5:00 AM IST reset window.
    If current time is before 5:00 AM IST, the reset occurred yesterday at 5:00 AM IST.
    Otherwise, the reset occurred today at 5:00 AM IST.
    """
    now_ist = dt.datetime.now(IST_TIMEZONE)
    if now_ist.hour < 5:
        reset_time = (now_ist - dt.timedelta(days=1)).replace(hour=5, minute=0, second=0, microsecond=0)
    else:
        reset_time = now_ist.replace(hour=5, minute=0, second=0, microsecond=0)
    return reset_time.strftime("%Y-%m-%dT%H:%M:%S")


def get_user_stats(sub: str) -> Dict[str, Any]:
    """Retrieve user profile, generation count, and subscription status with daily 5:00 AM IST reset."""
    with get_connection() as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT * FROM users WHERE sub = ?", (sub,))
        user = cursor.fetchone()

        if not user:
            # If user not found yet, return a default free tier template
            return {
                "sub": sub,
                "email": "",
                "name": "Guest",
                "picture": "",
                "generations_count": 0,
                "daily_generations_count": 0,
                "free_limit": FREE_GENERATION_LIMIT,
                "free_generations_left": FREE_GENERATION_LIMIT,
                "is_subscribed": False,
                "subscription_plan": "free",
                "can_generate": True,
                "reset_time_ist": "5:00 AM IST daily",
            }

        total_count = int(user["generations_count"])
        is_sub = bool(user["is_subscribed"])

        # Count generations within the current daily quota window (since 5:00 AM IST)
        reset_start_iso = get_daily_reset_start_iso()
        cursor.execute(
            "SELECT COUNT(*) FROM generations WHERE user_sub = ? AND created_at >= ?",
            (sub, reset_start_iso)
        )
        daily_count_row = cursor.fetchone()
        daily_count = int(daily_count_row[0]) if daily_count_row else 0

        free_left = max(0, FREE_GENERATION_LIMIT - daily_count)
        can_generate = is_sub or (daily_count < FREE_GENERATION_LIMIT)

        return {
            "sub": user["sub"],
            "email": user["email"],
            "name": user["name"],
            "picture": user["picture"],
            "generations_count": total_count,
            "daily_generations_count": daily_count,
            "free_limit": FREE_GENERATION_LIMIT,
            "free_generations_left": free_left,
            "is_subscribed": is_sub,
            "subscription_plan": user["subscription_plan"],
            "can_generate": can_generate,
            "reset_time_ist": "5:00 AM IST daily",
        }


def record_generation(sub: str, video_name: str = "", mode: str = "auto", resolution: str = "original") -> Dict[str, Any]:
    """
    Record a video generation for a user.
    Enforces the 10 free generations per day limit (resets 5:00 AM IST) unless subscribed to Pro Unlimited.
    """
    stats = get_user_stats(sub)

    # Check eligibility
    if not stats["can_generate"]:
        return {
            "success": False,
            "limit_reached": True,
            "message": "Daily free generation limit reached (10/10). Resets at 5:00 AM IST. Upgrade to Pro Unlimited for ₹29/month.",
            "stats": stats,
        }

    import uuid
    now = datetime.now().isoformat()
    gen_id = f"gen_{uuid.uuid4().hex[:16]}"

    with get_connection() as conn:
        conn.execute("""
            INSERT INTO generations (id, user_sub, video_name, mode, resolution, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
        """, (gen_id, sub, video_name, mode, resolution, now))

        conn.execute("""
            UPDATE users
            SET generations_count = generations_count + 1, updated_at = ?
            WHERE sub = ?
        """, (now, sub))
        conn.commit()

    updated_stats = get_user_stats(sub)
    return {
        "success": True,
        "limit_reached": False,
        "generation_id": gen_id,
        "stats": updated_stats,
    }


def create_subscription(sub: str, plan: str = "monthly_unlimited_29") -> Dict[str, Any]:
    """Activate ₹29/month autopay subscription for a user."""
    now = datetime.now()
    sub_id = f"sub_{int(now.timestamp())}"
    # Next billing date: 30 days from now
    import datetime as dt
    next_billing = (now + dt.timedelta(days=30)).isoformat()

    with get_connection() as conn:
        conn.execute("""
            INSERT INTO subscriptions (id, user_sub, plan, amount_inr, billing_cycle, status, autopay_enabled, created_at, next_billing_date)
            VALUES (?, ?, ?, ?, 'monthly_autopay', 'active', 1, ?, ?)
        """, (sub_id, sub, plan, PRO_PLAN_PRICE_INR, now.isoformat(), next_billing))

        conn.execute("""
            UPDATE users
            SET is_subscribed = 1, subscription_plan = ?, subscription_id = ?, updated_at = ?
            WHERE sub = ?
        """, (plan, sub_id, now.isoformat(), sub))
        conn.commit()

    return {
        "success": True,
        "subscription_id": sub_id,
        "plan": plan,
        "amount_inr": PRO_PLAN_PRICE_INR,
        "billing_cycle": "monthly_autopay",
        "status": "active",
        "next_billing_date": next_billing,
        "stats": get_user_stats(sub),
    }


def cancel_subscription(sub: str) -> Dict[str, Any]:
    """Cancel active subscription and revert user to free tier."""
    now = datetime.now().isoformat()
    with get_connection() as conn:
        conn.execute("""
            UPDATE subscriptions
            SET status = 'cancelled', autopay_enabled = 0
            WHERE user_sub = ? AND status = 'active'
        """, (sub,))

        conn.execute("""
            UPDATE users
            SET is_subscribed = 0, subscription_plan = 'free', updated_at = ?
            WHERE sub = ?
        """, (now, sub))
        conn.commit()

    return {
        "success": True,
        "message": "Subscription cancelled successfully.",
        "stats": get_user_stats(sub),
    }


# Auto-initialize DB on import
init_db()
