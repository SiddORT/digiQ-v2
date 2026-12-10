"""
Idempotent seed script for standard doctor specializations in DigiQ.

Usage:
  python3 -m app.cli.seed_specializations
"""

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.database import SessionLocal
from app.models import DoctorSpecialization

STANDARD_SPECIALIZATIONS: list[tuple[str, str]] = [
    ("Dermatology", "Skin, hair, nail, and cosmetic dermatology care."),
    ("General Medicine", "Primary adult healthcare, diagnosis, and chronic disease management."),
    ("Cardiology", "Heart and cardiovascular system diagnosis and treatment."),
    ("Pediatrics", "Medical care for infants, children, and adolescents."),
    ("Orthopedics", "Bones, joints, ligaments, tendons, and musculoskeletal care."),
    ("Gynecology & Obstetrics", "Women's reproductive health, prenatal care, and childbirth."),
    ("Ophthalmology", "Eye care, vision disorders, and ocular surgery."),
    ("ENT", "Ear, nose, throat, and head & neck conditions."),
    ("Neurology", "Brain, spinal cord, and nervous system disorders."),
    ("Psychiatry", "Mental health, behavioral disorders, and psychiatric care."),
    ("Dentistry", "Oral health, dental procedures, and preventive dentistry."),
    ("Gastroenterology", "Digestive tract, liver, and gastrointestinal conditions."),
    ("Pulmonology", "Respiratory system, lungs, and breathing disorders."),
    ("Endocrinology", "Hormonal, thyroid, metabolic, and diabetes care."),
    ("Urology", "Urinary tract and male reproductive system care."),
    ("Oncology", "Cancer diagnosis, staging, and medical treatment."),
    ("Physiotherapy", "Physical rehabilitation, mobility, and pain management."),
    ("Radiology", "Diagnostic medical imaging and interventional radiology."),
    ("Nephrology", "Kidney health, renal disease, and dialysis management."),
    ("General Surgery", "Surgical evaluation and operative care across body systems."),
]


def seed_standard_specializations(db: Session, *, commit: bool = True) -> tuple[int, int]:
    """Insert missing standard specializations without duplicating existing rows."""
    existing_lower = {
        name.strip().lower()
        for name in db.scalars(select(DoctorSpecialization.name)).all()
    }

    inserted = 0
    skipped = 0
    for name, description in STANDARD_SPECIALIZATIONS:
        key = name.strip().lower()
        if key in existing_lower:
            skipped += 1
            continue
        db.add(
            DoctorSpecialization(
                name=name.strip(),
                description=description,
                status="active",
            )
        )
        existing_lower.add(key)
        inserted += 1

    if inserted > 0:
        if commit:
            db.commit()
        else:
            db.flush()
    return inserted, skipped


def main() -> None:
    db = SessionLocal()
    try:
        inserted, skipped = seed_standard_specializations(db)
        total = db.scalar(select(func.count(DoctorSpecialization.id))) or 0
        print(
            f"SUCCESS: Seeded specializations (inserted={inserted}, skipped={skipped}, total={total})."
        )
    finally:
        db.close()


if __name__ == "__main__":
    main()
