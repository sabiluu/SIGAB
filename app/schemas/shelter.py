"""Pydantic schemas untuk Shelter."""

from pydantic import BaseModel, Field, field_validator, model_validator
from datetime import datetime
from typing import Optional
from decimal import Decimal

class ShelterBase(BaseModel):
    name: str
    address: str
    latitude: Decimal
    longitude: Decimal
    capacity_total: int
    capacity_occupied: int
    is_active: bool = True
    contact_person: Optional[str] = None
    contact_phone: Optional[str] = None
    village_id: int

class ShelterUpdate(BaseModel):
    capacity_occupied: int

class ShelterFullUpdate(BaseModel):
    name: Optional[str] = None
    address: Optional[str] = None
    latitude: Optional[Decimal] = None
    longitude: Optional[Decimal] = None
    capacity_total: Optional[int] = Field(None, ge=1)
    capacity_occupied: Optional[int] = Field(None, ge=0)
    is_active: Optional[bool] = None
    contact_person: Optional[str] = None
    contact_phone: Optional[str] = None
    village_id: Optional[int] = None

    @field_validator("name", "address", "contact_person", "contact_phone")
    @classmethod
    def validate_non_empty_if_provided(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Kolom tidak boleh kosong.")
        return cleaned

    @model_validator(mode="after")
    def validate_capacity_bounds(self):
        if (
            self.capacity_total is not None
            and self.capacity_occupied is not None
            and self.capacity_occupied > self.capacity_total
        ):
            raise ValueError("Jumlah terisi tidak boleh melebihi kapasitas total.")
        return self

class ShelterCreate(ShelterBase):
    name: str = Field(..., min_length=1)
    address: str = Field(..., min_length=1)
    capacity_total: int = Field(..., ge=1)
    capacity_occupied: int = Field(..., ge=0)
    contact_person: str = Field(..., min_length=1)
    contact_phone: str = Field(..., min_length=8)

    @field_validator("name", "address", "contact_person", "contact_phone")
    @classmethod
    def validate_required_text(cls, v: str) -> str:
        cleaned = (v or "").strip()
        if not cleaned:
            raise ValueError("Semua kolom wajib diisi dan tidak boleh kosong.")
        return cleaned

    @model_validator(mode="after")
    def validate_capacity_bounds(self):
        if self.capacity_occupied > self.capacity_total:
            raise ValueError("Jumlah terisi tidak boleh melebihi kapasitas total.")
        return self

class ShelterResponse(ShelterBase):
    id: int
    created_at: datetime
    updated_at: datetime

    class Config:
        from_attributes = True


class NearbyAvailableShelterResponse(BaseModel):
    """Schema untuk endpoint filter posko terdekat yang masih tersedia kuotanya."""
    id: int
    name: str
    address: str
    village_id: int
    latitude: Decimal
    longitude: Decimal
    capacity_total: int
    capacity_occupied: int
    capacity_available: int
    occupancy_percent: float
    is_active: bool
    contact_person: Optional[str] = None
    contact_phone: Optional[str] = None
    distance_km: float
    distance_meters: float

    class Config:
        from_attributes = True
