# KUCET B.Tech — Lateral-Entry (TG ECET) Academic Regulation Matrix

**Institution:** Kakatiya University College of Engineering and Technology (KUCET), Warangal  
**Affiliating University:** Kakatiya University  
**Last Updated:** December 16, 2026  
**Baseline Commit:** `c87377f1`

> [!IMPORTANT]
> **Hard Decision Gate Policy:** Rules verified directly from KUCET's official syllabus/CMS documentation are marked `VERIFIED`. Rules that could not be confirmed verbatim from reachable KUCET / Kakatiya University constituent-college ordinance PDFs (`kucet.ac.in/pdf/rules.pdf`, `kucet.ac.in/pdf/AdmissionProcedure.pdf` failed TLS verification from this environment) are marked `REQUIRES OWNER CONFIRMATION`. No unverified university rules are hardcoded as active production defaults; all calculation engines read configurable parameters from `academic_regulations` once verified and activated by an administrator.

---

## 1. Regulation Verification Matrix

| Academic Rule | Applicable Regulation | Regular Requirement | Lateral-Entry Requirement (TG ECET) | Source & Clause | Verified |
|---|---|---|---|---|---|
| **Official Roll-Number Format** | KUCET Institutional | `YY567TBBSS` (10 chars, e.g., `24567T0901`) | `YY567BBSSL` (10 chars, NO `T`, e.g., `255670901L`) | Owner specification & `college_db` (`1275` regular, `10` lateral) | **VERIFIED** |
| **Academic Entry Point** | KUCET / TG ECET | I Year, I Semester (Sem 1) | II Year, I Semester (Sem 3 overall) | `src/lib/academic-utils.js`, `src/lib/academicClassification.js` | **VERIFIED** |
| **Normal Programme Duration** | KUCET B.Tech | 4 Academic Years (8 Semesters: Sem 1–8) | 3 Academic Years at KUCET (6 Semesters: Sem 3–8) | `src/app/lib/academicYear.js` (`isYearAllowed`), `src/lib/rollNumber.js` (`getBatchFromRoll`) | **VERIFIED** |
| **Maximum Programme Duration** | KU B.Tech Ordinance | Configurable (`max_duration_years`) | Configurable (`max_duration_years`, typically 5 or 6 years) | `kucet.ac.in/pdf/rules.pdf` unreachable (`REQUIRES OWNER CONFIRMATION`) | **REQUIRES OWNER CONFIRMATION** |
| **Branch Curriculum & Credits (Sem 1–8)** | KUCET AICTE Model Curriculum | Sem 1–8 across 7 branches (e.g., CSE = 167.0 credits total) | Sem 3–8 across 7 branches (e.g., CSE = 125.0 credits; Sem 1–2 exempted via Diploma) | `DOCUMENTATION/features/syllabus.md` (56 PDFs audited; note `ECE_4_2.pdf` ambiguity) | **VERIFIED** (except ECE Sem 8) |
| **Continuous Internal Evaluation (CIE)** | KUCET / KU Engineering | Max 30 marks (`max(Mid1, Mid2) + Assignment`; Lab = `Exec + Writing + Record`) | Same as Regular for Sem 3–8 | `DOCUMENTATION/features/examinations.md`, `src/lib/evaluation-utils.js` | **VERIFIED** |
| **Semester End Examination (SEE) Max** | KUCET / KU Engineering | 70 marks (Theory) | Same as Regular for Sem 3–8 | `DOCUMENTATION/features/syllabus.md` (`ESC104`: `30 CIE, 70 SEE`) | **VERIFIED** |
| **Minimum Attendance Requirement** | KU CBCS / KUCET | `>= 75%` regular; `65%–74.9%` medical condonation; `< 65%` detained | Same per semester (Sem 3–8) | `DOCUMENTATION/features/attendance.md`, HOD condonation rules | **VERIFIED** |
| **Annual Tuition Fee & Span** | KUCET Finance / TG ePASS | `₹35,000` (CSE/ECE/EEE/MECH) or `₹70,000` (CSD/IT/CIVIL) × 4 years | Same annual slab × 3 years (Years II–IV; Year I exempted) | `src/lib/financial-utils.js`, `src/app/lib/academicYear.js` | **VERIFIED** (fee parity subject to owner confirmation) |
| **Regulation Identifier per Batch** | KU-R18 / R20 / R22 / R24 | Must map batch year to KU regulation | Must map lateral batch (`entryYear - 1`) to matching classmate regulation | `REQUIRES OWNER CONFIRMATION` | **REQUIRES OWNER CONFIRMATION** |
| **Course Pass Criteria (SEE & Total)** | KU CBCS Ordinance | Configurable (`min_see_percent`, `min_total_percent`, `min_cie_percent`) | Same for Sem 3–8 | `REQUIRES OWNER CONFIRMATION` | **REQUIRES OWNER CONFIRMATION** |
| **10-Point Letter Grade Scale** | KU CBCS Ordinance | Configurable JSON grade scale (`O, A+, A, B+, B, C, D/P, F, AB`) | Same for Sem 3–8 | `REQUIRES OWNER CONFIRMATION` | **REQUIRES OWNER CONFIRMATION** |
| **SGPA & CGPA Formula / Rounding** | KU CBCS Ordinance | `sum(C_i * G_i) / sum(C_i)`, 2-decimal rounding; configurable failed/MC treatment | Computed over Sem 3–8 only (Sem 1–2 excluded from denominator) | `REQUIRES OWNER CONFIRMATION` (exact failed-credit denominator & MC exclusion) | **REQUIRES OWNER CONFIRMATION** |
| **Year Promotion Credit Thresholds** | KU CBCS Ordinance | Configurable (`promotion_rules` JSON: min credit % / max backlogs per year) | Evaluated against Sem 3+ cumulative credits only | `REQUIRES OWNER CONFIRMATION` | **REQUIRES OWNER CONFIRMATION** |
| **Hall-Ticket Fee-Clearance Gate** | KUCET Exam Branch | Configurable (`require_fee_clearance`, `exam_fee_amount`, `supp_fee_per_subject`) | Same configurable gate | `REQUIRES OWNER CONFIRMATION` | **REQUIRES OWNER CONFIRMATION** |
| **ECE Semester 8 Curriculum** | KUCET ECE Syllabus | Upstream `ECE_4_2.pdf` duplicates `EEE_4_2.pdf` | Same upstream ambiguity | `DOCUMENTATION/features/syllabus.md` §5 | **REQUIRES OWNER CONFIRMATION** |

---

## 2. Prescribed Semester Credit Totals (from `DOCUMENTATION/features/syllabus.md`)

| Branch | Sem 1 | Sem 2 | Sem 3 | Sem 4 | Sem 5 | Sem 6 | Sem 7 | Sem 8 | Regular Total (1–8) | Lateral Total (3–8) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **CIVIL** | 21.5 | 20.5 | 21.0 | 24.0 | 21.0 | 26.0 | 18.5 | 15.0 | 167.5 | 125.5 |
| **CSD** | 21.5 | 20.5 | 22.0 | 21.0 | 22.0 | 22.0 | 20.5 | 16.0 | 165.0 | 123.0 |
| **CSE** | 21.5 | 20.5 | 22.0 | 22.0 | 21.0 | 23.5 | 20.5 | 16.0 | 167.0 | 125.0 |
| **ECE** | 21.5 | 20.5 | 24.0 | 25.0 | 24.0 | 23.0 | 15.0 | 15.0* | 168.0* | 126.0* |
| **EEE** | 21.5 | 20.5 | 24.0 | 22.0 | 23.0 | 22.0 | 16.0 | 15.0 | 164.0 | 122.0 |
| **IT** | 21.5 | 20.5 | 20.0 | 22.0 | 21.0 | 23.5 | 20.5 | 16.0 | 165.0 | 123.0 |
| **MECH** | 21.5 | 20.5 | 22.5 | 19.0 | 23.0 | 22.0 | 20.5 | 16.0 | 164.5 | 122.5 |

*\*ECE Sem 8 reflects upstream `ECE_4_2.pdf` ambiguity documented in `DOCUMENTATION/features/syllabus.md`.*

---

## 3. Owner Decisions Required Before Activating Production Regulation Rules

1. **KU Regulation Code & Effective Batches:** Which Kakatiya University regulation code(s) govern current KUCET batches (e.g., `KU-R20`, `KU-R22`, `KU-R24`)?
2. **Exact Pass Criteria:** Minimum SEE marks (e.g., `25/70` or `28/70`), minimum CIE+SEE combined marks (e.g., `40/100`), and whether Lab courses have separate CIE/SEE minimums.
3. **Letter Grade Cutoffs & Grade Points:** Exact mark percentage thresholds for `O (10)` through `D/P (4)` and `F (0)`.
4. **Promotion Credit Thresholds:** Exact minimum cumulative credits (or % of registered credits) required for `II Year -> III Year` and `III Year -> IV Year` promotion for regular vs lateral-entry students.
5. **Maximum Duration & Detention/Re-admission:** Maximum years allowed for lateral-entry B.Tech completion and break-of-study rules.
6. **Fee Clearance & Exam Fees:** Whether tuition fee clearance blocks hall tickets, and exact regular/supplementary examination fee schedules.
7. **ECE Sem 8 Official Syllabus:** Provide/confirm the genuine `ECE_4_2.pdf` course list from the KU Controller of Examinations.
