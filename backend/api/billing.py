"""
AIVE — User Profile, Generation Accounting, and Billing Router
Handles 10 free generations tracking, ₹29/month autopay subscription management, and quota checks.
"""

import logging
from typing import Optional, Dict, Any
from fastapi import APIRouter, HTTPException, Query, status
from pydantic import BaseModel

from backend.db import (
    get_user_stats,
    record_generation,
    create_subscription,
    cancel_subscription,
    FREE_GENERATION_LIMIT,
    PRO_PLAN_PRICE_INR,
)

logger = logging.getLogger("billing")

billing_router = APIRouter(prefix="/api", tags=["billing"])


class GenerationRecordRequest(BaseModel):
    sub: str
    video_name: Optional[str] = ""
    mode: Optional[str] = "browser_webgpu"
    resolution: Optional[str] = "original"


class SubscribeRequest(BaseModel):
    sub: str
    plan: Optional[str] = "monthly_unlimited_29"
    payment_method: Optional[str] = "upi_autopay"


class CancelSubscriptionRequest(BaseModel):
    sub: str


@billing_router.get("/user/profile")
async def get_profile(sub: str = Query(..., description="Google user sub ID")):
    """Retrieve user generation counts, quota limits, and subscription status."""
    return get_user_stats(sub)


@billing_router.post("/user/record-generation")
async def track_generation(body: GenerationRecordRequest):
    """
    Record a video enhancement generation.
    Checks that the user hasn't exceeded the 10 free generations limit unless subscribed.
    """
    result = record_generation(
        sub=body.sub,
        video_name=body.video_name or "",
        mode=body.mode or "browser_webgpu",
        resolution=body.resolution or "original",
    )

    if result.get("limit_reached"):
        raise HTTPException(
            status_code=status.HTTP_402_PAYMENT_REQUIRED,
            detail={
                "message": result["message"],
                "limit_reached": True,
                "stats": result["stats"],
                "upgrade_plan": {
                    "price_inr": PRO_PLAN_PRICE_INR,
                    "cycle": "monthly_autopay",
                    "plan": "monthly_unlimited_29",
                },
            },
        )

    return result


@billing_router.post("/billing/subscribe")
async def subscribe(body: SubscribeRequest):
    """
    Activate ₹29/month Pro Unlimited subscription with recurring monthly autopay.
    """
    res = create_subscription(sub=body.sub, plan=body.plan or "monthly_unlimited_29")
    logger.info(f"User {body.sub} activated Pro Unlimited Autopay subscription.")
    return res


@billing_router.post("/billing/cancel")
async def cancel(body: CancelSubscriptionRequest):
    """
    Cancel recurring monthly autopay subscription.
    """
    res = cancel_subscription(sub=body.sub)
    logger.info(f"User {body.sub} cancelled Pro Unlimited subscription.")
    return res


@billing_router.get("/billing/pricing")
async def get_pricing():
    """Return public pricing tiers and autopay subscription information."""
    return {
        "currency": "INR",
        "symbol": "₹",
        "free_tier": {
            "name": "Free Starter",
            "price_inr": 0,
            "generations_limit": FREE_GENERATION_LIMIT,
            "features": [
                "10 Free video enhancements",
                "Up to 1080p output",
                "Smart Clean AI watermark removal",
                "100% private in-browser WebGPU processing",
                "No credit card required",
            ],
        },
        "pro_tier": {
            "name": "Pro Unlimited",
            "price_inr": PRO_PLAN_PRICE_INR,
            "billing_cycle": "Monthly Recurring Autopay",
            "features": [
                "Unlimited video enhancements & exports",
                "4K UHD upscaling & HDR10 conversion",
                "Precision Smart Clean & optical-flow inpainting",
                "Zero server video uploads (100% client-side privacy)",
                "Priority browser WebGPU processing speed",
                "Cancel anytime with 1 click",
            ],
            "autopay_terms": "₹29 will be auto-debited each month. You can cancel autopay at any time directly from your account menu with zero questions asked.",
        },
    }
