// Inserts the demo users, 2 courses and their rule v1. Runs at every startup and is safe to run twice:
// every insert uses ON CONFLICT DO NOTHING, so existing rows are left alone.
import { inArray } from 'drizzle-orm';
import { logger } from '../logger';
import { db } from './client';
import { courses, ruleVersions, users } from './schema';

const DEMO_USERS: (typeof users.$inferInsert)[] = [
  { id: 'centre-hyd-1', name: 'Hyderabad Centre Admin', role: 'centre', district: 'Hyderabad', centreId: 'HYD-C01' },
  { id: 'officer-hyd-1', name: 'Anil (District Officer)', role: 'district_officer', district: 'Hyderabad' },
  { id: 'officer-hyd-2', name: 'Bhavana (District Officer)', role: 'district_officer', district: 'Hyderabad' },
  { id: 'officer-wgl-1', name: 'Chandra (District Officer)', role: 'district_officer', district: 'Warangal' },
  { id: 'state-1', name: 'State Admin', role: 'state' },
];

const DEMO_COURSES = [
  { code: 'WELD-101', name: 'Welding Technician' },
  { code: 'ELEC-101', name: 'Electrician Assistant' },
];

export async function seedDemoData(): Promise<void> {
  await db.insert(users).values(DEMO_USERS).onConflictDoNothing();
  await db.insert(courses).values(DEMO_COURSES).onConflictDoNothing();

  const seededCourses = await db
    .select()
    .from(courses)
    .where(inArray(courses.code, DEMO_COURSES.map((c) => c.code)));

  // Rule v1 for each course: 75% attendance, 40 marks. The unique (course, version) key makes this idempotent.
  await db
    .insert(ruleVersions)
    .values(seededCourses.map((course) => ({
      courseId: course.id, version: 1, minAttendancePct: 75, minMarks: 40, requiresPractical: false, createdBy: 'state-1',
    })))
    .onConflictDoNothing();

  for (const user of DEMO_USERS) {
    logger.info({ userId: user.id, role: user.role, district: user.district ?? null }, 'demo user (POST /auth/demo-login)');
  }
  for (const course of seededCourses) {
    logger.info({ courseId: course.id, code: course.code }, 'demo course');
  }
}
