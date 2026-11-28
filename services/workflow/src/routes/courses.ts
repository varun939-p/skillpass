// Course and rule endpoints. Routes only check input (zod) and roles; the logic lives in services/rules.ts.
// PUT /courses/:id/rules never edits a rule: it saves the next version.
import { Router } from 'express';
import { asc } from 'drizzle-orm';
import { z } from 'zod';
import { ANY_ROLE, currentUser, requireRole } from '../auth';
import { db } from '../db/client';
import { courses } from '../db/schema';
import { addRuleVersion, listRules } from '../services/rules';

export const coursesRouter = Router();

const courseParams = z.object({ id: z.uuid('Invalid course id') });

const ruleBody = z.object({
  minAttendancePct: z.number().int().min(0).max(100),
  minMarks: z.number().int().min(0).max(100),
  requiresPractical: z.boolean(),
});

coursesRouter.get('/courses', requireRole(...ANY_ROLE), async (_req, res) => {
  res.json(await db.select().from(courses).orderBy(asc(courses.code)));
});

coursesRouter.get('/courses/:id/rules', requireRole(...ANY_ROLE), async (req, res) => {
  const { id } = courseParams.parse(req.params);
  res.json(await listRules(id));
});

coursesRouter.put('/courses/:id/rules', requireRole('state'), async (req, res) => {
  const { id } = courseParams.parse(req.params);
  const rule = ruleBody.parse(req.body);
  res.status(201).json(await addRuleVersion(id, rule, currentUser(req).id));
});
