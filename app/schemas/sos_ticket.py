"""Pydantic schemas untuk SOS Ticket."""

from pydantic import BaseModel, Field, field_validator
from datetime import datetime
from typing import Optional, Literal
from decimal import Decimal

SOSTicketStatus = Literal[
    "submitted", "verified", "rejected", "dispatched", "on_route", "arrived", "completed"
]

class SOSTicketCreate(BaseModel):
    reporter_id: Optional[int] = None
    village_id: int
    gps_latitude: Decimal
    gps_longitude: Decimal
    gps_address: Optional[str] = None
    family_count: int = Field(1, ge=1, le=100, description="Jumlah anggota keluarga (minimal 1)")
    has_elderly: bool = False
    has_toddler: bool = False
    has_disability: bool = False
    has_pregnant: bool = False
    elderly_count: int = Field(0, ge=0, le=50)
    toddler_count: int = Field(0, ge=0, le=50)
    disability_count: int = Field(0, ge=0, le=50)
    pregnant_count: int = Field(0, ge=0, le=50)
    photo_url: Optional[str] = None
    is_simulation: bool = False

class SOSTicketUpdate(BaseModel):
    status: SOSTicketStatus
    priority_score: Optional[int] = Field(None, ge=0)
    assigned_admin_id: Optional[int] = None
    assigned_unit: Optional[str] = None
    rejection_reason: Optional[str] = None
    shelter_destination_id: Optional[int] = None

class SOSTicketResponse(BaseModel):
    id: int
    ticket_number: str
    reporter_id: int
    village_id: int
    gps_latitude: Decimal
    gps_longitude: Decimal
    gps_address: Optional[str]
    family_count: int
    has_elderly: bool
    has_toddler: bool
    has_disability: bool
    has_pregnant: bool
    elderly_count: int = 0
    toddler_count: int = 0
    disability_count: int = 0
    pregnant_count: int = 0
    photo_url: Optional[str]
    is_simulation: bool = False
    status: str

    @field_validator("is_simulation", mode="before")
    @classmethod
    def coerce_is_simulation(cls, v):
        return bool(v) if v is not None else False

    @field_validator("elderly_count", "toddler_count", "disability_count", "pregnant_count", mode="before")
    @classmethod
    def coerce_vulnerable_counts(cls, v):
        return int(v) if v is not None else 0
    priority_score: int
    assigned_admin_id: Optional[int]
    assigned_unit: Optional[str]
    rejection_reason: Optional[str]
    shelter_destination_id: Optional[int] = None
    submitted_at: datetime
    updated_at: datetime
    reporter_name: Optional[str] = None
    village_name: Optional[str] = None

    class Config:
        from_attributes = True
