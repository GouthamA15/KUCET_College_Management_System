/**
 * Deterministic, decimal-safe academic evaluation, SGPA/CGPA, and promotion engine.
 * All regulatory thresholds (grade scale, pass rules, promotion criteria) MUST come
 * from a verified `academic_regulations` configuration — never hardcoded from another
 * university's ordinance.
 */

export function toScaledInt(value) {
  if (value === null || value === undefined || value === '') return 0;
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100);
}

export function fromScaledInt(scaled) {
  return Math.round(scaled) / 100;
}

export function roundHalfUp2(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

export function assertVerifiedRegulation(regulation) {
  if (!regulation) {
    const err = new Error('Academic regulation not found.');
    err.status = 404;
    err.code = 'REGULATION_NOT_FOUND';
    throw err;
  }
  if (!regulation.is_verified) {
    const err = new Error(
      `Academic regulation "${regulation.regulation_code}" has not been verified/activated by institutional administration. Official academic calculations are blocked until verified.`
    );
    err.status = 412;
    err.code = 'REGULATION_NOT_VERIFIED';
    throw err;
  }
  if (!Array.isArray(regulation.grade_scale) || regulation.grade_scale.length === 0) {
    const err = new Error(`Academic regulation "${regulation.regulation_code}" is missing a configured grade scale.`);
    err.status = 412;
    err.code = 'REGULATION_INCOMPLETE';
    throw err;
  }
  if (!regulation.pass_rules || typeof regulation.pass_rules !== 'object') {
    const err = new Error(`Academic regulation "${regulation.regulation_code}" is missing configured pass rules.`);
    err.status = 412;
    err.code = 'REGULATION_INCOMPLETE';
    throw err;
  }
}

/**
 * Evaluates a single course attempt using verified regulation pass criteria and grade scale.
 */
export function evaluateCourseAttempt({
  cieMarks = 0,
  seeMarks = 0,
  practicalMarks = 0,
  projectMarks = 0,
  maxCie = 30,
  maxSee = 70,
  isAbsent = false,
  isExempted = false,
  isMandatoryNonCredit = false,
  credits = 0,
  regulation,
}) {
  assertVerifiedRegulation(regulation);

  if (isExempted) {
    return {
      totalMarks: 0,
      maxMarks: fromScaledInt(toScaledInt(maxCie) + toScaledInt(maxSee)),
      percentage: 0,
      letterGrade: 'EX',
      gradePoints: 0,
      resultStatus: 'EXEMPTED',
      earnedCredits: 0,
    };
  }

  const cieScaled = toScaledInt(cieMarks);
  const seeScaled = toScaledInt(seeMarks);
  const pracScaled = toScaledInt(practicalMarks);
  const projScaled = toScaledInt(projectMarks);
  const totalScaled = cieScaled + seeScaled + pracScaled + projScaled;

  const maxCieScaled = toScaledInt(maxCie);
  const maxSeeScaled = toScaledInt(maxSee);
  const maxTotalScaled = maxCieScaled + maxSeeScaled;

  if (maxTotalScaled <= 0) {
    const err = new Error('Maximum course marks must be greater than zero.');
    err.status = 400;
    err.code = 'INVALID_MAX_MARKS';
    throw err;
  }

  if (!isAbsent) {
    if (cieScaled < 0 || seeScaled < 0 || pracScaled < 0 || projScaled < 0) {
      const err = new Error('Course marks cannot be negative.');
      err.status = 400;
      err.code = 'INVALID_MARKS';
      throw err;
    }
    if (pracScaled === 0 && projScaled === 0 && maxCieScaled > 0 && cieScaled > maxCieScaled) {
      const err = new Error(`CIE marks (${cieMarks}) exceed maximum allowed CIE marks (${maxCie}).`);
      err.status = 400;
      err.code = 'INVALID_MARKS';
      throw err;
    }
    if (pracScaled === 0 && projScaled === 0 && maxSeeScaled > 0 && seeScaled > maxSeeScaled) {
      const err = new Error(`SEE marks (${seeMarks}) exceed maximum allowed SEE marks (${maxSee}).`);
      err.status = 400;
      err.code = 'INVALID_MARKS';
      throw err;
    }
    if (totalScaled > maxTotalScaled) {
      const err = new Error(`Total marks (${fromScaledInt(totalScaled)}) exceed course maximum marks (${fromScaledInt(maxTotalScaled)}).`);
      err.status = 400;
      err.code = 'INVALID_MARKS';
      throw err;
    }
  }

  const totalMarks = fromScaledInt(totalScaled);
  const maxMarks = fromScaledInt(maxTotalScaled);

  if (isAbsent) {
    const absentGrade = regulation.grade_scale.find((g) => String(g.grade).toUpperCase() === 'AB') || {
      grade: 'AB',
      grade_points: 0,
    };
    return {
      totalMarks,
      maxMarks,
      percentage: 0,
      letterGrade: absentGrade.grade,
      gradePoints: Number(absentGrade.grade_points || 0),
      resultStatus: 'ABSENT',
      earnedCredits: 0,
    };
  }

  const passRules = regulation.pass_rules;
  const seePercent = maxSeeScaled > 0 ? (seeScaled * 100) / maxSeeScaled : 100;
  const ciePercent = maxCieScaled > 0 ? (cieScaled * 100) / maxCieScaled : 100;
  const totalPercent = (totalScaled * 100) / maxTotalScaled;

  const minSeePercent = Number(passRules.min_see_percent ?? 0);
  const minCiePercent = Number(passRules.min_cie_percent ?? 0);
  const minTotalPercent = Number(passRules.min_total_percent ?? 0);

  const meetsMinimums =
    seePercent + 1e-9 >= minSeePercent &&
    ciePercent + 1e-9 >= minCiePercent &&
    totalPercent + 1e-9 >= minTotalPercent;

  if (!meetsMinimums) {
    const failGrade = regulation.grade_scale.find((g) => String(g.grade).toUpperCase() === 'F') || {
      grade: 'F',
      grade_points: 0,
    };
    return {
      totalMarks,
      maxMarks,
      percentage: roundHalfUp2(totalPercent),
      letterGrade: failGrade.grade,
      gradePoints: Number(failGrade.grade_points || 0),
      resultStatus: 'FAIL',
      earnedCredits: 0,
    };
  }

  // Sort passing bands descending by min_percent
  const sortedScale = [...regulation.grade_scale]
    .filter((g) => g.is_pass !== false && String(g.grade).toUpperCase() !== 'AB' && String(g.grade).toUpperCase() !== 'F')
    .sort((a, b) => Number(b.min_percent) - Number(a.min_percent));

  const matched = sortedScale.find((band) => totalPercent + 1e-9 >= Number(band.min_percent));

  if (!matched) {
    const failGrade = regulation.grade_scale.find((g) => String(g.grade).toUpperCase() === 'F') || {
      grade: 'F',
      grade_points: 0,
    };
    return {
      totalMarks,
      maxMarks,
      percentage: roundHalfUp2(totalPercent),
      letterGrade: failGrade.grade,
      gradePoints: Number(failGrade.grade_points || 0),
      resultStatus: 'FAIL',
      earnedCredits: 0,
    };
  }

  return {
    totalMarks,
    maxMarks,
    percentage: roundHalfUp2(totalPercent),
    letterGrade: matched.grade,
    gradePoints: Number(matched.grade_points),
    resultStatus: 'PASS',
    earnedCredits: isMandatoryNonCredit ? 0 : roundHalfUp2(credits),
  };
}

/**
 * Deterministic SGPA calculation using integer-scaled credit*gradePoints arithmetic.
 */
export function calculateSGPA(attempts = [], regulation) {
  assertVerifiedRegulation(regulation);
  const excludeMc = regulation.pass_rules.exclude_mandatory_non_credit !== false;
  const includeFailedInDenom = regulation.pass_rules.include_failed_in_sgpa_denominator !== false;

  let registeredCreditsScaled = 0;
  let earnedCreditsScaled = 0;
  let numeratorScaled = 0; // credits*100 * gradePoints*100 -> scaled by 10,000
  let denominatorScaled = 0; // credits*100
  let passedCount = 0;
  let failedCount = 0;

  for (const att of attempts) {
    if (att.result_status === 'EXEMPTED' || att.result_status === 'PENDING') continue;
    if (excludeMc && att.is_mandatory_non_credit) continue;

    const cScaled = toScaledInt(att.credits);
    if (cScaled <= 0) continue;

    registeredCreditsScaled += cScaled;
    const isPass = att.result_status === 'PASS';
    const gpScaled = isPass ? toScaledInt(att.grade_points) : 0;

    if (isPass) {
      passedCount += 1;
      earnedCreditsScaled += cScaled;
      numeratorScaled += cScaled * gpScaled;
      denominatorScaled += cScaled;
    } else {
      failedCount += 1;
      if (includeFailedInDenom) {
        denominatorScaled += cScaled;
      }
    }
  }

  const sgpa = denominatorScaled > 0 ? roundHalfUp2(numeratorScaled / (denominatorScaled * 100)) : 0;

  return {
    sgpa,
    registeredCredits: fromScaledInt(registeredCreditsScaled),
    earnedCredits: fromScaledInt(earnedCreditsScaled),
    passedCount,
    failedCount,
  };
}

/**
 * Deterministic CGPA calculation across all course attempts for a student.
 * Lateral-entry students never include Semester 1 or 2 in CGPA/credit totals.
 */
export function calculateCGPA(allAttempts = [], regulation, { entryType = 'REGULAR' } = {}) {
  assertVerifiedRegulation(regulation);
  const excludeMc = regulation.pass_rules.exclude_mandatory_non_credit !== false;
  const cgpaUsesClearedOnly = regulation.pass_rules.cgpa_uses_cleared_only === true;
  const attemptPolicy = String(regulation.pass_rules.cgpa_attempt_policy || 'BEST').toUpperCase();
  const minAllowedSem = String(entryType).toUpperCase() === 'LATERAL' ? 3 : 1;

  // Group attempts by unique subject_code + subject_semester so supplementary passes resolve backlogs cleanly
  const subjectMap = new Map();
  for (const att of allAttempts) {
    const sem = Number(att.subject_semester);
    if (sem < minAllowedSem) continue;
    if (att.result_status === 'EXEMPTED' || att.result_status === 'PENDING') continue;
    if (excludeMc && att.is_mandatory_non_credit) continue;

    const key = `${sem}:${att.subject_code}`;
    const existing = subjectMap.get(key);
    if (!existing) {
      subjectMap.set(key, att);
      continue;
    }

    if (attemptPolicy === 'LATEST') {
      const existingAttemptNum = Number(existing.attempt_number || 1);
      const currAttemptNum = Number(att.attempt_number || 1);
      if (currAttemptNum >= existingAttemptNum) {
        subjectMap.set(key, att);
      }
    } else {
      // BEST: PASS always beats FAIL/ABSENT; higher grade_points wins among PASS
      const exPass = existing.result_status === 'PASS';
      const curPass = att.result_status === 'PASS';
      if (curPass && !exPass) {
        subjectMap.set(key, att);
      } else if (curPass && exPass && Number(att.grade_points || 0) > Number(existing.grade_points || 0)) {
        subjectMap.set(key, att);
      }
    }
  }

  let totalRegisteredScaled = 0;
  let totalEarnedScaled = 0;
  let numeratorScaled = 0;
  let denominatorScaled = 0;
  let pendingBacklogs = 0;
  let clearedBacklogs = 0;

  for (const att of subjectMap.values()) {
    const cScaled = toScaledInt(att.credits);
    if (cScaled <= 0) continue;

    totalRegisteredScaled += cScaled;
    const isPass = att.result_status === 'PASS';

    if (isPass) {
      totalEarnedScaled += cScaled;
      const gpScaled = toScaledInt(att.grade_points);
      numeratorScaled += cScaled * gpScaled;
      denominatorScaled += cScaled;
      if (Number(att.attempt_number || 1) > 1 || att.attempt_type === 'BACKLOG') {
        clearedBacklogs += 1;
      }
    } else {
      pendingBacklogs += 1;
      if (!cgpaUsesClearedOnly) {
        denominatorScaled += cScaled;
      }
    }
  }

  const cgpa = denominatorScaled > 0 ? roundHalfUp2(numeratorScaled / (denominatorScaled * 100)) : 0;

  return {
    cgpa,
    totalRegisteredCredits: fromScaledInt(totalRegisteredScaled),
    totalEarnedCredits: fromScaledInt(totalEarnedScaled),
    totalBacklogs: pendingBacklogs + clearedBacklogs,
    pendingBacklogs,
    clearedBacklogs,
  };
}

/**
 * Evaluates semester/year promotion eligibility against verified regulation rules.
 */
export function evaluatePromotionEligibility({
  entryType = 'REGULAR',
  sourceYear,
  sourceSemester,
  targetYear,
  targetSemester,
  cumulativeRegisteredCredits,
  cumulativeEarnedCredits,
  attendancePercent,
  pendingBacklogs = 0,
  yearsElapsed = 1,
  regulation,
}) {
  assertVerifiedRegulation(regulation);

  const normalizedEntry = String(entryType).toUpperCase();
  if (normalizedEntry === 'LATERAL' && (Number(targetSemester) < 3 || Number(targetYear) < 2)) {
    return {
      decision: 'NOT_ELIGIBLE',
      reason: 'Lateral-entry students cannot be placed or promoted into Year 1 / Semesters 1–2.',
      ruleSummary: { guard: 'LATERAL_MIN_SEMESTER_3' },
    };
  }

  const maxDuration =
    normalizedEntry === 'LATERAL'
      ? regulation.max_duration_lateral_years
      : regulation.max_duration_regular_years;

  if (maxDuration && Number(yearsElapsed) > Number(maxDuration)) {
    return {
      decision: 'REQUIRES_ADMIN_REVIEW',
      reason: `Maximum permitted programme duration (${maxDuration} years) exceeded.`,
      ruleSummary: { maxDuration, yearsElapsed },
    };
  }

  const minAttendance = Number(regulation.min_attendance_percent ?? 75);
  const condonationMin = Number(regulation.condonation_min_percent ?? 65);
  const att = attendancePercent !== null && attendancePercent !== undefined ? Number(attendancePercent) : null;

  if (att !== null && att < condonationMin) {
    return {
      decision: 'DETAINED',
      reason: `Attendance (${att.toFixed(2)}%) is below minimum condonation threshold (${condonationMin}%).`,
      ruleSummary: { attendancePercent: att, condonationMin },
    };
  }

  if (att !== null && att < minAttendance) {
    return {
      decision: 'PENDING_VERIFICATION',
      reason: `Attendance (${att.toFixed(2)}%) is in condonation band (${condonationMin}%–${minAttendance}%). Condonation approval required.`,
      ruleSummary: { attendancePercent: att, minAttendance, condonationMin },
    };
  }

  const promoRules = regulation.promotion_rules || {};
  const transitionKey = `${sourceYear}_to_${targetYear}`;
  const transitionRule = promoRules[transitionKey] || null;

  if (Number(targetYear) > Number(sourceYear) && transitionRule) {
    const regCredits = Number(cumulativeRegisteredCredits || 0);
    const earnedCredits = Number(cumulativeEarnedCredits || 0);
    const earnedPercent = regCredits > 0 ? (earnedCredits * 100) / regCredits : 0;

    if (
      transitionRule.min_credit_percent !== undefined &&
      transitionRule.min_credit_percent !== null &&
      earnedPercent + 1e-9 < Number(transitionRule.min_credit_percent)
    ) {
      return {
        decision: 'NOT_ELIGIBLE',
        reason: `Earned credits (${earnedCredits}/${regCredits} = ${earnedPercent.toFixed(2)}%) below required ${transitionRule.min_credit_percent}% for ${transitionKey}.`,
        ruleSummary: { transitionKey, earnedPercent: roundHalfUp2(earnedPercent), ...transitionRule },
      };
    }

    if (
      transitionRule.min_credits !== undefined &&
      transitionRule.min_credits !== null &&
      earnedCredits < Number(transitionRule.min_credits)
    ) {
      return {
        decision: 'NOT_ELIGIBLE',
        reason: `Earned credits (${earnedCredits}) below required minimum (${transitionRule.min_credits}) for ${transitionKey}.`,
        ruleSummary: { transitionKey, earnedCredits, ...transitionRule },
      };
    }

    if (
      transitionRule.max_backlogs !== undefined &&
      transitionRule.max_backlogs !== null &&
      Number(pendingBacklogs) > Number(transitionRule.max_backlogs)
    ) {
      return {
        decision: 'NOT_ELIGIBLE',
        reason: `Pending backlogs (${pendingBacklogs}) exceed maximum allowed (${transitionRule.max_backlogs}) for ${transitionKey}.`,
        ruleSummary: { transitionKey, pendingBacklogs, ...transitionRule },
      };
    }
  }

  return {
    decision: 'ELIGIBLE',
    reason: `All promotion criteria satisfied for Semester ${sourceSemester} -> Semester ${targetSemester}.`,
    ruleSummary: { transitionKey, sourceSemester, targetSemester },
  };
}
